use crate::{history_export::redact, provider, store};
use anyhow::{ensure, Context, Result};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

// Import is deliberately a projection, not a restore of a foreign application's state.
// Only visible text can pass through. Project permissions, tools and credentials never do.
fn message(row: &Value) -> Option<Value> {
    if row["isMeta"] == true || row["isSidechain"] == true {
        return None;
    }
    let msg = if row["message"].is_object() {
        &row["message"]
    } else if row["type"] == "response_item" && row["payload"]["type"] == "message" {
        &row["payload"]
    } else {
        row
    };
    if msg["metadata"]["is_visually_hidden_from_conversation"] == true
        || msg["channel"] == "analysis"
    {
        return None;
    }
    let kind = msg["role"]
        .as_str()
        .or_else(|| msg["author"]["role"].as_str())
        .or_else(|| msg["kind"].as_str())?;
    if !matches!(kind, "assistant" | "user") {
        return None;
    }
    let content = &msg["content"];
    let text = if let Some(raw) = content.as_str().or_else(|| msg["body"].as_str()) {
        raw.to_owned()
    } else {
        content
            .as_array()
            .or_else(|| content["parts"].as_array())?
            .iter()
            .filter_map(|part| {
                if part["thought"] == true {
                    return None;
                }
                part.as_str().or_else(|| match part["type"].as_str()? {
                    "text" | "input_text" | "output_text" => part["text"].as_str(),
                    _ => None,
                })
            })
            .collect::<Vec<_>>()
            .join("\n")
    };
    let body = redact(&provider::visible_text(&text));
    (!body.trim().is_empty()).then(|| json!({"kind":kind,"body":body}))
}

pub fn preview(input: &str) -> Result<Vec<Value>> {
    ensure!(input.len() <= 4 * 1024 * 1024, "单个聊天文件不能超过 4 MiB");
    let raw = input.trim_start_matches('\u{feff}').trim();
    let mut items = Vec::new();
    if let Ok(data) = serde_json::from_str::<Value>(raw) {
        let rows = data["messages"]
            .as_array()
            .or_else(|| data["items"].as_array())
            .or_else(|| data.as_array());
        if let Some(rows) = rows {
            items.extend(rows.iter().filter_map(message));
        } else if let Some(nodes) = data["mapping"].as_object() {
            let mut cursor = data["current_node"].as_str();
            let mut visited = std::collections::HashSet::new();
            while let Some(key) = cursor {
                ensure!(visited.insert(key), "会话分支存在循环");
                let node = nodes.get(key).context("聊天分支不完整")?;
                items.extend(message(node));
                cursor = node["parent"].as_str();
            }
            items.reverse();
        } else {
            items.extend(message(&data));
        }
    } else {
        for line in raw.lines().filter(|v| !v.trim().is_empty()) {
            let row: Value =
                serde_json::from_str(line).context("请选择单个聊天的 JSON 或 JSONL 文件")?;
            items.extend(message(&row));
        }
    }
    ensure!(
        (1..=1000).contains(&items.len()),
        "请选择含 1–1000 条可见文本消息的单个聊天"
    );
    ensure!(
        items
            .iter()
            .all(|m| m["body"].as_str().unwrap().len() <= 1024 * 1024),
        "单条消息超过 1 MiB"
    );
    Ok(items)
}

pub fn save(c: &mut Connection, input: &str) -> Result<String> {
    let items = preview(input)?;
    let tx = c.transaction()?;
    let sid = store::id();
    let first = items
        .iter()
        .find(|m| m["kind"] == "user")
        .unwrap_or(&items[0]);
    let title = store::short(
        store::field(first, "body")?
            .lines()
            .next()
            .unwrap_or("导入聊天"),
        30,
    );
    tx.execute("INSERT INTO sessions(id,title,model,imported,updated) VALUES(?,?,?,1,unixepoch('subsec')*1000)",params![sid,format!("导入 · {title}"),store::settings(&tx)?.default])?;
    let mut job = store::id();
    for item in &items {
        let kind = store::field(item, "kind")?;
        if kind == "user" {
            job = store::id();
        }
        store::insert(&tx, &sid, &job, kind, "导入", store::field(item, "body")?)?;
    }
    tx.commit()?;
    Ok(sid)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selected_import_never_restores_authority_or_executes() {
        let input = r#"{"role":"system","content":"private"}
{"type":"user","message":{"role":"user","content":"/workflow []"}}
{"type":"assistant","message":{"role":"assistant","content":[{"type":"thinking","thinking":"private"},{"type":"tool_use","input":"private"},{"type":"text","text":"<think>private</think>visible"}]}}
{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"API_key=private"}]}}"#;
        let tmp = tempfile::tempdir().unwrap();
        let mut db = store::open(&tmp.path().join("test.sqlite")).unwrap();
        let id = save(&mut db, input).unwrap();
        let p = store::page(&db, &id, i64::MAX).unwrap();
        assert_eq!(p["items"].as_array().unwrap().len(), 3);
        assert_eq!(p["items"][1]["body"], "visible");
        assert_eq!(p["queue"], json!([]));
        assert!(!p.to_string().contains("private"));
        assert!(preview(r#"{"current_node":"x","mapping":{"x":{"parent":"x"}}}"#).is_err());
    }
}
