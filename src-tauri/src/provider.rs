use crate::store::{field, id, Model};
use anyhow::{bail, ensure, Context, Result};
mod connection;
mod file_preview;
pub(crate) mod magpie;
mod wire;
use connection::{api_request, checked};
pub(crate) use connection::{base, clean_key, entry, key, models, validate};
use reqwest::Client;
use serde_json::{json, Value};
use std::{borrow::Cow, collections::BTreeMap, time::Duration};

#[derive(Debug)]
pub struct Transient(pub String, pub Option<u64>);
impl std::fmt::Display for Transient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Transient {}

fn disconnected() -> Transient {
    Transient("模型连接提前关闭，未收到结束事件".into(), None)
}

pub fn retry_delay(error: &anyhow::Error, retry: usize) -> Option<Duration> {
    let specified = if let Some(transient) = error.downcast_ref::<Transient>() {
        transient.1
    } else if error.is::<tokio::time::error::Elapsed>()
        || error.downcast_ref::<reqwest::Error>().is_some_and(|e| {
            e.is_connect() || e.is_timeout() || e.is_body() || (e.is_request() && !e.is_builder())
        })
    {
        None
    } else {
        return None;
    };
    let delay = specified.unwrap_or_else(|| (2u64 << retry.min(5)).min(60));
    if delay > 600 {
        return None;
    }
    let spread = (delay * 200).min(5000);
    let jitter = uuid::Uuid::new_v4().as_u128() as u64 % (spread + 1);
    Some(Duration::from_millis(
        (delay * 1000 + jitter).min(if specified.is_some() { 605000 } else { 60000 }),
    ))
}

const MAX_RESPONSE: usize = 8 * 1024 * 1024;

#[derive(Debug)]
pub struct ContextOverflow;
#[derive(Debug)]
pub struct EncryptedReasoningRejected;
impl std::fmt::Display for EncryptedReasoningRejected {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Responses 服务拒绝了绑定其他资源的加密推理")
    }
}
impl std::error::Error for EncryptedReasoningRejected {}
impl std::fmt::Display for ContextOverflow {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("模型上下文已满，请压缩对话、缩短输入或切换更大窗口的模型")
    }
}
impl std::error::Error for ContextOverflow {}
pub(crate) fn is_encrypted_reasoning_rejection(error: &Value) -> bool {
    if error["code"] == "invalid_encrypted_content" || error["type"] == "invalid_encrypted_content"
    {
        return true;
    }
    let message = s(&error["message"]).to_ascii_lowercase();
    let encrypted = message.contains("encrypted content") || message.contains("encrypted_content");
    encrypted && (message.contains("could not be verified") || message.contains("has expired"))
}
fn is_overflow(error: &Value) -> bool {
    if error.is_null() {
        return false;
    }
    let message = s(&error["message"]).to_ascii_lowercase();
    matches!(
        s(&error["code"]),
        "context_length_exceeded" | "context_window_exceeded" | "prompt_too_long"
    ) || matches!(
        s(&error["type"]),
        "context_length_exceeded" | "context_window_exceeded"
    ) || [
        "maximum context length",
        "context window exceeded",
        "prompt is too long",
        "input token count exceeds",
        "exceeds the maximum number of tokens allowed",
    ]
    .iter()
    .any(|phrase| message.contains(phrase))
}
fn arr(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or(&[])
}
fn s(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}

// Only visible text passes this state machine. Preserve incomplete tag prefixes across SSE chunks.
#[derive(Default)]
struct Visible {
    pending: String,
    depth: usize,
}
pub fn visible_text(text: &str) -> String {
    let mut filter = Visible::default();
    let mut visible = filter.push(text);
    visible.push_str(filter.finish());
    visible
}
impl Visible {
    // A dangling comparison or generic like Vec<T is not an opening reasoning tag.
    fn finish(&self) -> &str {
        let partial = self
            .pending
            .trim_start_matches(['<', '/'])
            .to_ascii_lowercase();
        if self.depth == 0
            && ["think", "thinking", "reasoning", "analysis"]
                .iter()
                .any(|tag| tag.starts_with(&partial))
        {
            &self.pending
        } else {
            ""
        }
    }
    fn push(&mut self, chunk: &str) -> String {
        self.pending.push_str(chunk);
        let mut out = String::new();
        // Advance a borrowed cursor. Removing every tag from the front made
        // source files containing many comparisons or generic types quadratic.
        let mut rest = self.pending.as_str();
        let tags = ["think", "thinking", "reasoning", "analysis"];
        while !rest.is_empty() {
            let end = rest.find('<').unwrap_or(rest.len());
            if self.depth == 0 {
                out.push_str(&rest[..end]);
            }
            rest = &rest[end..];
            if rest.is_empty() {
                break;
            }
            let inside = &rest[1..];
            let Some(end) = inside.find(['<', '>']) else {
                let name = inside.trim_start_matches('/');
                let prefix = name.split_whitespace().next().unwrap_or("");
                if tags.iter().any(|tag| {
                    (!name.starts_with(char::is_whitespace)
                        && tag
                            .get(..name.len())
                            .is_some_and(|s| s.eq_ignore_ascii_case(name)))
                        || tag.eq_ignore_ascii_case(prefix)
                }) {
                    // A split tag can contain arbitrarily long attributes; keep just its name.
                    if rest.len() > 96 {
                        let compact = format!(
                            "<{}{} ",
                            if inside.starts_with('/') { "/" } else { "" },
                            prefix
                        );
                        self.pending = compact;
                        return out;
                    }
                    break;
                }
                if self.depth == 0 {
                    out.push_str(rest);
                }
                rest = "";
                break;
            };
            if inside.as_bytes()[end] == b'<' {
                if self.depth == 0 {
                    out.push_str(&rest[..=end]);
                }
                rest = &inside[end..];
                continue;
            }
            let tag = inside[..end].trim();
            let name = tag
                .trim_start_matches('/')
                .split_whitespace()
                .next()
                .unwrap_or("");
            if tags.iter().any(|s| name.eq_ignore_ascii_case(s)) {
                if tag.starts_with('/') {
                    self.depth = self.depth.saturating_sub(1)
                } else {
                    self.depth += 1
                }
            } else if self.depth == 0 {
                out.push_str(&rest[..end + 2]);
            }
            rest = &inside[end + 1..];
        }
        let consumed = self.pending.len() - rest.len();
        self.pending.drain(..consumed);
        if self.pending.capacity() > 128 * 1024 {
            self.pending.shrink_to(96);
        }
        out
    }
}
#[derive(Default, Debug)]
pub struct Call {
    pub id: String,
    pub name: String,
    args: String,
    native: Value,
}
impl Call {
    fn set_arguments(&mut self, args: &Value) {
        if args.is_object() {
            self.args = args.to_string();
        } else if !s(args).is_empty() {
            self.args = s(args).into();
        }
    }
    pub fn arguments(&self) -> Result<Value> {
        let v =
            wire::parse(self.args.as_bytes()).context("工具参数不是有效 JSON 或超出解析上限")?;
        ensure!(v.is_object(), "工具参数需要对象");
        Ok(v)
    }
}
// Public summary_text is a separate channel. Never substitute raw reasoning,
// protocol continuations, signatures or encrypted content for a missing summary.
#[derive(Default)]
struct PublicSummary {
    part: Option<(usize, usize)>,
    raw: String,
    filter: Visible,
    text: String,
    bytes: usize,
}
impl PublicSummary {
    fn push(&mut self, key: (usize, usize), text: &str, snapshot: bool) {
        const MAX: usize = 16 * 1024;
        if text.is_empty() || self.bytes >= MAX || self.part.is_some_and(|p| p > key) {
            return;
        }
        if self.part != Some(key) {
            self.part = Some(key);
            self.raw.clear();
            if !self.text.is_empty() {
                self.text.push_str("\n\n");
            }
        }
        let suffix = if snapshot {
            let Some(rest) = text.strip_prefix(&self.raw) else {
                return;
            };
            rest
        } else {
            text
        };
        let take = suffix.floor_char_boundary(suffix.len().min(MAX - self.bytes));
        self.bytes += take;
        self.raw.push_str(&suffix[..take]);
        self.text.push_str(&self.filter.push(&suffix[..take]));
        if take < suffix.len() {
            self.text.push('…');
            self.bytes = MAX;
        }
    }
    fn part(&mut self, key: (usize, usize), part: &Value) {
        if part["type"] == "summary_text" {
            self.push(key, s(&part["text"]), true);
        }
    }
}
// Keep the same allowlist for streaming part snapshots and final messages.
// Never stringify an unknown block: it can hold private fields or a binary blob.
fn public_part(part: &Value) -> Option<Cow<'_, str>> {
    if part["thought"] == true {
        return None;
    }
    let text = match s(&part["type"]) {
        "text" | "output_text" => part["text"]
            .as_str()
            .or_else(|| part["text"]["value"].as_str()),
        "refusal" => part["refusal"].as_str(),
        "audio" | "output_audio" => part["transcript"].as_str(),
        "json" | "output_json" if !part["json"].is_null() => {
            return Some(Cow::Owned(part["json"].to_string()));
        }
        _ => part.as_str(),
    }?;
    Some(Cow::Borrowed(text))
}
fn media_part(part: &Value) -> bool {
    matches!(
        s(&part["type"]),
        "audio"
            | "output_audio"
            | "image"
            | "image_url"
            | "output_image"
            | "file"
            | "video"
            | "image_generation_call"
    )
}

