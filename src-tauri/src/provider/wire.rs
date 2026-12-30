//! Bound transport overhead separately from retained answer text. A one-token SSE
//! event can cost hundreds of bytes on the wire even for a short visible answer.
use super::{disconnected, Model, Output, Reply, MAX_RESPONSE};
use anyhow::{ensure, Context, Result};
use eventsource_stream::Eventsource;
use futures_util::{stream, StreamExt, TryStreamExt};
use serde_json::Value;
use std::time::Duration;
use tokio::time::timeout;
use tokio_util::{
    codec::{FramedRead, LinesCodec},
    io::StreamReader,
};

const MAX_WIRE: usize = 64 * 1024 * 1024;
const IDLE: Duration = Duration::from_secs(90);

// serde_json's recursion limit alone does not bound the heap cost of e.g. a
// flat array of tiny values. Count structural bytes, not punctuation in code.
pub(super) fn parse(data: &[u8]) -> Result<Value> {
    ensure!(data.len() <= MAX_RESPONSE, "单个 JSON 帧超过 8 MiB");
    let (mut depth, mut nodes) = (0usize, 0usize);
    let (mut string, mut escape) = (false, false);
    for &byte in data {
        if string {
            if escape {
                escape = false;
            } else if byte == b'\\' {
                escape = true;
            } else if byte == b'"' {
                string = false;
            }
            continue;
        }
        match byte {
            b'"' => string = true,
            b'[' | b'{' => {
                depth += 1;
                nodes += 1;
            }
            b']' | b'}' => depth = depth.saturating_sub(1),
            b',' | b':' => nodes += 1,
            _ => continue,
        }
        ensure!(depth <= 48 && nodes <= 100_000, "JSON 结构过大或嵌套过深");
    }
    serde_json::from_slice(data).context("模型返回了无效 JSON")
}

fn frames(reply: &mut Reply, api: &str, value: &Value) -> Result<()> {
    if let Some(array) = value.as_array() {
        for frame in array {
            ensure!(frame.is_object(), "响应数组中存在无效帧");
            reply.frame(api, frame)?;
        }
    } else {
        ensure!(value.is_object(), "端点未返回模型消息");
        reply.frame(api, value)?;
    }
    Ok(())
}

