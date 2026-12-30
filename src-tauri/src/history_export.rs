//! Explicit local snapshots. Only public, persisted chat rows are eligible, never runtime prompts,
//! queued drafts, credentials, raw provider traffic or files mentioned by tool output.
use anyhow::{bail, ensure, Context, Result};
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::sync::LazyLock;

const PAGE_BYTES: usize = 256 * 1024;
const PAGE_ROWS: usize = 200;

pub struct Snapshot {
    sid: String,
    job: Option<String>,
    title: String,
    project: String,
    records: Vec<String>,
    before: Option<i64>,
    clipped: bool,
}

pub fn latest_job(db: &Connection, sid: &str) -> Result<String> {
    db.query_row(
        "SELECT job FROM messages WHERE sid=? AND job!='' ORDER BY id DESC LIMIT 1",
        [sid],
        |r| r.get(0),
    )
    .optional()?
    .context("该会话暂无已开始的任务")
}

// A branch inherits its source's task IDs. Never combine rows from separate chats.
fn resolve(db: &Connection, input: &Value) -> Result<(String, Option<String>)> {
    let mut sid = input["sid"].as_str().unwrap_or_default().trim();
    let mut job = input["job"].as_str();
    if let Some(id) = input["lookup"].as_str() {
        let id = id.trim();
        ensure!(
            !id.is_empty() && id.len() <= 128,
            "请输入完整会话 ID 或任务 ID"
        );
        if db.query_row(
            "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?)",
            [id],
            |r| r.get::<_, bool>(0),
        )? {
            sid = id;
            job = None;
        } else {
            job = Some(id);
        }
    }
    if sid.is_empty() {
        let id = job.context("请指定会话或任务")?;
        let mut stmt =
            db.prepare("SELECT DISTINCT sid FROM messages WHERE job=? AND job!='' LIMIT 2")?;
        let mut rows = stmt.query([id])?;
        let Some(row) = rows.next()? else {
            let pending =
                db.query_row("SELECT EXISTS(SELECT 1 FROM queue WHERE id=?)", [id], |r| {
                    r.get::<_, bool>(0)
                })?;
            if pending {
                bail!("该任务尚未运行，暂无日志");
            }
            bail!("本机未找到对应会话或任务，请检查完整 ID");
        };
        let found = row.get::<_, String>(0)?;
        ensure!(
            rows.next()?.is_none(),
            "该任务存在于多个分支。请用 会话ID/任务ID 指定来源，或从模型轨迹中引用"
        );
        return Ok((found, Some(id.to_owned())));
    }
    if input["latest"] == true {
        return Ok((sid.to_owned(), Some(latest_job(db, sid)?)));
    }
    Ok((sid.to_owned(), job.map(str::to_owned)))
}

pub fn read(db: &Connection, input: &Value) -> Result<Snapshot> {
    let (sid, job) = resolve(db, input)?;
    let (title,project) = db.query_row("SELECT s.title,coalesce(p.name,'独立会话') FROM sessions s LEFT JOIN projects p ON p.id=s.project WHERE s.id=?", [&sid], |row| Ok((row.get(0)?, row.get(1)?))).optional()?.context("会话不存在或已删除")?;
    let mut out = Snapshot {
        sid,
        job,
        title,
        project,
        records: Vec::new(),
        before: None,
        clipped: false,
    };
    let mut sql = String::from("SELECT id,kind,label,body,datetime(created,'unixepoch'),job FROM messages WHERE sid=?1 AND id<?2 AND kind IN ('user','assistant','progress','tool','error','interrupted')");
    if out.job.is_some() {
        sql.push_str(" AND job=?3");
    }
    sql.push_str(" ORDER BY id DESC");
    let mut stmt = db.prepare(&sql)?;
    let before = input["before"].as_i64().unwrap_or(i64::MAX);
    let mut rows = match &out.job {
        Some(job) => stmt.query(params![out.sid, before, job])?,
        None => stmt.query(params![out.sid, before])?,
    };
    let mut remaining = PAGE_BYTES;
    let mut oldest = None;
    while let Some(row) = rows.next()? {
        let body = row.get_ref(3)?.as_str()?;
        let label = row.get_ref(2)?.as_str()?;
        let task = row.get_ref(5)?.as_str_or_null()?.unwrap_or_default();
        let cost = body.len() + label.len() + task.len() + 60;
        if out.records.len() >= PAGE_ROWS || (!out.records.is_empty() && cost > remaining) {
            out.before = oldest;
            break;
        }
        oldest = Some(row.get::<_, i64>(0)?);
        remaining = remaining.saturating_sub(cost);
        let role = match row.get_ref(1)?.as_str()? {
            "user" => "用户",
            "assistant" => "助手",
            "tool" => "工具",
            "progress" => "进度",
            "error" => "错误",
            _ => "中断",
        };
        let time = row.get_ref(4)?.as_str()?;
        let mut record = format!("[{time} UTC · {role} · {label}] {task}\n{body}");
        if record.len() > PAGE_BYTES {
            record.truncate(record.floor_char_boundary(PAGE_BYTES));
            record.push_str("\n[单条记录过长，后续内容已截断]");
            out.clipped = true;
        }
        out.records.push(record);
    }
    ensure!(!out.records.is_empty(), "没有可读取的会话记录或任务日志");
    Ok(out)
}