type PartKey = (usize, usize);
const MAX_PARTS: usize = 1024;

#[derive(Debug)]
pub(crate) struct OutputLimit(pub String);
impl std::fmt::Display for OutputLimit {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(if self.0.trim().is_empty() {
            "模型已达到输出上限，未执行未完成的工具调用。请调高最大输出 Token，或降低思考强度后分步执行。"
        } else {
            "已达到模型输出上限。请调高最大输出 Token，或发送“从上次中断处继续”。"
        })
    }
}
impl std::error::Error for OutputLimit {}
#[derive(Default)]
pub struct Reply {
    limited: bool,
    pub member: Option<String>,
    summary: PublicSummary,
    pub usage: crate::usage::Usage,
    pub thinking: bool,
    pub streamed: bool,
    pub text: String,
    pub calls: BTreeMap<usize, Call>,
    filter: Visible,
    response_parts: BTreeMap<PartKey, String>,
    response_ids: BTreeMap<String, usize>,
    reasoning_slots: BTreeMap<usize, usize>,
    // Keep private block identity across deltas; the delta type alone is not
    // sufficient when a compatibility gateway re-labels thinking as text.
    private_blocks: std::collections::BTreeSet<usize>,
    response_bytes: usize,
    unordered: bool,
    replaced: bool,
    media: bool,
    done: bool,
    continuation: Vec<Value>,
    private: String,
}
impl Reply {
    pub fn public_summary(&self) -> Option<&str> {
        let text = self.summary.text.trim();
        (!text.is_empty()).then_some(text)
    }
    fn text(&mut self, chunk: &str) {
        self.text += &self.filter.push(chunk)
    }
    // Match snapshots against raw prefixes, not filtered text. Bound the whole
    // response including hidden tags and sparse indexes, not each part separately.
    fn response_text(&mut self, key: PartKey, text: &str, snapshot: bool) -> Result<()> {
        if text.is_empty() {
            return Ok(());
        }
        let late = self
            .response_parts
            .last_key_value()
            .is_some_and(|(k, _)| *k > key);
        let raw = self.response_parts.entry(key).or_default();
        let suffix = if snapshot {
            let Some(rest) = text.strip_prefix(raw.as_str()) else {
                return Ok(());
            };
            rest
        } else {
            text
        };
        if suffix.is_empty() {
            return Ok(());
        }
        self.response_bytes += suffix.len();
        ensure!(
            self.response_bytes <= MAX_RESPONSE,
            "Responses 原始文本合计超过 8 MiB"
        );
        raw.push_str(suffix);
        ensure!(
            self.response_parts.len() <= MAX_PARTS,
            "Responses 文本分段过多"
        );
        // The common path is append-only. If a late part changes the prefix,
        // rebuild once at settlement instead of reshaping the full text per token.
        self.unordered |= late;
        if !self.unordered {
            self.text(suffix);
        }
        Ok(())
    }
    // A gateway may collapse several streamed parts into one item snapshot or
    // output_text. Extend only after matching the whole unfiltered prefix.
    fn combined_text(&mut self, item: Option<usize>, text: &str) -> Result<bool> {
        let first = (item.unwrap_or(0), 0);
        let last = (item.unwrap_or(usize::MAX), usize::MAX);
        let mut suffix = text;
        let mut target = first;
        for (&key, raw) in self.response_parts.range(first..=last) {
            let Some(rest) = suffix.strip_prefix(raw.as_str()) else {
                return Ok(false);
            };
            suffix = rest;
            target = key;
        }
        self.response_text(target, suffix, false)?;
        Ok(true)
    }
    fn settle_parts(&mut self) {
        let parts = std::mem::take(&mut self.response_parts);
        self.response_ids.clear();
        if std::mem::take(&mut self.unordered) {
            self.text.clear();
            self.filter = Visible::default();
            for raw in parts.into_values() {
                self.text(&raw);
            }
            self.replaced = true;
        }
    }
    fn chat_text(&mut self, choice: &Value, msg: &Value) {
        let content = &msg["content"];
        if let Some(text) = content.as_str().or_else(|| choice["text"].as_str()) {
            self.text(text);
        } else {
            let parts = if content.is_object() {
                std::slice::from_ref(content)
            } else {
                arr(content)
            };
            for part in parts {
                self.media |= media_part(part);
                if let Some(text) = public_part(part) {
                    self.text(&text);
                }
            }
        }
        self.media |= msg["audio"].is_object() || !arr(&msg["images"]).is_empty();
        if content.is_null() || content == "" {
            self.text(s(&msg["audio"]["transcript"]));
        }
        self.text(s(&msg["refusal"]));
        if self.text.is_empty() && (msg["parsed"].is_object() || msg["parsed"].is_array()) {
            self.text(&msg["parsed"].to_string());
        }
    }
    fn frame(&mut self, api: &str, v: &Value) -> Result<()> {
        self.usage.observe(api, v);
        self.thinking |= match api {
            "chat" => ["delta", "message"].iter().any(|k| {
                ["reasoning_content", "reasoning"]
                    .iter()
                    .any(|key| !s(&v["choices"][0][*k][*key]).is_empty())
            }),
            "responses" => {
                s(&v["type"]).starts_with("response.reasoning")
                    || v["item"]["type"] == "reasoning"
                    || v["response"]["usage"]["output_tokens_details"]["reasoning_tokens"]
                        .as_u64()
                        .unwrap_or(0)
                        > 0
            }
            "anthropic" => {
                v["delta"]["type"] == "thinking_delta" || v["content_block"]["type"] == "thinking"
            }
            "gemini" => arr(&v["candidates"][0]["content"]["parts"])
                .iter()
                .any(|p| p["thought"] == true),
            _ => false,
        };
        if is_overflow(&v["error"]) || is_overflow(&v["response"]["error"]) {
            return Err(ContextOverflow.into());
        }
        if api == "responses"
            && (is_encrypted_reasoning_rejection(&v["error"])
                || is_encrypted_reasoning_rejection(&v["response"]["error"])
                || (v["type"] == "error" && is_encrypted_reasoning_rejection(v)))
        {
            ensure!(
                self.response_parts.is_empty()
                    && self.calls.is_empty()
                    && !self.thinking
                    && self.summary.bytes == 0,
                "Responses 已开始输出后报告加密推理错误，未重放请求"
            );
            return Err(EncryptedReasoningRejected.into());
        }
        ensure!(
            v["error"].is_null() && !matches!(s(&v["type"]), "error" | "response.failed"),
            "供应商返回流错误或输出被截断，请检查模型参数及输出上限"
        );
        match api {
            "chat" => {
                let a = &v["choices"][0];
                let msg = if a["delta"].is_object() {
                    &a["delta"]
                } else {
                    &a["message"]
                };
                if a["message"].is_object() && !self.text.is_empty() {
                    // Some compatibility gateways repeat a full message after deltas.
                    let mut snapshot = Self::default();
                    snapshot.chat_text(a, msg);
                    if snapshot.text.starts_with(&self.text) {
                        self.text = snapshot.text;
                        self.filter = snapshot.filter;
                    }
                } else {
                    self.chat_text(a, msg);
                }
                let reasoning = s(&msg["reasoning_content"]);
                if a["delta"].is_object() {
                    self.private += reasoning;
                } else if reasoning.starts_with(&self.private) {
                    reasoning.clone_into(&mut self.private);
                }
                if let Some(text) = msg["reasoning_summary"].as_str() {
                    self.thinking = true;
                    self.summary.push((0, 0), text, !a["delta"].is_object());
                }
                for (i, t) in arr(&msg["tool_calls"]).iter().enumerate() {
                    let c = self
                        .calls
                        .entry(t["index"].as_u64().unwrap_or(i as u64) as usize)
                        .or_default();
                    if let Some(x) = t["id"].as_str() {
                        c.id = x.into()
                    };
                    if a["message"].is_object() && !a["delta"].is_object() {
                        c.name.clear();
                        c.args.clear();
                    }
                    c.name += s(&t["function"]["name"]);
                    let args = &t["function"]["arguments"];
                    if args.is_object() && c.args.is_empty() {
                        c.args = args.to_string();
                    } else {
                        c.args += s(args);
                    }
                }
                if let Some(reason) = a["finish_reason"].as_str().filter(|v| !v.is_empty()) {
                    match reason {
                        "stop" | "tool_calls" => {}
                        "length" | "max_tokens" | "max_output_tokens" => self.limited = true,
                        "content_filter" | "safety" => {
                            bail!("供应商因内容策略停止输出，未执行工具调用")
                        }
                        _ => bail!("网关返回了无法识别的结束状态，请核对模型协议"),
                    }
                    self.done = true
                }
            }
            "responses" => {
                let id = v["item_id"].as_str().or_else(|| v["item"]["id"].as_str());
                let mut idx = v["output_index"].as_u64().unwrap_or(0) as usize;
                if let Some(id) = id.filter(|id| !id.is_empty()) {
                    ensure!(id.len() <= 256, "Responses 资源标识过长");
                    if let Some(known) = self.response_ids.get(id) {
                        idx = *known;
                    } else {
                        ensure!(self.response_ids.len() < MAX_PARTS, "Responses 资源过多");
                        // Some gateways omit output_index and identify concurrent
                        // text/tool resources only by item_id. Never merge their buffers.
                        if v["output_index"].is_null()
                            && self.response_ids.values().any(|i| *i == idx)
                        {
                            idx = self
                                .response_ids
                                .values()
                                .copied()
                                .max()
                                .unwrap_or(0)
                                .checked_add(1)
                                .context("Responses 资源序号溢出")?;
                        }
                        self.response_ids.insert(id.to_owned(), idx);
                    }
                }
                if matches!(
                    s(&v["type"]),
                    "response.output_item.added" | "response.output_item.done"
                ) {
                    match s(&v["item"]["type"]) {
                        "reasoning" => {
                            self.private_blocks.insert(idx);
                            ensure!(self.private_blocks.len() <= MAX_PARTS, "推理块过多");
                        }
                        "message" => {
                            self.private_blocks.remove(&idx);
                        }
                        _ => {}
                    }
                }
                let part = (idx, v["content_index"].as_u64().unwrap_or(0) as usize);
                let summary = (idx, v["summary_index"].as_u64().unwrap_or(0) as usize);
                match s(&v["type"]) {
                    "response.reasoning_summary_text.delta" => {
                        self.summary.push(summary, s(&v["delta"]), false)
                    }
                    "response.reasoning_summary_text.done" => {
                        self.summary.push(summary, s(&v["text"]), true)
                    }
                    "response.reasoning_summary_part.added"
                    | "response.reasoning_summary_part.done" => {
                        self.summary.part(summary, &v["part"])
                    }
                    "response.output_text.delta"
                    | "response.output_text.done"
                    | "response.content_part.added"
                    | "response.content_part.done"
                    | "response.refusal.delta"
                    | "response.refusal.done"
                    | "response.audio.transcript.delta"
                    | "response.audio.transcript.done"
                        if self.private_blocks.contains(&idx)
                            && (id.is_some() || v["output_index"].is_number()) => {}
                    "response.output_text.delta"
                    | "response.refusal.delta"
                    | "response.audio.transcript.delta" => {
                        self.response_text(part, s(&v["delta"]), false)?
                    }
                    "response.audio.transcript.done" => {
                        self.response_text(part, s(&v["transcript"]), true)?
                    }
                    "response.audio.delta" | "response.image_generation_call.partial_image" => {
                        self.media = true
                    }
                    "response.content_part.added" | "response.content_part.done" => {
                        self.media |= media_part(&v["part"]);
                        if let Some(text) = public_part(&v["part"]) {
                            self.response_text(part, &text, true)?;
                        }
                    }
                    "response.output_text.done" => self.response_text(part, s(&v["text"]), true)?,
                    "response.refusal.done" => self.response_text(part, s(&v["refusal"]), true)?,
                    "response.output_item.done" if v["item"]["type"] == "message" => {
                        let parts = arr(&v["item"]["content"]);
                        for (index, content) in parts.iter().enumerate() {
                            self.media |= media_part(content);
                            if let Some(text) = public_part(content) {
                                if parts.len() != 1 || !self.combined_text(Some(idx), &text)? {
                                    self.response_text((idx, index), &text, true)?;
                                }
                            }
                        }
                    }
                    "response.function_call_arguments.done" => {
                        self.calls
                            .entry(idx)
                            .or_default()
                            .set_arguments(&v["arguments"]);
                    }
                    "response.function_call_arguments.delta" => {
                        self.calls.entry(idx).or_default().args += s(&v["delta"])
                    }
                    "response.output_item.added" | "response.output_item.done" => {
                        self.response_item(idx, &v["item"])
                    }
                    "response.incomplete" => {
                        ensure!(
                            v["response"]["incomplete_details"]["reason"] == "max_output_tokens",
                            "供应商未完成输出，未执行工具调用"
                        );
                        self.limited = true;
                        self.response_done(&v["response"])?;
                    }
                    "response.completed" => self.response_done(&v["response"])?,
                    _ if v["output"].is_array()
                        || v["output_text"].is_string()
                        || !v["output_parsed"].is_null() =>
                    {
                        self.response_done(v)?
                    }
                    _ => {}
                }
            }
            "anthropic" => {
                let idx = v["index"].as_u64().unwrap_or(0) as usize;
                match s(&v["type"]) {
                    "content_block_start" => {
                        let block = &v["content_block"];
                        if matches!(s(&block["type"]), "thinking" | "redacted_thinking") {
                            self.private_blocks.insert(idx);
                            self.reasoning_slots.insert(idx, self.continuation.len());
                        } else {
                            self.private_blocks.remove(&idx);
                            self.reasoning_slots.remove(&idx);
                        }
                        self.block(idx, block);
                    }
                    "content_block_delta" => {
                        let d = &v["delta"];
                        match s(&d["type"]) {
                            "text_delta" | "input_json_delta"
                                if self.private_blocks.contains(&idx) => {}
                            "text_delta" => self.text(s(&d["text"])),
                            "input_json_delta" => {
                                let c = self.calls.entry(idx).or_default();
                                if c.args == "{}" {
                                    c.args.clear()
                                }
                                c.args += s(&d["partial_json"])
                            }
                            "thinking_delta" | "signature_delta" => {
                                if let Some(b) = self
                                    .reasoning_slots
                                    .get(&idx)
                                    .and_then(|&slot| self.continuation.get_mut(slot))
                                {
                                    let k = if d["type"] == "thinking_delta" {
                                        "thinking"
                                    } else {
                                        "signature"
                                    };
                                    if b.get(k).is_none() {
                                        b[k] = Value::String(String::new());
                                    }
                                    if let Value::String(text) = &mut b[k] {
                                        text.push_str(s(&d[k]));
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                    "message_delta" if v["delta"]["stop_reason"] == "max_tokens" => {
                        self.limited = true
                    }
                    "message_delta" => ensure!(
                        !matches!(
                            s(&v["delta"]["stop_reason"]),
                            "model_context_window_exceeded" | "pause_turn"
                        ),
                        "模型达到输出上限或暂停，未执行未完成的工具调用"
                    ),
                    "message_stop" => self.done = true,
                    "message" => {
                        self.limited |= v["stop_reason"] == "max_tokens";
                        ensure!(
                            !matches!(
                                s(&v["stop_reason"]),
                                "model_context_window_exceeded" | "pause_turn"
                            ),
                            "模型达到输出上限或暂停"
                        );
                        // A gateway may send a full message after deltas. Reconcile
                        // that snapshot without replaying text or signed thinking.
                        let mut snapshot = Self::default();
                        for (i, b) in arr(&v["content"]).iter().enumerate() {
                            snapshot.block(i, b)
                        }
                        if snapshot.text.starts_with(&self.text) {
                            self.text = snapshot.text;
                            self.filter = snapshot.filter;
                        }
                        self.calls.extend(snapshot.calls);
                        self.media |= snapshot.media;
                        if !snapshot.continuation.is_empty() {
                            self.continuation = snapshot.continuation;
                        }
                        self.done = true
                    }
                    _ => {}
                }
            }
            "gemini" => {
                let a = &v["candidates"][0];
                ensure!(
                    v["promptFeedback"]["blockReason"].is_null(),
                    "Gemini 拦截了请求，未返回正文"
                );
                for p in arr(&a["content"]["parts"]) {
                    if p["thought"] == true {
                        continue;
                    }
                    self.media |= p["inlineData"].is_object() || p["fileData"].is_object();
                    self.text(s(&p["text"]));
                    // Server-side execution results are display data, never local calls.
                    if let Some(code) = p["executableCode"]["code"].as_str() {
                        let language = if p["executableCode"]["language"] == "PYTHON" {
                            "python"
                        } else {
                            "text"
                        };
                        self.text(&format!("\n\n```{language}\n{code}\n```\n"));
                    }
                    if let Some(output) = p["codeExecutionResult"]["output"].as_str() {
                        self.text(&format!("\n```text\n{output}\n```\n"));
                    }
                    let f = &p["functionCall"];
                    if f.is_object() {
                        self.calls.insert(
                            self.calls.len(),
                            Call {
                                id: f["id"].as_str().map(str::to_owned).unwrap_or_else(id),
                                name: field(f, "name")?.into(),
                                args: f
                                    .get("args")
                                    .map(Value::to_string)
                                    .unwrap_or_else(|| "{}".into()),
                                native: p.clone(),
                            },
                        );
                    }
                }
                if let Some(r) = a["finishReason"].as_str() {
                    self.limited |= r == "MAX_TOKENS";
                    ensure!(r == "STOP" || r == "MAX_TOKENS", "Gemini 未正常完成请求");
                    self.done = true
                }
            }
            _ => bail!("未知协议"),
        }
        ensure!(
            self.calls.len() <= 16 && self.continuation.len() <= 128,
            "单步工具调用或附加块过多"
        );
        let arguments: usize = self
            .calls
            .values()
            .map(|c| c.args.len() + c.name.len() + c.id.len())
            .sum();
        let continuation: usize = self
            .continuation
            .iter()
            .map(|b| {
                s(&b["thinking"]).len()
                    + s(&b["signature"]).len()
                    + s(&b["encrypted_content"]).len()
                    + s(&b["data"]).len()
            })
            .sum();
        ensure!(
            self.text.len() + self.private.len() + arguments + continuation <= MAX_RESPONSE,
            "单次模型输出超过 8 MiB，请要求模型分段回答"
        );
        Ok(())
    }
    fn block(&mut self, i: usize, b: &Value) {
        self.media |= media_part(b);
        match s(&b["type"]) {
            "text" => self.text(s(&b["text"])),
            "tool_use" => {
                self.calls.insert(
                    i,
                    Call {
                        id: s(&b["id"]).into(),
                        name: s(&b["name"]).into(),
                        args: b["input"].to_string(),
                        native: Value::Null,
                    },
                );
            }
            "thinking" | "redacted_thinking" => {
                self.thinking = true;
                self.continuation.push(b.clone());
            }
            _ => {}
        }
    }
    fn response_item(&mut self, i: usize, b: &Value) {
        if b["type"] == "reasoning" {
            self.thinking = true;
            // Some gateways only include the encrypted continuation on item.done.
            if let Some(encrypted) = b["encrypted_content"].as_str().filter(|s| !s.is_empty()) {
                let mut block =
                    json!({"type":"reasoning","encrypted_content":encrypted,"summary":[]});
                if let Some(id) = b["id"].as_str().filter(|id| id.len() <= 256) {
                    block["id"] = json!(id);
                }
                if let Some(slot) = self.reasoning_slots.get(&i) {
                    self.continuation[*slot] = block;
                } else {
                    self.reasoning_slots.insert(i, self.continuation.len());
                    self.continuation.push(block);
                }
            }
            for (j, part) in arr(&b["summary"]).iter().enumerate() {
                self.summary.part((i, j), part);
            }
        } else if b["type"] == "function_call" {
            let c = self.calls.entry(i).or_default();
            if let Some(id) = b["call_id"].as_str() {
                c.id = id.into();
            }
            if let Some(name) = b["name"].as_str() {
                c.name = name.into();
            }
            c.set_arguments(&b["arguments"]);
        } else {
            self.media |= media_part(b);
        }
    }
    fn response_done(&mut self, v: &Value) -> Result<()> {
        if v["status"] == "incomplete" && v["incomplete_details"]["reason"] == "max_output_tokens" {
            self.limited = true;
        }
        ensure!(
            v["status"].is_null()
                || v["status"] == "completed"
                || (v["status"] == "incomplete" && self.limited),
            "Responses 请求未完成"
        );
        // A completed event can omit whole resources or group several outputs
        // into a single message. Prefer stable IDs and never clear other parts.
        let mut snapshot = Vec::new();
        for (index, b) in arr(&v["output"]).iter().enumerate() {
            let i = self
                .response_ids
                .get(s(&b["id"]))
                .copied()
                .or_else(|| {
                    b["call_id"]
                        .as_str()
                        .and_then(|id| self.calls.iter().find(|(_, c)| c.id == id).map(|(i, _)| *i))
                })
                .unwrap_or(index);
            self.response_item(i, b);
            if b["type"] == "message" {
                for (j, p) in arr(&b["content"]).iter().enumerate() {
                    self.media |= media_part(p);
                    if let Some(text) = public_part(p).filter(|t| !t.is_empty()) {
                        ensure!(snapshot.len() < MAX_PARTS, "Responses 文本分段过多");
                        snapshot.push(((i, j), text));
                    }
                }
            }
        }
        if snapshot.len() == 1
            && self.response_parts.len() > 1
            && self.combined_text(None, &snapshot[0].1)?
        {
            snapshot.clear();
        }
        if snapshot.len() == self.response_parts.len()
            && snapshot
                .iter()
                .zip(self.response_parts.values())
                .all(|((_, text), raw)| text.starts_with(raw.as_str()))
        {
            for ((key, _), original) in snapshot.iter_mut().zip(self.response_parts.keys()) {
                *key = *original;
            }
        }
        for (key, text) in snapshot {
            self.response_text(key, &text, true)?;
        }
        let combined = s(&v["output_text"]);
        if !combined.is_empty() {
            self.combined_text(None, combined)?;
        }
        self.settle_parts();
        let parsed = &v["output_parsed"];
        if self.text.is_empty() && (parsed.is_object() || parsed.is_array()) {
            self.text(&parsed.to_string());
        }
        self.done = true;
        Ok(())
    }
    fn validate(&self) -> Result<()> {
        ensure!(self.done, disconnected());
        if self.limited {
            // Never execute a tool from an unfinished turn or expose its arguments.
            return Err(OutputLimit(self.text.clone()).into());
        }
        if self.text.trim().is_empty() && self.calls.is_empty() {
            ensure!(
                !self.media,
                "模型只返回了媒体或文件，当前客户端需要文本或文字转录"
            );
            bail!("模型未返回可见内容或工具调用");
        }
        let mut ids = std::collections::HashSet::new();
        ensure!(self.calls.len() <= 16, "单步工具调用过多");
        for c in self.calls.values() {
            ensure!(
                !c.id.is_empty() && !c.name.is_empty() && ids.insert(&c.id),
                "工具调用标识缺失或重复"
            );
            c.arguments()?;
        }
        Ok(())
    }
    // Replay protocol-only fields inside this turn, never into public history, events or logs.
    pub fn append(&self, api: &str, history: &mut Vec<Value>, results: &[String]) -> Result<()> {
        ensure!(self.calls.len() == results.len(), "工具结果数量不匹配");
        let mut blocks = self.continuation.clone();
        let mut answers = vec![];
        if api == "anthropic" && !self.text.is_empty() {
            blocks.push(json!({"type":"text","text":self.text}));
        }
        for (c, output) in self.calls.values().zip(results) {
            match api {
                "chat" => {
                    blocks.push(json!({"type":"function","id":c.id,"function":{"name":c.name,"arguments":c.args}}));
                    answers.push(json!({"role":"tool","tool_call_id":c.id,"content":output}))
                }
                "responses" => {
                    blocks.push(json!({"type":"function_call","name":c.name,"call_id":c.id,"arguments":c.args}));
                    answers
                        .push(json!({"type":"function_call_output","call_id":c.id,"output":output}))
                }
                "anthropic" => {
                    blocks.push(
                        json!({"type":"tool_use","id":c.id,"name":c.name,"input":c.arguments()?}),
                    );
                    answers.push(json!({"type":"tool_result","tool_use_id":c.id,"content":output}))
                }
                _ => {
                    blocks.push(c.native.clone());
                    let mut response = json!({"name":c.name,"response":{"result":output}});
                    if c.native["functionCall"]["id"].is_string() {
                        response["id"] = json!(c.id);
                    }
                    answers.push(json!({"functionResponse":response}))
                }
            }
        }
        match api {
            "chat" => {
                let mut msg = json!({"role":"assistant","content":self.text,"tool_calls":blocks});
                if !self.private.is_empty() {
                    msg["reasoning_content"] = json!(self.private)
                }
                history.push(msg);
                history.extend(answers)
            }
            "responses" => {
                history.extend(blocks);
                history.extend(answers)
            }
            "anthropic" => {
                history.push(json!({"role":"assistant","content":blocks}));
                history.push(json!({"role":"user","content":answers}))
            }
            _ => {
                history.push(json!({"role":"model","parts":blocks}));
                history.push(json!({"role":"user","parts":answers}))
            }
        }
        Ok(())
    }
}

fn body(m: &Model, system: &str, messages: &[Value], tools: &[Value]) -> Value {
    let mut body = json!({"model":m.model,"stream":m.stream});
    // Keep the selected level in the session and queue. Only narrow it at
    // the protocol boundary, without a rejected request and retry.
    let effort = match (m.protocol.as_str(), m.effort.as_str()) {
        ("gemini", "xhigh" | "max") => "high",
        ("chat" | "responses", "max") => "xhigh",
        (_, level) => level,
    };
    let use_effort = !effort.is_empty();
    let tools:Vec<_>=tools.iter().map(|t|match m.protocol.as_str(){
        "responses"=>{let mut tool=t.clone();tool["type"]=json!("function");tool["strict"]=json!(false);tool},
        "anthropic"=>json!({"name":t["name"],"description":t["description"],"input_schema":t["parameters"]}),
        "gemini"=>t.clone(), _=>json!({"type":"function","function":t})
    }).collect();
    if !tools.is_empty() {
        if matches!(m.protocol.as_str(), "responses" | "chat") {
            if let Some(parallel) = m.transport.as_ref().and_then(|t| t.parallel_tools) {
                body["parallel_tool_calls"] = json!(parallel);
            }
        }
        body["tools"] = json!(tools)
    }
    match m.protocol.as_str() {
        "responses" => {
            body["input"] = Value::Array(messages.to_vec());
            if !system.is_empty() {
                body["instructions"] = json!(system);
            }
            body["store"] = json!(false);
            body["max_output_tokens"] = json!(m.output);
            if use_effort {
                body["reasoning"] = json!({"effort":effort});
                if effort != "none" {
                    body["reasoning"]["summary"] = json!("auto");
                    body["include"] = json!(["reasoning.encrypted_content"])
                }
            }
        }
        "anthropic" => {
            body["messages"] = Value::Array(messages.to_vec());
            if !system.is_empty() {
                body["system"] = json!(system);
            }
            body["max_tokens"] = json!(m.output);
            if use_effort {
                body["output_config"] = json!({"effort":effort})
            }
        }
        "gemini" => {
            let content:Vec<_>=messages.iter().map(|x|if x["parts"].is_array(){x.clone()}else{json!({"role":if x["role"]=="assistant"{"model"}else{"user"},"parts":[{"text":x["content"]}]})}).collect();
            body = json!({"contents":content,"generationConfig":{"maxOutputTokens":m.output}});
            if !system.is_empty() {
                body["systemInstruction"] = json!({"parts":[{"text":system}]});
            }
            if !tools.is_empty() {
                body["tools"] = json!([{"functionDeclarations":tools}])
            }
            if use_effort {
                body["generationConfig"]["thinkingConfig"] =
                    json!({"thinkingLevel":effort.to_ascii_uppercase()})
            }
        }
        _ => {
            let mut input = Vec::with_capacity(messages.len() + 1);
            if !system.is_empty() {
                input.push(json!({"role":"system","content":system}));
            }
            input.extend_from_slice(messages);
            body["messages"] = Value::Array(input);
            body[if m.legacy {
                "max_tokens"
            } else {
                "max_completion_tokens"
            }] = json!(m.output);
            if use_effort {
                body["reasoning_effort"] = json!(effort)
            }
        }
    }
    body
}

pub enum Output<'a> {
    // The UI may sample only generated file content, never raw arguments.
    FileDraft(&'a Call),
    Thinking,
    Summary(&'a str),
    Text(&'a str),
    Replace(&'a str),
    Retry,
}

// Only the current turn owns protocol continuations. Remove a rejected block
// from that turn too, or every later tool round will replay the same bad input.
fn remove_rejected_reasoning(messages: &mut Vec<Value>) -> bool {
    let encrypted =
        |item: &Value| item["type"] == "reasoning" && item["encrypted_content"].is_string();
    let mut changed = false;
    messages.retain_mut(|item| {
        if encrypted(item) {
            changed = true;
            return false;
        }
        if item["type"] == "message" {
            if let Some(parts) = item.get_mut("content").and_then(Value::as_array_mut) {
                let before = parts.len();
                parts.retain(|part| !encrypted(part));
                changed |= parts.len() != before;
                if before != 0 && parts.is_empty() {
                    return false;
                }
            }
        }
        true
    });
    changed
}

pub async fn request(
    http: &Client,
    m: &Model,
    secret: &str,
    system: &str,
    messages: &mut Vec<Value>,
    tools: &[Value],
    mut emit: impl FnMut(Output<'_>),
) -> Result<Reply> {
    let first = exchange(http, m, secret, system, messages, tools, &mut emit).await;
    if m.protocol == "responses"
        && first
            .as_ref()
            .is_err_and(|e| e.is::<EncryptedReasoningRejected>())
        && remove_rejected_reasoning(messages)
    {
        emit(Output::Retry);
        return exchange(http, m, secret, system, messages, tools, emit).await;
    }
    first
}

async fn exchange(
    http: &Client,
    m: &Model,
    secret: &str,
    system: &str,
    messages: &[Value],
    tools: &[Value],
    mut emit: impl FnMut(Output<'_>),
) -> Result<Reply> {
    let mut payload = body(m, system, messages, tools);
    if m.stream && m.protocol == "chat" && !m.legacy {
        payload["stream_options"] = json!({"include_usage":true});
    }
    crate::context::check_size(&payload, 12 * 1024 * 1024)?;
    let send = |payload: &Value| -> Result<_> {
        // Bound time to response headers, not the lifetime of an active SSE body.
        // wire::read separately guards idle reads and maximum response size.
        let request = api_request(http, m, secret, false)?.json(payload);
        Ok(async move {
            tokio::time::timeout(Duration::from_secs(420), request.send())
                .await
                .context("等待模型响应头超时")?
                .map_err(anyhow::Error::from)
        })
    };
    // Each retry removes a distinct, explicitly rejected optional parameter.
    // No replay on body errors, tool failures, filtering or truncation.
    let res = loop {
        let res = send(&payload)?.await.context(if m.magpie() {
            "连接 Magpie 失败，请先启动网关并检查地址"
        } else {
            "连接模型失败，请检查 API 地址与网络"
        })?;
        match checked(res, false, !secret.is_empty(), m.magpie()).await {
            Err(e)
                if e.is::<connection::UnsupportedUsage>()
                    && payload["stream_options"].is_object() =>
            {
                payload.as_object_mut().unwrap().remove("stream_options");
            }
            Err(e)
                if e.is::<connection::UnsupportedSummary>()
                    && payload["reasoning"]["summary"] == "auto" =>
            {
                payload["reasoning"]
                    .as_object_mut()
                    .unwrap()
                    .remove("summary");
            }
            Err(e)
                if e.is::<connection::UnsupportedEffort>()
                    && payload["reasoning_effort"].is_string() =>
            {
                payload.as_object_mut().unwrap().remove("reasoning_effort");
            }
            other => break other?,
        }
        emit(Output::Retry);
    };
    drop(payload);
    let member = if m.magpie() {
        magpie::member(res.headers(), secret)
    } else {
        None
    };
    let mut reply = wire::read(res, m, emit).await?;
    reply.member = member;
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn effort_levels_are_adapted_only_for_transport() {
        for (protocol, pointer, top) in [
            ("chat", "/reasoning_effort", ["xhigh", "xhigh"]),
            ("responses", "/reasoning/effort", ["xhigh", "xhigh"]),
            ("anthropic", "/output_config/effort", ["xhigh", "max"]),
            (
                "gemini",
                "/generationConfig/thinkingConfig/thinkingLevel",
                ["HIGH", "HIGH"],
            ),
        ] {
            let mut model = Model {
                protocol: protocol.into(),
                ..Model::default()
            };
            for (i, level) in ["low", "medium", "high", "xhigh", "max"].iter().enumerate() {
                model.effort = (*level).into();
                model.validate_effort(level).unwrap();
                let payload = body(&model, "", &[], &[]);
                let expected = match i {
                    3 | 4 => top[i - 3].to_owned(),
                    _ if protocol == "gemini" => level.to_ascii_uppercase(),
                    _ => (*level).to_owned(),
                };
                assert_eq!(payload.pointer(pointer).unwrap(), &json!(expected));
                assert_eq!(model.effort, *level);
            }
            assert!(model.validate_effort("unknown").is_err());
        }
    }

    #[test]
    fn hidden_split() {
        let mut f = Visible::default();
        let out = ["a<th", "ink>private", "</th", "ink>b < 9"]
            .map(|x| f.push(x))
            .join("");
        assert_eq!(out, "ab < 9");
        assert_eq!(
            f.push("1 < 3 <analysis>private</analysis>结果"),
            "1 < 3 结果"
        );
    }
    #[test]
    fn responses_final_snapshot_keeps_missing_suffix_without_duplicating_deltas() {
        let mut reply = Reply::default();
        reply
            .frame(
                "responses",
                &json!({"type":"response.output_text.delta","delta":"回"}),
            )
            .unwrap();
        reply.frame("responses",&json!({"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"回答：\n```rust\nfn main() {}\n```"}]}]}})).unwrap();
        reply.validate().unwrap();
        assert_eq!(reply.text, "回答：\n```rust\nfn main() {}\n```");
    }
    #[test]
    fn responses_interleaved_resources_do_not_drop_each_others_suffixes() {
        let mut reply = Reply::default();
        for event in [
            json!({"type":"response.output_text.delta","output_index":0,"content_index":0,"delta":"甲"}),
            json!({"type":"response.output_text.delta","output_index":1,"content_index":0,"delta":"乙"}),
            json!({"type":"response.output_text.done","output_index":0,"content_index":0,"text":"甲一"}),
            json!({"type":"response.output_text.done","output_index":1,"content_index":0,"text":"乙二"}),
            json!({"type":"response.completed","response":{"status":"completed","output":[
                {"type":"message","content":[{"type":"output_text","text":"甲一"},{"type":"output_text","text":"乙二"}]}
            ]}}),
        ] {
            reply.frame("responses", &event).unwrap();
        }
        reply.validate().unwrap();
        assert_eq!(reply.text, "甲一乙二");
    }

    #[test]
    fn responses_with_only_item_ids_keep_separate_buffers() {
        let mut reply = Reply::default();
        for event in [
            json!({"type":"response.output_text.delta","item_id":"a","delta":"甲"}),
            json!({"type":"response.output_text.delta","item_id":"b","delta":"乙"}),
            json!({"type":"response.output_text.done","item_id":"a","text":"甲一"}),
            json!({"type":"response.output_text.done","item_id":"b","text":"乙二"}),
            json!({"type":"response.completed","response":{"status":"completed"}}),
        ] {
            reply.frame("responses", &event).unwrap();
        }
        assert_eq!(reply.text, "甲一乙二");
    }

    #[test]
    fn sparse_completion_preserves_other_items_and_orders_late_deltas() {
        let mut reply = Reply::default();
        for event in [
            json!({"type":"response.output_text.delta","output_index":0,"item_id":"a","delta":"甲"}),
            json!({"type":"response.output_text.delta","output_index":3,"item_id":"b","delta":"乙"}),
            json!({"type":"response.output_text.delta","output_index":0,"item_id":"a","delta":"🌿"}),
            json!({"type":"response.completed","response":{"output":[{"type":"message","id":"b","content":[{"type":"output_text","text":"乙二"}]}]}}),
        ] {
            reply.frame("responses", &event).unwrap();
        }
        assert_eq!(reply.text, "甲🌿乙二");
        assert!(reply.replaced && reply.response_parts.is_empty());
    }

    #[test]
    fn rejected_nested_reasoning_keeps_visible_blocks_and_tool_pairs() {
        let mut items = vec![
            json!({"type":"message","content":[{"type":"reasoning","encrypted_content":"old"},{"type":"output_text","text":"保留"}]}),
            json!({"type":"function_call","call_id":"abc"}),
            json!({"type":"function_call_output","call_id":"abc","output":"ok"}),
        ];
        assert!(remove_rejected_reasoning(&mut items));
        assert_eq!(
            items[0]["content"],
            json!([{"type":"output_text","text":"保留"}])
        );
        assert_eq!(items.len(), 3);
        assert!(!remove_rejected_reasoning(&mut items));
    }

    #[test]
    fn responses_cap_sparse_parts_and_reject_replay_after_output() {
        let mut reply = Reply::default();
        for i in 0..MAX_PARTS {
            reply.response_text((i, 0), "x", false).unwrap();
        }
        assert!(reply.response_text((MAX_PARTS, 0), "x", false).is_err());
        let error = reply
            .frame(
                "responses",
                &json!({"type":"error","code":"invalid_encrypted_content"}),
            )
            .unwrap_err();
        assert!(!error.is::<EncryptedReasoningRejected>());
        let mut filtered = Reply::default();
        let hidden = format!("<think>{}", "x".repeat(MAX_RESPONSE / 2));
        filtered.response_text((0, 0), &hidden, false).unwrap();
        assert!(filtered.response_text((1, 0), &hidden, false).is_err());
    }

    #[test]
    fn responses_part_snapshots_complete_code_without_duplicating_or_exposing_text() {
        let mut reply = Reply::default();
        let start = "<think>private</think>```rust\nfn ";
        let code = format!("{start}main() {{}}\n```");
        for event in [
            json!({"type":"response.output_text.delta","delta":start}),
            json!({"type":"response.output_text.done","text":code}),
            json!({"type":"response.output_text.done","content_index":1,"text":"\n中文"}),
            json!({"type":"response.output_item.done","item":{"type":"message","content":[
                {"type":"output_text","text":code}, {"type":"output_text","text":"\n中文"}]}}),
            json!({"type":"response.output_item.done","output_index":1,"item":{"type":"message","content":[
                {"type":"output_text","text":"🌿"}]}}),
            json!({"type":"response.completed","response":{"status":"completed","output":[]}}),
        ] {
            reply.frame("responses", &event).unwrap();
        }
        reply.validate().unwrap();
        assert_eq!(reply.text, "```rust\nfn main() {}\n```\n中文🌿");
        assert_eq!(visible_text("Vec<T"), "Vec<T");
        assert_eq!(visible_text("1 <"), "1 <");
        assert_eq!(visible_text("1 <think>hidden<"), "1 ");
    }
    #[test]
    fn mislabeled_private_blocks_do_not_enter_visible_deltas_or_summaries() {
        let mut responses = Reply::default();
        for frame in [
            json!({"type":"response.output_item.added","item":{"type":"reasoning","id":"r"}}),
            json!({"type":"response.output_text.delta","item_id":"r","delta":"private"}),
            json!({"type":"response.content_part.done","item_id":"r","part":{"type":"text","text":"private"}}),
            json!({"type":"response.reasoning_summary_text.delta","item_id":"r","delta":"已核对"}),
            json!({"type":"response.output_text.delta","item_id":"msg","delta":"完成"}),
            json!({"type":"response.completed","response":{"status":"completed"}}),
        ] {
            responses.frame("responses", &frame).unwrap();
            assert!(!responses.text.contains("private"));
        }
        assert_eq!(responses.public_summary(), Some("已核对"));
        assert_eq!(responses.text, "完成");

        let mut anthropic = Reply::default();
        for frame in [
            json!({"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}),
            json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"private"}}),
            json!({"type":"content_block_start","index":1,"content_block":{"type":"text","text":"公"}}),
            json!({"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"开"}}),
            json!({"type":"message","content":[{"type":"thinking","thinking":"private"},{"type":"text","text":"公开进度"}]}),
        ] {
            anthropic.frame("anthropic", &frame).unwrap();
            assert!(!anthropic.text.contains("private"));
        }
        assert_eq!(anthropic.text, "公开进度");
        assert_eq!(anthropic.public_summary(), None);
        assert_eq!(anthropic.continuation.len(), 1);
    }

    #[test]
    fn flattened_completion_extends_the_last_streamed_part_once() {
        let mut reply = Reply::default();
        for event in [
            json!({"type":"response.output_text.delta","content_index":0,"delta":"任"}),
            json!({"type":"response.output_text.delta","content_index":1,"delta":"务"}),
            json!({"type":"response.output_item.done","item":{"type":"message","content":[{"type":"output_text","text":"任务完"}]}}),
            json!({"type":"response.completed","response":{"output":[{"type":"message","content":[{"type":"output_text","text":"任务完成"}]}],"output_text":"任务完成"}}),
        ] {
            reply.frame("responses", &event).unwrap();
        }
        assert_eq!(reply.text, "任务完成");
    }

    #[test]
    fn summaries_are_public_only_bounded_and_deduplicated() {
        let mut reply = Reply::default();
        for event in [
            json!({"type":"response.reasoning_text.delta","delta":"hidden"}),
            json!({"type":"response.reasoning_summary_text.delta","delta":"计划<th"}),
            json!({"type":"response.reasoning_summary_text.delta","delta":"ink>hidden</think>"}),
            json!({"type":"response.reasoning_summary_text.done","text":"计划<think>hidden</think>完成"}),
            json!({"type":"response.reasoning_summary_part.done","summary_index":1,"part":{"type":"summary_text","text":"复核"}}),
            json!({"type":"response.completed","response":{"output":[{"type":"reasoning","encrypted_content":"hidden","summary":[{"type":"summary_text","text":"计划<think>hidden</think>完成"},{"type":"summary_text","text":"复核"},{"type":"reasoning_text","text":"hidden"}]}],"output_text":"答案"}}),
        ] {
            reply.frame("responses", &event).unwrap();
        }
        assert_eq!(reply.public_summary(), Some("计划完成\n\n复核"));
        assert_eq!(reply.text, "答案");
        let mut chat = Reply::default();
        chat.frame(
            "chat",
            &json!({"choices":[{"delta":{"reasoning_content":"hidden","reasoning":"hidden"}}]}),
        )
        .unwrap();
        assert_eq!(chat.public_summary(), None);
        chat.frame(
            "chat",
            &json!({"choices":[{"delta":{"reasoning_summary":"文".repeat(20000)}}]}),
        )
        .unwrap();
        assert!(chat.public_summary().unwrap().len() <= 16387);
    }
    #[test]
    fn structured_parts_transcripts_and_media_do_not_expose_binary_fields() {
        let mut r = Reply::default();
        let item = json!({"type":"message","content":[
            {"type":"output_json","json":{"a":1}},
            {"type":"reasoning","text":"private"},
            {"type":"output_audio","transcript":"转录","data":"binary"},
            {"type":"text","text":{"value":"结尾"}}]});
        r.frame(
            "responses",
            &json!({"type":"response.output_item.done","item":item}),
        )
        .unwrap();
        assert_eq!(r.text, "{\"a\":1}转录结尾");
        r.frame(
            "responses",
            &json!({"type":"response.completed","response":{"output":[item]}}),
        )
        .unwrap();
        r.validate().unwrap();
        assert_eq!(r.text, "{\"a\":1}转录结尾");
        for (api, frame, expected) in [
            ("responses", json!({"output_parsed":[1,2]}), "[1,2]"),
            (
                "chat",
                json!({"choices":[{"message":{"audio":{"data":"binary","transcript":"中🌿"}},"finish_reason":"stop"}]}),
                "中🌿",
            ),
            (
                "gemini",
                json!({"candidates":[{"content":{"parts":[{"inlineData":{"data":"binary"}}]},"finishReason":"STOP"}]}),
                "",
            ),
            (
                "anthropic",
                json!({"type":"message","content":[{"type":"image","source":{"data":"binary"}}]}),
                "",
            ),
        ] {
            let mut reply = Reply::default();
            reply.frame(api, &frame).unwrap();
            assert_eq!(reply.text, expected);
            if expected.is_empty() {
                assert!(reply.validate().unwrap_err().to_string().contains("媒体"));
            } else {
                reply.validate().unwrap();
            }
        }
    }
    #[test]
    fn streamed_tool_arguments_match_calls_after_snapshots() {
        let cases = [
            (
                "responses",
                vec![
                    json!({"type":"response.output_item.added","output_index":1,"item":{"type":"function_call","name":"read_file","call_id":"call-1"}}),
                    json!({"type":"response.function_call_arguments.delta","output_index":1,"delta":"{\"path\":"}),
                    json!({"type":"response.function_call_arguments.done","output_index":1,"arguments":{"path":"目录/🌿"}}),
                    json!({"type":"response.output_item.done","output_index":1,"item":{"type":"function_call"}}),
                    json!({"type":"response.completed","response":{"status":"completed","output":[]}}),
                ],
            ),
            (
                "anthropic",
                vec![
                    json!({"type":"content_block_start","index":1,"content_block":{"type":"tool_use","name":"read_file","id":"call-1","input":{}}}),
                    json!({"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"path\":\"目录/"}}),
                    json!({"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"🌿\"}"}}),
                    json!({"type":"message_delta","delta":{"stop_reason":"tool_use"}}),
                    json!({"type":"message_stop"}),
                ],
            ),
        ];
        for (api, events) in cases {
            let mut reply = Reply::default();
            for event in events {
                reply.frame(api, &event).unwrap();
            }
            reply.validate().unwrap();
            assert_eq!(reply.calls.len(), 1);
            let call = &reply.calls[&1];
            assert_eq!(call.id, "call-1");
            assert_eq!(call.name, "read_file");
            assert_eq!(call.arguments().unwrap(), json!({"path":"目录/🌿"}));
        }
    }
    #[test]
    fn gemini_optional_args_and_native_ids_roundtrip() {
        let mut reply = Reply::default();
        reply
            .frame(
                "gemini",
                &json!({"candidates":[{"finishReason":"STOP","content":{"parts":[
                    {"functionCall":{"name":"list_files","id":"a"}},
                    {"functionCall":{"name":"list_files","args":{}}}
                ]}}]}),
            )
            .unwrap();
        reply.validate().unwrap();
        let mut history = Vec::new();
        reply
            .append("gemini", &mut history, &["first".into(), "second".into()])
            .unwrap();
        assert_eq!(history[1]["parts"][0]["functionResponse"]["id"], "a");
        assert!(history[1]["parts"][1]["functionResponse"]
            .get("id")
            .is_none());
    }
    #[test]
    fn four_dialects_roundtrip() {
        for (api, v) in [
            (
                "chat",
                json!({"choices":[{"message":{"tool_calls":[{"id":"t","function":{"name":"read","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}),
            ),
            (
                "responses",
                json!({"status":"completed","output":[{"type":"function_call","call_id":"t","name":"read","arguments":"{}"}]}),
            ),
            (
                "anthropic",
                json!({"type":"message","content":[{"type":"tool_use","id":"t","name":"read","input":{}}]}),
            ),
            (
                "gemini",
                json!({"candidates":[{"finishReason":"STOP","content":{"parts":[{"functionCall":{"name":"read","args":{}}}]}}]}),
            ),
        ] {
            let mut r = Reply::default();
            r.frame(api, &v).unwrap();
            r.validate().unwrap();
            let mut h = vec![];
            r.append(api, &mut h, &["hello".into()]).unwrap();
            assert!(h.last().unwrap().to_string().contains("hello"));
        }
    }
}
