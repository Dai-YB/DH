//! Keep only reported token totals, never request, reasoning or response bodies.
use crate::store::Model;
use anyhow::Result;
use rusqlite::{params, Connection};
use serde_json::{json, Value};

#[derive(Default)]
pub struct Usage {
    total: Option<i64>,
    input: Option<i64>,
    output: Option<i64>,
    cache_read: Option<i64>,
    cache_write: i64,
    separate_cache: bool,
}

impl Usage {
    // SSE usage frames are cumulative snapshots, not token deltas.
    pub fn observe(&mut self, api: &str, frame: &Value) {
        let usage = match api {
            "gemini" => &frame["usageMetadata"],
            "responses" if frame["response"].is_object() => &frame["response"]["usage"],
            "anthropic" if frame["message"].is_object() => &frame["message"]["usage"],
            _ => &frame["usage"],
        };
        if !usage.is_object() {
            return;
        }
        let count = |k: &str| {
            usage[k]
                .as_i64()
                .filter(|n| (0..=1_000_000_000_000).contains(n))
        };
        self.total = count("total_tokens")
            .or_else(|| count("totalTokenCount"))
            .or(self.total);
        self.input = count("input_tokens")
            .or_else(|| count("prompt_tokens"))
            .or_else(|| count("promptTokenCount"))
            .or(self.input);
        self.output = count("output_tokens")
            .or_else(|| count("completion_tokens"))
            .or(self.output);
        // Only Anthropic reports cache hits and fills outside the input count.
        self.separate_cache = api == "anthropic";
        self.cache_read = match api {
            "anthropic" => count("cache_read_input_tokens"),
            "gemini" => count("cachedContentTokenCount"),
            "responses" => usage["input_tokens_details"]["cached_tokens"].as_i64(),
            _ => count("prompt_cache_hit_tokens")
                .or_else(|| usage["prompt_tokens_details"]["cached_tokens"].as_i64()),
        }
        .filter(|n| (0..=1_000_000_000_000).contains(n))
        .or(self.cache_read);
        if self.separate_cache {
            self.cache_write = count("cache_creation_input_tokens").unwrap_or(self.cache_write);
        }
    }
    fn prompt(&self) -> Option<i64> {
        Some(
            self.input?
                + if self.separate_cache {
                    self.cache_read.unwrap_or(0) + self.cache_write
                } else {
                    0
                },
        )
    }
    pub(crate) fn cache(&self) -> Option<(i64, i64)> {
        let (hits, prompt) = (self.cache_read?, self.prompt()?);
        (prompt > 0 && hits <= prompt).then_some((hits, prompt))
    }
    pub fn tokens(&self) -> Option<i64> {
        self.total.or_else(|| Some(self.prompt()? + self.output?))
    }
}

// One row per active chat, model and local calendar day. Forking history copies no usage.
pub fn record(db: &Connection, sid: &str, model: &Model, usage: &Usage, ms: i64) -> Result<()> {
    let (hits, prompt) = usage.cache().unwrap_or_default();
    db.execute("INSERT INTO model_usage(day,sid,provider,model,tokens,reported,requests,started,ended,cache_hits,cache_input,cache_reports)
        VALUES(date('now','localtime'),?1,?2,?3,coalesce(?4,0),?4 IS NOT NULL,1,unixepoch('subsec')*1000-?5,unixepoch('subsec')*1000,?6,?7,?7>0)
        ON CONFLICT(day,sid,provider,model) DO UPDATE SET
            tokens=tokens+excluded.tokens, reported=reported+excluded.reported, requests=requests+1,
            cache_hits=cache_hits+excluded.cache_hits, cache_input=cache_input+excluded.cache_input,
            cache_reports=cache_reports+excluded.cache_reports,
            started=min(started,excluded.started), ended=max(ended,excluded.ended)",
        params![sid, model.name, model.model, usage.tokens(), ms, hits, prompt])?;
    Ok(())
}

