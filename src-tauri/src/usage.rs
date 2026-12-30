//! Keep only reported token totals, never request, reasoning or response bodies.
use crate::store::Model;
use anyhow::Result;
use rusqlite::{params, Connection};
use serde::Serialize;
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

const WEEKS: usize = 53;
const MONTH: usize = 30;

#[derive(Default, Serialize)]
struct Totals {
    tokens: i64,
    peak: i64,
    requests: i64,
    reported: i64,
    streak: usize,
    longest_streak: usize,
}

#[derive(Default)]
struct Bucket {
    tokens: i64,
    active: bool,
    reported: bool,
}

impl Bucket {
    fn add(&mut self, tokens: i64, active: bool, reported: bool) {
        self.tokens += tokens;
        self.active |= active;
        self.reported |= reported;
    }

    // A day/week with requests but no token report differs from an idle one.
    fn value(&self) -> Option<i64> {
        (!self.active || self.reported).then_some(self.tokens)
    }
}

#[derive(Default)]
struct ModelDays {
    provider: String,
    model: String,
    points: [Option<i64>; MONTH],
}

#[derive(Serialize)]
struct Series<'a> {
    provider: &'a str,
    model: &'a str,
    points: Vec<i64>,
    total: i64,
    other: usize,
}

#[derive(Serialize)]
struct Chart<'a> {
    models: Vec<Series<'a>>,
    chart_total: i64,
    chart_peak: i64,
}

fn chart(groups: &[ModelDays], range: usize) -> Chart<'_> {
    let start = MONTH - range;
    let mut ranked = groups
        .iter()
        .filter_map(|group| {
            let points = &group.points[start..];
            let first = points.iter().position(Option::is_some)?;
            let total = points.iter().flatten().sum::<i64>();
            Some((group, total, first))
        })
        .collect::<Vec<_>>();
    // Preserve the original first-seen tie order independently for each range.
    // The SQL input is already ordered by provider and model.
    ranked.sort_by_key(|&(_, total, first)| (std::cmp::Reverse(total), first));
    let keep = if ranked.len() > 8 { 7 } else { ranked.len() };
    let mut models = Vec::with_capacity(ranked.len().min(8));
    for &(group, total, _) in &ranked[..keep] {
        models.push(Series {
            provider: &group.provider,
            model: &group.model,
            points: group.points[start..]
                .iter()
                .map(|p| p.unwrap_or_default())
                .collect(),
            total,
            other: 0,
        });
    }
    if keep < ranked.len() {
        let mut points = vec![0; range];
        for (group, _, _) in &ranked[keep..] {
            for (sum, point) in points.iter_mut().zip(&group.points[start..]) {
                *sum += point.unwrap_or_default();
            }
        }
        models.push(Series {
            provider: "",
            model: "",
            total: points.iter().sum(),
            points,
            other: ranked.len() - keep,
        });
    }
    Chart {
        chart_total: models.iter().map(|m| m.total).sum(),
        chart_peak: models
            .iter()
            .flat_map(|m| m.points.iter())
            .copied()
            .max()
            .unwrap_or(0)
            .max(1),
        models,
    }
}

fn trends(db: &Connection, today: &str) -> Result<Vec<ModelDays>> {
    // The leading day key limits this scan to the plotted month. Keep provider
    // and model separate even if their displayed labels contain slashes.
    let mut stmt = db.prepare(
        "SELECT provider,model,CAST(julianday(?1)-julianday(day) AS INTEGER),sum(tokens)
         FROM model_usage WHERE day BETWEEN date(?1,'-29 days') AND ?1
         GROUP BY provider,model,day HAVING sum(reported)>0
         ORDER BY provider,model,day",
    )?;
    let mut rows = stmt.query([today])?;
    let mut groups: Vec<ModelDays> = Vec::new();
    while let Some(row) = rows.next()? {
        let provider = row.get_ref(0)?.as_str()?;
        let model = row.get_ref(1)?.as_str()?;
        let Some(age) = row.get::<_, Option<usize>>(2)?.filter(|age| *age < MONTH) else {
            continue;
        };
        if groups
            .last()
            .is_none_or(|g| g.provider != provider || g.model != model)
        {
            groups.push(ModelDays {
                provider: provider.into(),
                model: model.into(),
                ..Default::default()
            });
        }
        groups.last_mut().unwrap().points[MONTH - 1 - age] = Some(row.get(3)?);
    }
    Ok(groups)
}

