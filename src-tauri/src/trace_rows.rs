//! A bounded public projection of one persisted conversation. Never serialize
//! the model request, arbitrary activity fields, tool payloads, or live state.
use crate::{history_export::redact, provider::visible_text};
use anyhow::{ensure, Result};
use regex::Regex;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::sync::LazyLock;

pub(crate) struct Snapshot {
    pub text: String,
    pub clipped: bool,
    pub rows: usize,
}

fn public_body(raw: &str) -> String {
    // Filter before clipping, so an oversized credential line never loses its
    // identifying prefix and reappears as an apparently harmless suffix.
    static EXTRA: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?im)(?:api[\s_-]*key|access[\s_-]*token|密码|密钥|令牌|reasoning_content|encrypted_content|private_key)["']?\s*[:=：][^\r\n]*|(?-u:\b)(?:sk-|gh[pousr]_|github_pat_|AIza)[a-zA-Z0-9_-]{8,}|-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|\z)"#).unwrap()
    });
    let filtered;
    let visible = if raw.contains('<') {
        filtered = visible_text(raw);
        filtered.as_str()
    } else {
        raw
    };
    redact(&EXTRA.replace_all(visible, "[敏感字段已隐藏]"))
}

fn tool_name(name: &str) -> Option<&str> {
    // Tool labels can also contain free-form subtask notes. Never copy them.
    matches!(
        name,
        "ask"
            | "browser"
            | "code_intel"
            | "code_search"
            | "computer"
            | "delegate"
            | "edit_file"
            | "git"
            | "goal"
            | "list_files"
            | "mcp"
            | "member_brief"
            | "read_file"
            | "read_lines"
            | "read_workflow"
            | "save_artifact"
            | "shell"
            | "team"
            | "team_read"
            | "web_fetch"
            | "web_search"
            | "workflow"
            | "write_file"
    )
    .then_some(name)
}

fn record(row: &rusqlite::Row<'_>) -> Result<Value> {
    let kind = row.get_ref(1)?.as_str()?;
    let raw = row.get_ref(2)?.as_str_or_null()?.unwrap_or_default();
    let body = if kind == "user" && raw.starts_with("/workflow ") {
        "工作流".to_owned()
    } else {
        public_body(raw)
    };
    let mut item = json!({"id":row.get::<_,i64>(0)?, "kind":kind,
        "created":row.get::<_,Option<i64>>(3)?});
    item["body"] = Value::String(body);
    if let Some(id) = row
        .get_ref(4)?
        .as_str_or_null()?
        .and_then(|s| uuid::Uuid::parse_str(s).ok())
    {
        item["job"] = json!(id.to_string());
    }
    let meta = row
        .get_ref(5)?
        .as_str_or_null()?
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .unwrap_or_default();
    let mut activity = json!({});
    if kind == "tool" {
        let label = row.get_ref(6)?.as_str_or_null()?.unwrap_or_default();
        activity["name"] = json!(meta["name"]
            .as_str()
            .and_then(tool_name)
            .or_else(|| tool_name(label))
            .unwrap_or("tool"));
    }
    for key in ["ok", "partial", "streamed"] {
        if let Some(flag) = meta[key].as_bool() {
            activity[key] = json!(flag);
        }
    }
    for key in ["elapsed", "duration", "wait", "added", "removed"] {
        if let Some(n) = meta[key].as_u64() {
            activity[key] = json!(n);
        }
    }
    if activity
        .as_object()
        .is_some_and(|fields| !fields.is_empty())
    {
        item["activity"] = activity;
    }
    Ok(item)
}

// Include JSON string escaping and the terminating newline in the budget.
// Scan backwards once, preserving whole Unicode scalars and the newest text.
fn clipped_line(mut item: Value, limit: usize) -> Result<String> {
    item["clipped"] = json!(true);
    let body = item["body"].take();
    item["body"] = json!("");
    for key in ["job", "activity", "created", "id"] {
        if item.to_string().len() < limit {
            break;
        }
        item.as_object_mut().unwrap().remove(key);
    }
    let header = item.to_string().len() + 1;
    ensure!(header <= limit, "日志大小限制过小，无法容纳单条 JSON 记录");
    let mut remaining = limit - header;
    let body = body.as_str().unwrap_or_default();
    let mut start = body.len();
    for (i, ch) in body.char_indices().rev() {
        let cost = match ch {
            '"' | '\\' | '\n' | '\r' | '\t' | '\u{8}' | '\u{c}' => 2,
            '\0'..='\u{1f}' => 6,
            _ => ch.len_utf8(),
        };
        if cost > remaining {
            break;
        }
        remaining -= cost;
        start = i;
    }
    item["body"] = json!(&body[start..]);
    Ok(format!("{item}\n"))
}