pub fn summary(db: &Connection) -> Result<Value> {
    let mut stmt = db.prepare("SELECT day,sum(tokens),sum(reported),sum(requests) FROM model_usage GROUP BY day ORDER BY day")?;
    let days = stmt.query_map([], |r| Ok(json!({"day":r.get::<_,String>(0)?,"tokens":r.get::<_,i64>(1)?,"reported":r.get::<_,i64>(2)?,"requests":r.get::<_,i64>(3)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut stmt = db.prepare("SELECT day,provider,model,sum(tokens),sum(reported),sum(requests) FROM model_usage WHERE day>=date('now','localtime','-29 days') GROUP BY day,provider,model ORDER BY day,provider,model")?;
    let models = stmt.query_map([], |r| Ok(json!({"day":r.get::<_,String>(0)?,"provider":r.get::<_,String>(1)?,"model":r.get::<_,String>(2)?,"tokens":r.get::<_,i64>(3)?,"reported":r.get::<_,i64>(4)?,"requests":r.get::<_,i64>(5)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let (today,longest):(String,f64) = db.query_row("SELECT date('now','localtime'),coalesce(max(duration),0) FROM (SELECT max(ended)-min(started) AS duration FROM model_usage GROUP BY sid)", [], |r| Ok((r.get(0)?,r.get(1)?)))?;
    let cache = db.query_row("SELECT coalesce(sum(cache_hits),0),coalesce(sum(cache_input),0),coalesce(sum(cache_reports),0) FROM model_usage", [], |r| Ok(json!({"hits":r.get::<_,i64>(0)?,"input":r.get::<_,i64>(1)?,"reports":r.get::<_,i64>(2)?})))?;
    Ok(json!({"today":today,"days":days,"models":models,"longest":longest.round(),"cache":cache}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn four_protocols_do_not_double_count_or_estimate() {
        let mut u = Usage::default();
        assert_eq!(u.tokens(), None);
        u.observe("anthropic", &json!({"message":{"usage":{"input_tokens":7,"cache_read_input_tokens":30,"cache_creation_input_tokens":11,"output_tokens":1}}}));
        for n in [3, 8, 8] {
            u.observe("anthropic", &json!({"usage":{"output_tokens":n}}));
        }
        assert_eq!(u.tokens(), Some(56));
        assert_eq!(u.cache(), Some((30, 48)));
        for (api, frame, expected) in [
            (
                "chat",
                json!({"usage":{"prompt_tokens":20,"prompt_cache_hit_tokens":0}}),
                Some((0, 20)),
            ),
            (
                "responses",
                json!({"response":{"usage":{"input_tokens":80,"input_tokens_details":{"cached_tokens":60}}}}),
                Some((60, 80)),
            ),
            (
                "gemini",
                json!({"usageMetadata":{"promptTokenCount":90,"cachedContentTokenCount":30}}),
                Some((30, 90)),
            ),
            ("chat", json!({"usage":{"prompt_tokens":20}}), None),
            (
                "chat",
                json!({"usage":{"prompt_tokens":20,"prompt_cache_hit_tokens":21}}),
                None,
            ),
        ] {
            let mut usage = Usage::default();
            usage.observe(api, &frame);
            usage.observe(api, &frame);
            assert_eq!(usage.cache(), expected);
        }
        for (api, frame) in [
            (
                "responses",
                json!({"response":{"usage":{"total_tokens":50,"output_tokens_details":{"reasoning_tokens":5}}}}),
            ),
            (
                "gemini",
                json!({"usageMetadata":{"totalTokenCount":50,"thoughtsTokenCount":10}}),
            ),
            (
                "chat",
                json!({"choices":[],"usage":{"prompt_tokens":30,"completion_tokens":20,"prompt_tokens_details":{"cached_tokens":20}}}),
            ),
            (
                "responses",
                json!({"usage":{"input_tokens":15,"output_tokens":35}}),
            ),
        ] {
            let mut usage = Usage::default();
            usage.observe(api, &frame);
            usage.observe(api, &frame);
            assert_eq!(usage.tokens(), Some(50), "{api}");
        }
    }
}