pub(super) async fn read(
    res: reqwest::Response,
    m: &Model,
    mut emit: impl FnMut(Output<'_>),
) -> Result<Reply> {
    let mut reply = Reply::default();
    let content = res
        .headers()
        .get("content-type")
        .and_then(|s| s.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mut chunks = res.bytes_stream();
    let mut first = Vec::new();
    let mut received = 0;
    // Some gateways mislabel SSE as JSON (or vice versa). Sniff across empty
    // chunks and a fragmented UTF-8 BOM, without waiting for a complete frame.
    loop {
        let bytes = timeout(IDLE, chunks.next())
            .await
            .context("模型未返回数据")?
            .ok_or_else(disconnected)??;
        received += bytes.len();
        ensure!(received <= MAX_RESPONSE, "模型响应前缀过大");
        first.extend_from_slice(&bytes);
        if first.len() < 3 && b"\xef\xbb\xbf".starts_with(&first) {
            continue;
        }
        let prefix = first
            .strip_prefix(b"\xef\xbb\xbf")
            .unwrap_or(&first)
            .trim_ascii_start();
        if !prefix.is_empty() {
            first.drain(..first.len() - prefix.len());
            break;
        }
        first.clear();
    }
    let json = matches!(first[0], b'{' | b'[');
    let ndjson = json && (content.contains("ndjson") || content.contains("jsonl"));
    if json && !ndjson {
        while let Some(chunk) = timeout(IDLE, chunks.next())
            .await
            .context("模型 90 秒没有返回新数据")?
        {
            let bytes = chunk?;
            ensure!(
                first.len() + bytes.len() <= MAX_RESPONSE,
                "完整 JSON 超过 8 MiB，请分段回答"
            );
            first.extend_from_slice(&bytes);
        }
        let value = parse(&first)?;
        drop(first);
        frames(&mut reply, &m.protocol, &value)?;
        ensure!(reply.done, "模型未返回完整 JSON 回答，请核对协议");
        if let Some(summary) = reply.public_summary() {
            emit(Output::Summary(summary));
        }
        emit(Output::Text(&reply.text));
    } else {
        reply.streamed = true;
        // LinesCodec keeps an incremental cursor even for a multi-megabyte line.
        // Let the SSE library handle comments, event names and multi-line data.
        // SSE `:keep-alive` lines are consumed by eventsource without emitting
        // events. Reset the wire idle timer for packets, not just decoded tokens.
        let packets = stream::try_unfold(chunks, |mut chunks| async move {
            let next = timeout(IDLE, chunks.next())
                .await
                .map_err(|_| std::io::Error::from(std::io::ErrorKind::TimedOut))?
                .transpose()
                .map_err(std::io::Error::other)?;
            Ok::<_, std::io::Error>(next.map(|bytes| (bytes, chunks)))
        })
        .boxed();
        let chunks = stream::once(std::future::ready(Ok(first.into()))).chain(packets.and_then(
            move |bytes| {
                received += bytes.len();
                std::future::ready(if received > MAX_WIRE {
                    Err(std::io::Error::from(std::io::ErrorKind::InvalidData))
                } else {
                    Ok(bytes)
                })
            },
        ));
        let mut buffered = 0;
        let lines = FramedRead::new(
            StreamReader::new(chunks),
            LinesCodec::new_with_max_length(MAX_RESPONSE),
        )
        .map(move |line| -> Result<Vec<u8>> {
            let mut line = line.map_err(|error| match error {
                tokio_util::codec::LinesCodecError::Io(e)
                    if e.kind() != std::io::ErrorKind::InvalidData =>
                {
                    anyhow::anyhow!(disconnected())
                }
                _ => anyhow::anyhow!("流式数据超过限制（单行 8 MiB、传输 64 MiB）或不是 UTF-8"),
            })?;
            if ndjson {
                line.insert_str(0, "data: ");
                line.push('\n');
            } else if line.is_empty() {
                buffered = 0;
            } else {
                buffered += line.len() + 1;
                ensure!(buffered <= MAX_RESPONSE, "单个流式事件超过 8 MiB");
            }
            line.push('\n');
            Ok(line.into_bytes())
        })
        .chain(stream::iter([Ok(vec![b'\n'])]));
        let mut events = lines.eventsource();
        let mut count = 0;
        let mut draft: Option<(usize, usize, std::time::Instant)> = None;
        loop {
            // A usage-only trailer is optional. Never replay completed tool calls
            // because the gateway closed before its accounting trailer arrived.
            if reply.done {
                if m.protocol == "chat"
                    && m.stream
                    && (reply.usage.tokens().is_none() || reply.usage.cache().is_none())
                {
                    // Some gateways split totals and cache details across events.
                    // Bound the whole grace period, not each individual trailer.
                    let grace = if reply.usage.tokens().is_some() {
                        100
                    } else {
                        1500
                    };
                    let _ = timeout(Duration::from_millis(grace), async {
                        for _ in 0..8 {
                            let Some(Ok(trailer)) = events.next().await else {
                                break;
                            };
                            let data = trailer.data.trim();
                            if data == "[DONE]" {
                                break;
                            }
                            if let Ok(frame) = parse(data.as_bytes()) {
                                reply.usage.observe("chat", &frame);
                                if reply.usage.tokens().is_some() && reply.usage.cache().is_some() {
                                    break;
                                }
                            }
                        }
                    })
                    .await;
                }
                break;
            }
            let Some(event) = timeout(Duration::from_secs(420), events.next())
                .await
                .context("模型 420 秒仅返回心跳，未收到有效事件")?
            else {
                break;
            };
            let event = event.map_err(|e| match e {
                eventsource_stream::EventStreamError::Transport(err) => err,
                _ => anyhow::anyhow!("SSE 响应格式无效"),
            })?;
            let frame = event.data.trim();
            if frame == "[DONE]" {
                reply.done = true;
                break;
            }
            if frame.is_empty() {
                continue;
            }
            count += 1;
            if count % 128 == 0 {
                tokio::task::yield_now().await;
            }
            let before = reply.text.len();
            let prior_summary = reply.summary.text.len();
            let was_thinking = reply.thinking;
            let mut value = parse(frame.as_bytes())?;
            if value.is_object()
                && value["type"].is_null()
                && event.event != "message"
                && !event.event.is_empty()
            {
                value["type"] = Value::String(event.event);
            }
            frames(&mut reply, &m.protocol, &value)?;
            if !was_thinking && reply.thinking && reply.text.is_empty() {
                emit(Output::Thinking);
            }
            if reply.summary.text.len() > prior_summary {
                emit(Output::Summary(&reply.summary.text[prior_summary..]));
            }
            // Bound file preview updates independently of assistant text deltas.
            if !reply.done {
                if let Some((&index, call)) = reply.calls.last_key_value() {
                    if matches!(
                        call.name.as_str(),
                        "write_file" | "edit_file" | "save_artifact"
                    ) {
                        let bytes = call.args.len();
                        if draft.is_none_or(|(prev, seen, at)| {
                            index != prev
                                || (bytes > seen
                                    && (seen == 0 || at.elapsed() >= Duration::from_millis(180)))
                        }) {
                            emit(Output::FileDraft(call));
                            draft = Some((index, bytes, std::time::Instant::now()));
                        }
                    }
                }
            }
            if std::mem::take(&mut reply.replaced) {
                emit(Output::Replace(&reply.text));
            } else if let Some(delta) = reply.text.get(before..).filter(|s| !s.is_empty()) {
                emit(Output::Text(delta));
            }
        }
        // Some compatible endpoints send only [DONE], without response.completed.
        if reply.done && m.protocol == "responses" {
            reply.settle_parts();
            if std::mem::take(&mut reply.replaced) {
                emit(Output::Replace(&reply.text));
            }
        }
    }
    let tail = reply.filter.finish();
    if !tail.is_empty() {
        reply.text.push_str(tail);
        emit(Output::Text(tail));
    }
    reply.validate()?;
    Ok(reply)
}