pub fn summary(db: &Connection) -> Result<Value> {
    let (today,longest):(String,f64) = db.query_row("SELECT date('now','localtime'),coalesce(max(duration),0) FROM (SELECT max(ended)-min(started) AS duration FROM model_usage GROUP BY sid)", [], |r| Ok((r.get(0)?,r.get(1)?)))?;
    summarize(db, &today, longest.round())
}

fn summarize(db: &Connection, today: &str, longest: f64) -> Result<Value> {
    // Resolve local today once. Differences between ISO calendar dates do not
    // move by an hour at DST boundaries. The heatmap starts on Monday.
    let weekday: usize = db.query_row(
        "SELECT (CAST(strftime('%w',?1) AS INTEGER)+6)%7",
        [today],
        |r| r.get(0),
    )?;
    let count = (WEEKS - 1) * 7 + weekday + 1;
    let mut totals = Totals::default();
    let (mut hits, mut input, mut reports) = (0_i64, 0_i64, 0_i64);
    let mut days = Vec::new();
    let mut weeks: [Bucket; WEEKS] = std::array::from_fn(|_| Bucket::default());
    let mut previous = None;
    let mut peaks = [1_i64; 3];
    // One scan in primary-key order for lifetime metrics, cache and activity.
    let mut stmt = db.prepare(
        "SELECT CAST(julianday(?1)-julianday(day) AS INTEGER),sum(tokens),sum(reported),
                sum(requests),sum(cache_hits),sum(cache_input),sum(cache_reports)
         FROM model_usage GROUP BY day ORDER BY day",
    )?;
    let mut rows = stmt.query([today])?;
    while let Some(row) = rows.next()? {
        let age: Option<i64> = row.get(0)?;
        let tokens: i64 = row.get(1)?;
        let reported: i64 = row.get(2)?;
        let requests: i64 = row.get(3)?;
        totals.tokens += tokens;
        totals.peak = totals.peak.max(tokens);
        totals.requests += requests;
        totals.reported += reported;
        hits += row.get::<_, i64>(4)?;
        input += row.get::<_, i64>(5)?;
        reports += row.get::<_, i64>(6)?;
        let Some(age) = age else { continue };
        totals.streak = if previous == Some(age + 1) {
            totals.streak + 1
        } else {
            1
        };
        totals.longest_streak = totals.longest_streak.max(totals.streak);
        previous = Some(age);
        if (0..count as i64).contains(&age) {
            let index = count - 1 - age as usize;
            days.push(
                json!({"index":index,"tokens":tokens,"reported":reported,"requests":requests}),
            );
            peaks[0] = peaks[0].max(tokens);
            weeks[index / 7].add(tokens, requests > 0, reported > 0);
        }
    }
    if previous.is_some_and(|age| age > 1) {
        totals.streak = 0;
    }
    let mut cumulative = Bucket::default();
    let weeks = weeks
        .iter()
        .map(|w| {
            cumulative.add(w.tokens, w.active, w.reported);
            peaks[1] = peaks[1].max(w.tokens);
            peaks[2] = peaks[2].max(cumulative.tokens);
            [w.value(), cumulative.value()]
        })
        .collect::<Vec<_>>();
    let groups = trends(db, today)?;
    let month = chart(&groups, MONTH);
    Ok(json!({
        "today":today,"longest":longest,"totals":totals,
        "cache":{"hits":hits,"input":input,"reports":reports},
        "count":count,"days":days,"weeks":weeks,"peaks":peaks,
        "models":month.models,"chart_total":month.chart_total,"chart_peak":month.chart_peak,
        "recent":chart(&groups,7)
    }))
}

#[cfg(test)]
mod dashboard_tests;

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