// Best effort for secrets pasted in a visible message. Still require review before sharing.
pub(crate) fn redact(text: &str) -> String {
    static KEY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?im)(?:\b(?:authorization|cookie|set-cookie|[\w-]*api[_-]?key|[\w-]*token|password|[\w-]*secret)\b["']?\s*[:=]|\bbearer\s+)[^\r\n]*|\b(?:sk-|github_pat_|ghp_)[a-zA-Z0-9_-]{8,}"#).unwrap()
    });
    KEY.replace_all(text, "[敏感字段已隐藏]").into_owned()
}

pub fn turns(db: &Connection, sid: &str, anchor: i64) -> Result<Value> {
    // Keep the rail near the visible history window. Count on the partial index,
    // not by reading the text of every prompt in a long imported conversation.
    let count: usize = db.query_row(
        "SELECT count(*) FROM messages WHERE sid=? AND kind='user' AND id<=?",
        params![sid, anchor],
        |row| row.get(0),
    )?;
    let offset = count.saturating_sub(if anchor == i64::MAX { 256 } else { 128 });
    let mut stmt = db.prepare(
        "SELECT m.id, substr(m.body,1,60),
                EXISTS(SELECT 1 FROM turn_bookmarks b WHERE b.message=m.id AND b.sid=m.sid)
         FROM messages m WHERE m.sid=? AND m.kind='user' ORDER BY m.id LIMIT 256 OFFSET ?",
    )?;
    let mut number = offset;
    let rows = stmt
        .query_map(params![sid, offset], |r| {
            number += 1;
            let label: String = r.get(1)?;
            Ok(json!({"id":r.get::<_,i64>(0)?,"number":number,"label":redact(&label),"saved":r.get::<_,bool>(2)?}))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Value::Array(rows))
}

// Resolve exactly one user anchor and its public final reply. The next user row
// bounds the turn even for imported histories without job IDs.
pub fn turn_preview(db: &Connection, sid: &str, id: i64) -> Result<Value> {
    db.query_row(
        "SELECT substr(m.body,1,200),
           (SELECT substr(a.body,1,440) FROM messages a
            WHERE a.sid=m.sid AND a.kind='assistant' AND a.id>m.id AND a.id<coalesce(
                (SELECT min(n.id) FROM messages n WHERE n.sid=m.sid AND n.kind='user' AND n.id>m.id),
                9223372036854775807) ORDER BY a.id DESC LIMIT 1),
           EXISTS(SELECT 1 FROM queue q WHERE q.id=m.job AND q.sid=m.sid AND q.status='running')
         FROM messages m WHERE m.sid=? AND m.id=? AND m.kind='user'",
        params![sid, id],
        |r| {
            let prompt: String = r.get(0)?;
            let reply: Option<String> = r.get(1)?;
            Ok(json!({"prompt":redact(&prompt),"reply":reply.as_deref().map(redact),"running":r.get::<_,bool>(2)?}))
        },
    ).optional()?.context("该轮消息已不存在")
}

pub fn bookmarks(db: &Connection, sid: &str) -> Result<Value> {
    let mut stmt = db.prepare_cached(
        "SELECT m.id,substr(m.body,1,100) FROM turn_bookmarks b JOIN messages m ON m.id=b.message
         WHERE b.sid=? ORDER BY b.message DESC LIMIT 100",
    )?;
    let rows = stmt
        .query_map([sid], |r| {
            let label: String = r.get(1)?;
            Ok(json!({"id":r.get::<_,i64>(0)?,"label":redact(&label)}))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!(rows))
}

pub fn set_bookmark(db: &Connection, sid: &str, id: i64, saved: bool) -> Result<Value> {
    if !saved {
        db.execute(
            "DELETE FROM turn_bookmarks WHERE sid=? AND message=?",
            params![sid, id],
        )?;
        return Ok(json!(false));
    }
    db.execute(
        "INSERT OR IGNORE INTO turn_bookmarks(message,sid) SELECT id,sid FROM messages
         WHERE sid=?1 AND id=?2 AND kind='user' AND (SELECT count(*) FROM turn_bookmarks WHERE sid=?1)<100",
        params![sid,id],
    )?;
    ensure!(
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM turn_bookmarks WHERE sid=? AND message=?)",
            params![sid, id],
            |r| r.get::<_, bool>(0)
        )?,
        "该轮已不存在，或本会话书签已达 100 个"
    );
    Ok(json!(true))
}