pub(crate) fn snapshot(db: &Connection, sid: &str, limit: usize) -> Result<Snapshot> {
    ensure!(
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?)",
            [sid],
            |row| row.get::<_, bool>(0)
        )?,
        "会话不存在或已删除"
    );
    // The (sid,id) index also orders rows written in the same second. A job ID
    // alone is insufficient: forked conversations can share the same job.
    let mut stmt = db.prepare_cached(
        "SELECT id,kind,CASE WHEN kind='tool' THEN '' ELSE body END,created,job,
                CASE WHEN octet_length(activity)<=65536 THEN activity END,
                CASE WHEN kind='tool' THEN label END
         FROM messages WHERE sid=? AND kind IN ('user','assistant','progress','tool','error','interrupted')
           AND NOT(kind='progress' AND coalesce(label,'')='待写入')
           AND NOT(kind='tool' AND coalesce(label,'')='todo_write')
         ORDER BY id DESC")?;
    let mut cursor = stmt.query([sid])?;
    let mut lines: Vec<String> = Vec::new();
    let mut remaining = limit;
    let mut clipped = false;
    while let Some(row) = cursor.next()? {
        let item = record(row)?;
        if item["kind"] == "progress" && item["body"].as_str().unwrap_or_default().trim().is_empty()
        {
            continue;
        }
        if item["body"].as_str().is_some_and(|s| s.len() < remaining) {
            let line = format!("{item}\n");
            if line.len() <= remaining {
                remaining -= line.len();
                lines.push(line);
                continue;
            }
        }
        // Do not fragment every boundary row. Keep whole lines unless even
        // the newest row alone exceeds the budget. Mark the first saved row.
        clipped = true;
        let oldest = if let Some(line) = lines.pop() {
            remaining += line.len();
            serde_json::from_str(&line)?
        } else {
            item
        };
        lines.push(clipped_line(oldest, remaining)?);
        break;
    }
    lines.reverse();
    Ok(Snapshot {
        text: lines.concat(),
        rows: lines.len(),
        clipped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store;

    fn fixture() -> Result<Connection> {
        let db = store::open(std::path::Path::new(":memory:"))?;
        db.execute_batch("INSERT INTO sessions(id,title,summary) VALUES ('a','甲','hidden-memory'),('b','乙','');")?;
        Ok(db)
    }

    #[test]
    fn trace_rows_exclude_private_fields_and_other_branches() -> Result<()> {
        let db = fixture()?;
        let job = store::id();
        assert_eq!(snapshot(&db, "a", 4096)?.rows, 0);
        assert!(snapshot(&db, "missing", 4096).is_err());
        store::insert(&db, "b", &job, "user", "", "hidden-branch")?;
        store::insert(&db, "a", &job, "system", "", "hidden-system")?;
        store::insert(&db, "a", &job, "progress", "待写入", "hidden-draft")?;
        store::insert(
            &db,
            "a",
            &job,
            "user",
            "hidden-model",
            "你好\nAuthorization: Bearer hidden-key\n密钥：hidden-secret",
        )?;
        store::insert(
            &db,
            "a",
            &job,
            "progress",
            "",
            "正在核对<think>hidden-thought</think>",
        )?;
        store::insert_record(
            &db,
            "a",
            &job,
            "tool",
            "hidden-label",
            "hidden-output",
            Some(json!({
                "name":"read_file","command":"hidden-command","summary":"hidden-summary","ok":true,
                "duration":13,"path":"hidden-path","elapsed":"hidden-type","reasoning_content":"hidden-private"
            })),
        )?;
        store::insert(
            &db,
            "a",
            &job,
            "assistant",
            "",
            "結果 🌿\nsk-hidden-token123",
        )?;
        let out = snapshot(&db, "a", 4096)?;
        assert_eq!(out.rows, 4);
        assert!(!out.clipped && !out.text.contains("hidden-"));
        let rows = out
            .text
            .lines()
            .map(serde_json::from_str::<Value>)
            .collect::<serde_json::Result<Vec<_>>>()?;
        assert_eq!(rows[0]["job"], job);
        assert_eq!(rows[1]["body"], "正在核对");
        assert_eq!(
            rows[2]["activity"],
            json!({"name":"read_file","ok":true,"duration":13})
        );
        assert!(out.text.contains("結果 🌿"));
        Ok(())
    }

    #[test]
    fn trace_rows_roll_whole_lines_and_bound_one_unicode_record() -> Result<()> {
        let db = fixture()?;
        for n in 0..20 {
            store::insert(&db, "a", "", "assistant", "", &format!("{n:02} 中文🌿"))?;
        }
        let all = snapshot(&db, "a", 10000)?;
        assert_eq!(snapshot(&db, "a", all.text.len())?.text, all.text);
        let out = snapshot(&db, "a", 350)?;
        assert!(out.clipped && out.rows >= 2 && out.rows < 20 && out.text.len() <= 350);
        let rows = out
            .text
            .lines()
            .map(serde_json::from_str::<Value>)
            .collect::<serde_json::Result<Vec<_>>>()?;
        assert_eq!(rows[0]["clipped"], true);
        assert_eq!(rows.last().unwrap()["body"], "19 中文🌿");
        assert!(rows
            .windows(2)
            .all(|p| p[0]["id"].as_i64() < p[1]["id"].as_i64()));
        let huge = format!(
            "password={}\n{}结尾🌿",
            "hidden-".repeat(300),
            "汉🌿\n\"\\\u{1}".repeat(500)
        );
        store::insert(&db, "a", "", "assistant", "", &huge)?;
        let out = snapshot(&db, "a", 180)?;
        assert!(out.clipped && out.rows == 1 && out.text.len() <= 180 && out.text.ends_with('\n'));
        let item: Value = serde_json::from_str(&out.text)?;
        assert_eq!(item["clipped"], true);
        assert!(item["body"].as_str().unwrap().ends_with("结尾🌿"));
        assert!(!out.text.contains("hidden-"));
        Ok(())
    }
}