// Keep the two share formats in lockstep. The preview is a single snapshot;
// a local Markdown export can stream arbitrarily long histories to disk.
pub fn share(
    db: &Connection,
    sid: &str,
    through: i64,
    mut file: Option<&mut dyn std::io::Write>,
) -> Result<Value> {
    let mut stmt = db.prepare(
        "SELECT id,kind,body FROM messages WHERE sid=? AND id<=?
         AND (kind IN ('user','assistant') OR (kind='progress' AND label='进度')) ORDER BY id",
    )?;
    let mut rows = stmt.query(params![sid, through])?;
    let mut text = Some(String::new());
    let mut count = 0usize;
    let mut last = 0i64;
    while let Some(row) = rows.next()? {
        let body = row.get_ref(2)?.as_str()?;
        if body.trim().is_empty() {
            continue;
        }
        let heading = match row.get_ref(1)?.as_str()? {
            "user" => "## 我",
            "progress" => "## 助手 · 进度",
            _ => "## 助手",
        };
        last = row.get(0)?;
        let separator = if count == 0 { "" } else { "\n\n" };
        count += 1;
        if let Some(out) = file.as_mut() {
            write!(out, "{separator}{heading}\n\n{}", redact(body))?;
        } else if let Some(buffer) = text.as_mut() {
            let clean = redact(body);
            if buffer.len() + separator.len() + heading.len() + 2 + clean.len() > 16 * 1024 * 1024 {
                // Never send a truncated snapshot to the public link service.
                text = None;
            } else {
                buffer.push_str(separator);
                buffer.push_str(heading);
                buffer.push_str("\n\n");
                buffer.push_str(&clean);
            }
        }
    }
    Ok(json!({"text":text,"count":count,"last":last}))
}

impl Snapshot {
    pub fn render(self) -> Value {
        let title = redact(&self.title);
        let project = redact(&self.project);
        let mut text = format!("DH 历史引用 · {project} · {title}\n会话 ID：{}", self.sid);
        if let Some(job) = &self.job {
            text.push_str(&format!("\n任务 ID：{job}"));
        }
        if self.before.is_some() {
            text.push_str("\n[另有更早的记录]");
        }
        for row in self.records.iter().rev() {
            text.push_str("\n\n");
            text.push_str(row);
        }
        let filtered = redact(&text);
        let quoted = filtered
            .lines()
            .map(|line| format!("> {line}"))
            .collect::<Vec<_>>()
            .join("\n");
        json!({"sid":self.sid,"job":self.job,"title":title,"project":project,"text":quoted,"count":self.records.len(),"before":self.before,"clipped":self.clipped})
    }
}
