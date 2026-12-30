use anyhow::{bail, ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, path::Path};

fn enabled() -> bool {
    true
}
pub fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
pub fn field<'a>(p: &'a Value, name: &str) -> Result<&'a str> {
    p[name].as_str().with_context(|| format!("缺少参数 {name}"))
}
pub fn short(s: &str, n: usize) -> String {
    match s.char_indices().nth(n) {
        Some((i, _)) => format!("{}…", &s[..i]),
        None => s.to_owned(),
    }
}
#[derive(Clone, Serialize, Deserialize, Default, Debug)]
#[serde(default)]
pub struct Model {
    pub id: String,
    pub provider: String,
    pub exact_url: bool,
    pub name: String,
    pub url: String,
    pub protocol: String,
    pub model: String,
    pub effort: String,
    pub limit: usize,
    pub output: usize,
    pub parallel: usize,
    pub legacy: bool,
    pub tools: bool,
    #[serde(default = "enabled")]
    pub stream: bool,
    pub has_key: bool,
    pub disabled: bool,
    pub provider_disabled: bool,
    pub connector: String,
    pub template: String,
    pub model_template: String,
    #[serde(skip)]
    pub transport: Option<crate::templates::Transport>,
}
impl Model {
    // Profiles created before multi-model providers stored their credential under the model ID.
    pub fn provider_id(&self) -> &str {
        if self.provider.is_empty() {
            &self.id
        } else {
            &self.provider
        }
    }
    pub fn validate_effort(&self, level: &str) -> Result<()> {
        ensure!(
            matches!(level, "" | "low" | "medium" | "high" | "xhigh" | "max")
                || match self.protocol.as_str() {
                    "anthropic" => false,
                    "gemini" => level == "minimal",
                    _ => matches!(level, "none" | "minimal"),
                },
            "当前协议不支持该思考强度"
        );
        Ok(())
    }
    pub fn label(&self) -> String {
        if self.name == self.model {
            self.model.clone()
        } else {
            format!("{} · {}", self.model, self.name)
        }
    }
}
#[derive(Default, Clone, Serialize, Deserialize, Debug)]
#[serde(default)]
pub struct Extension {
    pub id: String,
    pub project: String,
    pub kind: String,
    pub name: String,
    pub body: String,
    pub enabled: bool,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(default)]
pub struct Preferences {
    pub delivery: String,
    pub permission: String,
    pub language: String,
    pub restore_chat: bool,
    pub locale: String,
    pub notifications: String,
    pub archive_days: usize,
    pub opener: String,
    pub standalone_folder: String,
    pub computer: bool,
    pub browser: bool,
    pub files_only: bool,
    pub sandbox: bool,
    pub smart_teams: bool,
    pub plan_teams: bool,
    pub auto_worktrees: bool,
    pub language_servers: bool,
    pub auto_compact: bool,
    pub threshold: usize,
    pub ui_size: usize,
    pub code_size: usize,
    pub code_theme: String,
    pub code_font: String,
    pub wrap_code: bool,
    pub line_numbers: bool,
    pub retries: usize,
    pub templates: crate::templates::Templates,
    pub appearance: Appearance,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(default)]
pub struct Appearance {
    pub contrast: String,
    pub motion: String,
    pub accent: String,
    pub ui_font: String,
    pub content_font: String,
    pub content_size: usize,
    pub full_width: bool,
    pub translucent: bool,
    pub spellcheck: bool,
    pub pointer: bool,
    pub light: [String; 2],
    pub dark: [String; 2],
}
impl Default for Appearance {
    fn default() -> Self {
        Self {
            contrast: "system".into(),
            motion: "system".into(),
            accent: "dh".into(),
            ui_font: "system".into(),
            content_font: "inherit".into(),
            content_size: 15,
            full_width: false,
            translucent: false,
            spellcheck: false,
            pointer: true,
            light: ["#ffffff".into(), "#0a0a0a".into()],
            dark: ["#000000".into(), "#ffffff".into()],
        }
    }
}
impl Appearance {
    fn validate(&self) -> Result<()> {
        ensure!((12..=24).contains(&self.content_size), "内容字号无效");
        for mode in [&self.contrast, &self.motion] {
            ensure!(
                matches!(mode.as_str(), "system" | "on" | "off"),
                "显示模式无效"
            );
        }
        ensure!(
            matches!(
                self.accent.as_str(),
                "dh" | "blue" | "green" | "purple" | "mono"
            ),
            "强调色无效"
        );
        for font in [&self.ui_font, &self.content_font] {
            ensure!(
                matches!(
                    font.as_str(),
                    "inherit"
                        | "system"
                        | "Microsoft YaHei UI"
                        | "Segoe UI"
                        | "serif"
                        | "monospace"
                ),
                "显示字体无效"
            );
        }
        for color in self.light.iter().chain(&self.dark) {
            ensure!(
                color.len() == 7
                    && color.starts_with('#')
                    && color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit),
                "颜色无效"
            );
        }
        Ok(())
    }
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            delivery: "queue".into(),
            permission: "ask".into(),
            language: "auto".into(),
            restore_chat: false,
            locale: "auto".into(),
            notifications: "background".into(),
            archive_days: 0,
            opener: "explorer".into(),
            standalone_folder: String::new(),
            computer: false,
            browser: false,
            files_only: false,
            sandbox: false,
            smart_teams: true,
            plan_teams: true,
            auto_worktrees: false,
            language_servers: false,
            auto_compact: true,
            threshold: 80,
            ui_size: 14,
            code_size: 13,
            code_theme: "auto".into(),
            code_font: "Consolas".into(),
            wrap_code: false,
            line_numbers: false,
            retries: 10,
            templates: Default::default(),
            appearance: Appearance::default(),
        }
    }
}
impl Preferences {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            matches!(self.delivery.as_str(), "queue" | "now"),
            "发送方式无效"
        );
        ensure!(self.retries <= 100, "重试次数应为 0 至 100");
        self.templates.validate()?;
        ensure!(
            matches!(self.locale.as_str(), "zh" | "en" | "auto")
                && matches!(self.notifications.as_str(), "always" | "background" | "off")
                && matches!(self.archive_days, 0 | 7 | 30 | 90)
                && matches!(self.opener.as_str(), "explorer" | "editor"),
            "桌面偏好设置无效"
        );
        self.appearance.validate()?;
        validate_permission(&self.permission)?;
        ensure!(
            matches!(self.language.as_str(), "auto" | "zh" | "en" | "ja"),
            "回复语言无效"
        );
        ensure!(
            (60..=90).contains(&self.threshold),
            "压缩阈值应为 60% 至 90%"
        );
        ensure!(
            (13..=18).contains(&self.ui_size) && (11..=20).contains(&self.code_size),
            "字号无效"
        );
        ensure!(
            matches!(self.code_theme.as_str(), "auto" | "dark" | "light"),
            "代码主题无效"
        );
        ensure!(
            matches!(
                self.code_font.as_str(),
                "Consolas" | "Cascadia Code" | "Courier New" | "monospace"
            ),
            "代码字体无效"
        );
        Ok(())
    }
}
pub(crate) fn validate_permission(permission: &str) -> Result<()> {
    ensure!(matches!(permission, "ask" | "read" | "full"), "权限无效");
    Ok(())
}
#[derive(Default, Clone, Serialize, Deserialize, Debug)]
#[serde(default)]
pub struct Settings {
    pub prefs: Preferences,
    pub models: Vec<Model>,
    pub default: String,
    pub routes: HashMap<String, String>,
    #[serde(default = "enabled")]
    pub delegates: bool,
    pub extensions: Vec<Extension>,
    pub theme: String,
    pub shortcut: String,
    pub child_limit: usize,
}
impl Settings {
    pub fn model(&self, id: &str) -> Result<&Model> {
        self.models
            .iter()
            .find(|m| m.id == id && !m.disabled && !m.provider_disabled)
            .context("请先在设置中配置并启用可用模型")
    }
    pub fn child(&self, parent: &str, role: &str) -> Result<&Model> {
        ensure!(self.delegates, "设置中已停用子智能体");
        ensure!(
            matches!(
                role,
                "explore"
                    | "coder"
                    | "reviewer"
                    | "general"
                    | "summary"
                    | "research"
                    | "analyst"
                    | "writer"
                    | "planner"
                    | "specialist"
            ),
            "未知子智能体角色"
        );
        let route = self
            .routes
            .get(role)
            .filter(|x| !x.is_empty())
            .map(String::as_str)
            .unwrap_or(parent);
        self.model(route).context("子模型不可用，请检查调度设置")
    }
}
#[derive(Default, Clone, Serialize, Deserialize, Debug)]
#[serde(default)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub host: String,
    pub path: String,
}
#[derive(Debug, Clone)]
pub struct Job {
    pub from_phone: bool,
    pub auto_worktrees: bool,
    pub language_servers: bool,
    pub scope: String,
    pub step: Option<usize>,
    pub cancelled: bool,
    pub auto_delegate: bool,
    pub instructions: String,
    pub memory: crate::memory::Snapshot,
    pub id: String,
    pub sid: String,
    pub body: String,
    pub model: String,
    pub permission: String,
    pub role: String,
    pub project: Project,
    pub files_only: bool,
    pub sandbox: bool,
    pub resume: Option<(usize, String)>,
    pub effort: Option<String>,
}

pub fn open(path: &Path) -> Result<Connection> {
    let c = Connection::open(path)?;
    c.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-4096;
    CREATE TABLE IF NOT EXISTS config(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, name TEXT, host TEXT, path TEXT, UNIQUE(host,path));
    CREATE TABLE IF NOT EXISTS worktrees(project TEXT PRIMARY KEY REFERENCES projects(id),source TEXT NOT NULL REFERENCES projects(id),branch TEXT NOT NULL,base TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, title TEXT, project TEXT REFERENCES projects(id), model TEXT, updated INTEGER, archived INTEGER DEFAULT 0, paused INTEGER DEFAULT 0, summary TEXT DEFAULT '', cutoff INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS recent ON sessions(archived,updated DESC);
    CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, sid TEXT REFERENCES sessions ON DELETE CASCADE, kind TEXT, body TEXT, label TEXT, job TEXT, created INTEGER DEFAULT(unixepoch()));
    CREATE INDEX IF NOT EXISTS thread ON messages(sid,id);
    CREATE INDEX IF NOT EXISTS turn_nav ON messages(sid,id) WHERE kind='user';
    CREATE INDEX IF NOT EXISTS artifact_messages ON messages(sid) WHERE kind='tool' AND label='save_artifact';
    CREATE TABLE IF NOT EXISTS turn_bookmarks(message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE, sid TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS turn_bookmarks_session ON turn_bookmarks(sid,message);
    CREATE INDEX IF NOT EXISTS by_job ON messages(job,sid,id);
    CREATE TABLE IF NOT EXISTS model_usage(day TEXT NOT NULL,sid TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,
    tokens INTEGER NOT NULL,reported INTEGER NOT NULL,requests INTEGER NOT NULL,started REAL NOT NULL,ended REAL NOT NULL,
    PRIMARY KEY(day,sid,provider,model)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS queue(id TEXT PRIMARY KEY, sid TEXT REFERENCES sessions ON DELETE CASCADE, body TEXT, model TEXT, permission TEXT, role TEXT, status TEXT, pos INTEGER);
    CREATE INDEX IF NOT EXISTS pending ON queue(sid,pos);
    CREATE TABLE IF NOT EXISTS todos(sid TEXT REFERENCES sessions ON DELETE CASCADE,job TEXT NOT NULL,idx INTEGER NOT NULL,title TEXT NOT NULL,role TEXT NOT NULL,deps TEXT NOT NULL,state TEXT NOT NULL,PRIMARY KEY(sid,idx)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS child_runs(
        sid TEXT NOT NULL REFERENCES sessions ON DELETE CASCADE, origin TEXT NOT NULL, idx INTEGER NOT NULL, attempt TEXT NOT NULL,
        title TEXT NOT NULL, role TEXT NOT NULL, prompt TEXT NOT NULL, deps TEXT NOT NULL, parent TEXT NOT NULL, model TEXT NOT NULL,
        project TEXT NOT NULL, permission TEXT NOT NULL, files_only INTEGER NOT NULL, sandbox INTEGER NOT NULL, state TEXT NOT NULL,
        output TEXT, reason TEXT, receipts TEXT NOT NULL DEFAULT '', PRIMARY KEY(sid,origin,idx), UNIQUE(sid,attempt,idx));
    CREATE INDEX IF NOT EXISTS child_recovery ON child_runs(sid) WHERE state IN ('cancelled','interrupted','failed','skipped');
    CREATE TABLE IF NOT EXISTS team_messages(id INTEGER PRIMARY KEY, sid TEXT NOT NULL REFERENCES sessions ON DELETE CASCADE, origin TEXT NOT NULL, sender INTEGER NOT NULL, recipient INTEGER NOT NULL, body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS inbox ON team_messages(sid,origin,recipient,id);
    CREATE TABLE IF NOT EXISTS goals(sid TEXT NOT NULL REFERENCES sessions ON DELETE CASCADE, job TEXT NOT NULL, body TEXT NOT NULL, state TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(sid,job)) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS child_state AFTER UPDATE OF state ON todos BEGIN
        UPDATE child_runs SET state=NEW.state WHERE sid=NEW.sid AND attempt=NEW.job AND idx=NEW.idx;
    END;
    BEGIN IMMEDIATE;
    UPDATE todos SET state=CASE state WHEN 'running' THEN 'interrupted' ELSE 'skipped' END WHERE state IN ('pending','running');
    INSERT INTO messages(sid,kind,body,label,job) SELECT sid,'error','上次运行意外中断，未自动重放。请检查已有修改后再试。',model,id FROM queue WHERE status='running';
    UPDATE sessions SET paused=1 WHERE id IN (SELECT sid FROM queue);
    DELETE FROM queue WHERE status='running';
    UPDATE queue SET status='queued'; COMMIT;")?;
    for (table, column, definition) in [
        ("messages", "activity", "TEXT"),
        ("model_usage", "cache_hits", "INTEGER NOT NULL DEFAULT 0"),
        ("model_usage", "cache_input", "INTEGER NOT NULL DEFAULT 0"),
        ("model_usage", "cache_reports", "INTEGER NOT NULL DEFAULT 0"),
        ("child_runs", "target", "TEXT NOT NULL DEFAULT ''"),
        ("child_runs", "tree", "TEXT"),
        ("child_runs", "scope", "TEXT NOT NULL DEFAULT ''"),
        ("child_runs", "isolated", "INTEGER NOT NULL DEFAULT 0"),
        ("child_runs", "accepting_mail", "INTEGER NOT NULL DEFAULT 1"),
        ("queue", "auto_worktrees", "INTEGER NOT NULL DEFAULT 0"),
        ("queue", "language_servers", "INTEGER NOT NULL DEFAULT 0"),
        ("queue", "sandbox", "INTEGER NOT NULL DEFAULT 0"),
        ("queue", "files_only", "INTEGER NOT NULL DEFAULT 0"),
        ("queue", "from_phone", "INTEGER NOT NULL DEFAULT 0"),
        ("queue", "effort", "TEXT"),
        ("queue", "auto_delegate", "INTEGER NOT NULL DEFAULT 0"),
        ("sessions", "auto_delegate", "INTEGER NOT NULL DEFAULT 1"),
        ("sessions", "effort", "TEXT"),
        ("sessions", "file_root", "TEXT"),
        ("sessions", "imported", "INTEGER NOT NULL DEFAULT 0"),
        ("sessions", "pinned", "INTEGER NOT NULL DEFAULT 0"),
        ("sessions", "unread", "INTEGER NOT NULL DEFAULT 0"),
    ] {
        if !c.column_exists(None, table, column)? {
            c.execute(
                &format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"),
                [],
            )?;
        }
    }
    // Migrate only the previous default pairs, never a custom size or palette.
    if c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? < 6 {
        c.execute_batch("BEGIN IMMEDIATE;
            UPDATE config SET data=json_set(data,'$.prefs.ui_size',14,'$.prefs.appearance.content_size',15)
            WHERE id=1 AND json_valid(data) AND (
                (SELECT user_version FROM pragma_user_version),
                json_extract(data,'$.prefs.ui_size'),
                json_extract(data,'$.prefs.appearance.content_size')
            ) IN ((0,15,16),(4,13,13),(5,14,14))
                AND coalesce(json_extract(data,'$.prefs.appearance.ui_font'),'system')='system'
                AND coalesce(json_extract(data,'$.prefs.appearance.content_font'),'inherit')='inherit';
            PRAGMA user_version=6;
            COMMIT;")?;
    }
    let days = settings(&c)?.prefs.archive_days;
    if matches!(days, 7 | 30 | 90) {
        c.execute("UPDATE sessions SET archived=1 WHERE NOT archived AND NOT pinned AND NOT unread AND NOT paused AND updated < (unixepoch()-?*86400)*1000 AND NOT EXISTS (SELECT 1 FROM queue WHERE sid=sessions.id)",[days])?;
    }
    Ok(c)
}
pub fn settings(c: &Connection) -> Result<Settings> {
    let s: Option<String> = c
        .query_row("SELECT data FROM config WHERE id=1", [], |r| r.get(0))
        .optional()?;
    Ok(match s {
        Some(x) => serde_json::from_str(&x)?,
        None => Settings {
            theme: "system".into(),
            delegates: true,
            child_limit: 3,
            ..Default::default()
        },
    })
}
pub fn project(c: &Connection, pid: &str) -> Result<Project> {
    if pid.is_empty() {
        return Ok(Project::default());
    }
    Ok(c.query_row(
        "SELECT id,name,host,path FROM projects WHERE id=?",
        [pid],
        |r| {
            Ok(Project {
                id: r.get(0)?,
                name: r.get(1)?,
                host: r.get(2)?,
                path: r.get(3)?,
            })
        },
    )?)
}
pub fn index(c: &Connection) -> Result<Value> {
    let projects=c.prepare_cached("SELECT p.id,p.name,p.host,p.path,w.branch,w.source,w.base FROM projects p LEFT JOIN worktrees w ON w.project=p.id ORDER BY p.rowid DESC")?.query_map([],|r| Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"host":r.get::<_,String>(2)?,"path":r.get::<_,String>(3)?,"branch":r.get::<_,Option<String>>(4)?,"source":r.get::<_,Option<String>>(5)?,"base":r.get::<_,Option<String>>(6)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let sessions=c.prepare_cached("SELECT s.id,title,coalesce(project,''),s.model,archived,paused,EXISTS(SELECT 1 FROM queue WHERE sid=s.id AND status='running'),(SELECT count(*) FROM queue WHERE sid=s.id AND status!='running'),cutoff,effort,pinned,unread,imported,auto_delegate,updated FROM sessions s ORDER BY pinned DESC,updated DESC,rowid DESC")?.query_map([],|r|Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"project":r.get::<_,String>(2)?,"model":r.get::<_,String>(3)?,"archived":r.get::<_,bool>(4)?,"paused":r.get::<_,bool>(5)?,"running":r.get::<_,bool>(6)?,"pending":r.get::<_,i64>(7)?,"cutoff":r.get::<_,i64>(8)?,"effort":r.get::<_,Option<String>>(9)?,"pinned":r.get::<_,bool>(10)?,"unread":r.get::<_,bool>(11)?,"imported":r.get::<_,bool>(12)?,"auto_delegate":r.get::<_,bool>(13)?,"updated":r.get::<_,Option<i64>>(14)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut index = json!({});
    index["projects"] = Value::Array(projects);
    index["sessions"] = Value::Array(sessions);
    Ok(index)
}
// Keep the trajectory lightweight: only persisted visible messages, never wire payloads or private reasoning.
pub fn trajectory(c: &Connection, sid: &str, before: i64) -> Result<Value> {
    let mut stmt = c.prepare("SELECT id,kind,label,substr(body,1,600),created,job,length(body) FROM messages WHERE sid=? AND id<? ORDER BY id DESC LIMIT 51")?;
    let mut items = stmt.query_map(params![sid,before], |r| Ok(json!({
        "id":r.get::<_,i64>(0)?,"kind":r.get::<_,String>(1)?,"label":r.get::<_,String>(2)?,
        "body":r.get::<_,String>(3)?,"time":r.get::<_,i64>(4)?,"job":r.get::<_,String>(5)?,"length":r.get::<_,i64>(6)?
    })))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let more = items.len() > 50;
    items.truncate(50);
    Ok(json!({"items":items,"more":more}))
}

// Copy the visible prefix, not a running queue. Rebase summary boundaries to the new row IDs.
pub enum Boundary {
    All,
    BeforeUser(i64),
    ThroughReply(i64),
}
pub fn fork(
    c: &rusqlite::Transaction<'_>,
    source: &str,
    target: &str,
    boundary: Boundary,
) -> Result<()> {
    let end = match boundary {
        Boundary::All => i64::MAX,
        Boundary::BeforeUser(id) | Boundary::ThroughReply(id) => {
            let reply = matches!(boundary, Boundary::ThroughReply(_));
            let kind = if reply { "assistant" } else { "user" };
            ensure!(
                id > 0
                    && c.query_row(
                        "SELECT EXISTS(SELECT 1 FROM messages WHERE sid=? AND id=? AND kind=?)",
                        params![source, id, kind],
                        |r| r.get::<_, bool>(0)
                    )?,
                "分支消息不存在或类型不符"
            );
            if reply {
                id
            } else {
                id - 1
            }
        }
    };
    ensure!(c.execute("INSERT INTO sessions(id,title,project,model,updated,effort,auto_delegate)
        SELECT ?1,'分支 · ' || substr(title,1,48),project,model,unixepoch('subsec')*1000,effort,auto_delegate FROM sessions
        WHERE id=?2 AND NOT archived AND NOT EXISTS(SELECT 1 FROM queue WHERE sid=?2)",params![target,source])? == 1, "请先结束原会话的任务并处理队列");
    let (cutoff, summary): (i64, String) = c.query_row(
        "SELECT cutoff,summary FROM sessions WHERE id=?",
        [source],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let mut copy = c.prepare("INSERT INTO messages(sid,kind,body,label,job,created,activity) SELECT ?,kind,body,label,job,created,activity FROM messages WHERE sid=? AND id>? AND id<=? ORDER BY id")?;
    let mut start = 0;
    if cutoff > 0 && cutoff <= end && !summary.is_empty() {
        if copy.execute(params![target, source, 0, cutoff])? > 0 {
            c.execute(
                "UPDATE sessions SET summary=?,cutoff=? WHERE id=?",
                params![summary, c.last_insert_rowid(), target],
            )?;
        }
        start = cutoff;
    }
    copy.execute(params![target, source, start, end])?;
    Ok(())
}
pub fn page(c: &Connection, sid: &str, before: i64) -> Result<Value> {
    window(c, sid, before, false)
}

pub fn goal(c: &Connection, sid: &str) -> Result<Value> {
    Ok(c.query_row(
        "SELECT body,state,updated FROM goals WHERE sid=? ORDER BY updated DESC LIMIT 1",
        [sid],
        |r| Ok(json!({"text":r.get::<_,String>(0)?,"state":r.get::<_,String>(1)?,"updated":r.get::<_,i64>(2)?})),
    ).optional()?.unwrap_or(Value::Null))
}

// Visible messages are append-only. Queue/permission changes need not copy a
// potentially large history window back through IPC when its tail hasn't moved.
pub fn refresh_page(c: &Connection, sid: &str, last: Option<i64>) -> Result<Value> {
    if let Some(last) = last {
        let tail: i64 = c.query_row(
            "SELECT coalesce(max(id),0) FROM messages WHERE sid=?",
            [sid],
            |row| row.get(0),
        )?;
        if last == tail {
            return page_status(c, sid, json!({"unchanged":true}));
        }
    }
    page(c, sid, i64::MAX)
}
pub fn append_page(c: &Connection, sid: &str, last: i64) -> Result<Value> {
    let valid: bool = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM messages WHERE sid=? AND id=?)",
        params![sid, last],
        |r| r.get(0),
    )?;
    if valid && last < i64::MAX {
        let mut delta = window(c, sid, last + 1, true)?;
        if delta["more"] == false {
            if delta["items"].as_array().is_some_and(Vec::is_empty) {
                return page_status(c, sid, json!({"unchanged":true}));
            }
            delta["append"] = json!(last);
            return page_status(c, sid, delta);
        }
    }
    page(c, sid, i64::MAX)
}
const SPLIT_BYTES: usize = 96 * 1024;
const CHUNK_BYTES: usize = 16 * 1024;

// The caller holds an active, session-scoped SELECT. Read the same row in that
// SQLite snapshot, without decoding the whole reply on every page turn.
fn chunk(c: &Connection, id: i64, length: usize, part: usize) -> Result<String> {
    ensure!(part < length.div_ceil(CHUNK_BYTES), "分段不存在");
    let start = part * CHUNK_BYTES;
    let body = c.blob_open(rusqlite::MAIN_DB, c"messages", c"body", id, true)?;
    ensure!(body.len() == length, "消息已变化，请刷新");
    // Round both boundaries down, so even a final partial character produces
    // a nonempty last page. UTF-8 needs at most three bytes of lookbehind.
    let base = start.saturating_sub(3);
    let end = (start + CHUNK_BYTES).min(length);
    let mut bytes = vec![0; (end + 1).min(length) - base];
    body.read_at_exact(&mut bytes, base)?;
    let boundary = |offset: usize| {
        let mut i = offset - base;
        while i > 0 && i < bytes.len() && bytes[i] & 0xc0 == 0x80 {
            i -= 1;
        }
        i
    };
    let (from, to) = (boundary(start), boundary(end));
    bytes.truncate(to);
    bytes.drain(..from);
    Ok(String::from_utf8(bytes)?)
}

pub fn message_part(c: &Connection, sid: &str, id: i64, part: Option<usize>) -> Result<Value> {
    if part.is_none() {
        let raw: Option<String> = c.query_row(
            "SELECT body FROM messages WHERE sid=? AND id=? AND kind='user' AND activity IS NOT NULL AND json_valid(activity) AND json_extract(activity,'$.workflow_preview') IS NOT NULL AND octet_length(body)<=?",
            params![sid,id,crate::flows::MAX_MESSAGE],|row|row.get(0)
        ).optional()?;
        if let Some(raw) = raw {
            return Ok(Value::String(raw));
        }
    }
    let mut stmt = c.prepare(
        "SELECT octet_length(body) FROM messages WHERE sid=? AND id=? AND kind IN ('assistant','progress')",
    )?;
    let mut rows = stmt.query(params![sid, id])?;
    let length: usize = rows.next()?.context("消息不存在")?.get(0)?;
    if let Some(part) = part {
        return Ok(Value::String(chunk(c, id, length, part)?));
    }
    ensure!(length <= 8 * 1024 * 1024, "消息过大，请分段复制");
    let text = c.query_row(
        "SELECT body FROM messages WHERE sid=? AND id=?",
        params![sid, id],
        |r| r.get(0),
    )?;
    Ok(Value::String(text))
}

// Do not duplicate a raw JSON payload and its display rows over IPC. Only
// project on explicit expansion. Copy always reads the untouched tool output.
pub fn tool_output(c: &Connection, sid: &str, id: i64, view: Option<&str>) -> Result<Value> {
    let (body, label): (String, String) = c
        .query_row(
            "SELECT CASE WHEN ?3 THEN substr(body,1,2600) ELSE body END,label
         FROM messages WHERE sid=?1 AND id=?2 AND kind='tool'",
            params![sid, id, view == Some("preview")],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .context("这条工具记录不存在")?;
    if view == Some("full") && label == "web_search" && body.len() <= 128 * 1024 {
        if let Ok(mut result) = serde_json::from_str::<Value>(&body) {
            if let Some(rows) = result.get_mut("results").and_then(Value::as_array_mut) {
                rows.retain_mut(|row| {
                    let Some(fields) = row.as_object_mut() else {
                        return false;
                    };
                    fields.retain(|key, v| {
                        matches!(key.as_str(), "title" | "url" | "snippet") && v.is_string()
                    });
                    fields.len() == 3
                });
                if !rows.is_empty() {
                    return Ok(Value::Array(std::mem::take(rows)));
                }
            }
        }
    }
    Ok(Value::String(body))
}

pub fn window(c: &Connection, sid: &str, before: i64, forward: bool) -> Result<Value> {
    // octet_length uses SQLite's stored byte length. Only decode the first page of
    // oversized replies; leave the rest in SQLite until navigation or explicit copy.
    // Keep both page directions as static SQL so SQLite can reuse the statement
    // shape instead of reparsing a formatted query on every history scroll.
    let mut rows = if forward {
        c.prepare_cached("SELECT id,kind,CASE WHEN kind='tool' THEN substr(body,1,2600) WHEN kind='user' AND activity IS NOT NULL AND json_valid(activity) THEN coalesce(json_extract(activity,'$.workflow_preview'),body) WHEN kind IN ('assistant','progress') AND octet_length(body)>? THEN '' ELSE body END,label,created,job,activity,octet_length(body) FROM messages WHERE sid=? AND id>=? ORDER BY id LIMIT 32")?
    } else {
        c.prepare_cached("SELECT id,kind,CASE WHEN kind='tool' THEN substr(body,1,2600) WHEN kind='user' AND activity IS NOT NULL AND json_valid(activity) THEN coalesce(json_extract(activity,'$.workflow_preview'),body) WHEN kind IN ('assistant','progress') AND octet_length(body)>? THEN '' ELSE body END,label,created,job,activity,octet_length(body) FROM messages WHERE sid=? AND id<? ORDER BY id DESC LIMIT 32")?
    };
    let mut items = Vec::new();
    let mut bytes = 0;
    let mut cursor = rows.query(params![SPLIT_BYTES as i64, sid, before])?;
    while let Some(row) = cursor.next()? {
        let id = row.get::<_, i64>(0)?;
        let kind = row.get_ref(1)?.as_str()?;
        let text = row.get_ref(2)?.as_str()?;
        let label = row.get_ref(3)?.as_str()?;
        let created = row.get::<_, i64>(4)?;
        let job = row.get_ref(5)?.as_str_or_null()?;
        let raw = row.get_ref(6)?.as_str_or_null()?;
        let length: usize = row.get(7)?;
        let split = matches!(kind, "assistant" | "progress") && length > SPLIT_BYTES;
        let parts = if split {
            length.div_ceil(CHUNK_BYTES)
        } else {
            1
        };
        let first;
        let body = if split {
            first = chunk(c, id, length, 0)?;
            first.as_str()
        } else {
            text
        };
        bytes += body.len() + raw.map_or(0, str::len);
        let activity = raw
            .and_then(|s| serde_json::from_str::<Value>(s).ok())
            .unwrap_or_default();
        // Shell and Git previews also supply file links to the final reply.
        // Keep failures and short text inline. Count the original preview bytes
        // above so page boundaries stay stable in both directions.
        let defer = kind == "tool"
            && activity["ok"] == true
            && activity["name"] == label
            && (label == "web_search"
                || (body.len() >= 1024
                    && matches!(
                        label,
                        "read_file"
                            | "read_lines"
                            | "list_files"
                            | "code_search"
                            | "code_intel"
                            | "team_read"
                            | "read_workflow"
                            | "write_file"
                            | "edit_file"
                            | "web_fetch"
                    )));
        let mut item = json!({"id":id,"kind":kind,"body":if defer { "" } else { body },"parts":parts,"label":label,"time":created,"job":job});
        item["activity"] = activity;
        if defer {
            item["deferred"] = Value::Bool(true);
            if body.len() < length {
                item["activity"]["more"] = Value::Bool(true);
            }
        }
        items.push(item);
        if bytes >= 64 * 1024 {
            break;
        }
    }
    if forward {
        let more = if let Some(last) = items.last() {
            c.query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE sid=? AND id>?)",
                params![sid, last["id"].as_i64()],
                |r| r.get::<_, bool>(0),
            )?
        } else {
            false
        };
        let earlier = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM messages WHERE sid=? AND id<?)",
            params![sid, before],
            |r| r.get::<_, bool>(0),
        )?;
        return Ok(json!({"items":items,"more":more,"earlier":earlier}));
    }
    items.reverse();
    let more = if let Some(first) = items.first() {
        c.query_row(
            "SELECT EXISTS(SELECT 1 FROM messages WHERE sid=? AND id<?)",
            params![sid, first["id"].as_i64()],
            |r| r.get::<_, bool>(0),
        )?
    } else {
        false
    };
    page_status(c, sid, json!({"items":items,"more":more}))
}
fn page_status(c: &Connection, sid: &str, mut page: Value) -> Result<Value> {
    let queue=c.prepare_cached("SELECT id,substr(body,1,180),model,role,status,permission FROM queue WHERE sid=? AND status!='running' ORDER BY pos")?.query_map([sid],|r|Ok(json!({"id":r.get::<_,String>(0)?,"body":r.get::<_,String>(1)?,"model":r.get::<_,String>(2)?,"role":r.get::<_,String>(3)?,"status":r.get::<_,String>(4)?,"permission":r.get::<_,String>(5)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
    page["queue"] = Value::Array(queue);
    page["todos"] = Value::Array(crate::tasks::list(c, sid)?);
    page["goal"] = goal(c, sid)?;
    Ok(page)
}
pub fn insert(
    c: &Connection,
    sid: &str,
    job: &str,
    kind: &str,
    label: &str,
    body: &str,
) -> Result<i64> {
    insert_record(c, sid, job, kind, label, body, None)
}
pub fn insert_record(
    c: &Connection,
    sid: &str,
    job: &str,
    kind: &str,
    label: &str,
    body: &str,
    activity: Option<Value>,
) -> Result<i64> {
    c.execute(
        "INSERT INTO messages(sid,job,kind,label,body,activity) VALUES(?,?,?,?,?,?)",
        params![sid, job, kind, label, body, activity.map(|a| a.to_string())],
    )?;
    Ok(c.last_insert_rowid())
}
// Admission, queue editing and claiming are serialized by the same database handle.
pub fn enqueue(c: &mut Connection, p: &Value) -> Result<(String, bool)> {
    let tx = c.transaction()?;
    let sid = field(p, "sid")?;
    let body = field(p, "body")?;
    let model = field(p, "model")?;
    let role = field(p, "role")?;
    let permission = field(p, "permission")?;
    crate::flows::check_message(body)?;
    validate_permission(permission)?;
    let cfg = settings(&tx)?;
    let delivery = p["delivery"].as_str().unwrap_or(&cfg.prefs.delivery);
    ensure!(matches!(delivery, "queue" | "now"), "发送方式无效");
    let from_phone = p["from_phone"] == true;
    if from_phone {
        ensure!(
            permission == "ask"
                && delivery == "queue"
                && role.is_empty()
                && p.get("source").is_none()
                && !body.trim().is_empty()
                && !body.trim_start().starts_with('/')
                && !body.contains('\0')
                && body.chars().count() <= 2000,
            "手机仅允许提交普通文本任务"
        );
    }
    let permission = if from_phone && cfg.prefs.permission == "read" {
        "read"
    } else {
        permission
    };
    let selected = cfg.model(model)?;
    let effort = p["effort"].as_str().unwrap_or(&selected.effort);
    selected.validate_effort(effort)?;
    if !role.is_empty() {
        cfg.child(model, role)?;
    }
    let project = field(p, "project")?;
    if let Some(source) = p["source"].as_str() {
        let before = p["before"].as_i64().context("缺少消息锚点")?;
        fork(&tx, source, sid, Boundary::BeforeUser(before))?;
    }
    let title = if let Some(raw) = body.strip_prefix("/workflow ") {
        ensure!(cfg.delegates, "请先启用子智能体与工作流");
        ensure!(role.is_empty(), "工作流不能作为单个角色执行");
        let steps = crate::tasks::parse(raw, &cfg, model)?;
        ensure!(
            !project.is_empty() || steps.iter().all(|s| s.scope.is_empty()),
            "限定模块时请先选择项目"
        );
        format!("工作流 · {}", short(steps[0].prompt.trim(), 34))
    } else {
        body.trim().lines().next().unwrap_or("新聊天").to_owned()
    };
    // A linked phone cannot recreate a deleted session or silently switch projects or models.
    if from_phone {
        ensure!(tx.query_row("SELECT EXISTS(SELECT 1 FROM sessions WHERE id=? AND archived=0 AND model=? AND coalesce(project,'')=?)",params![sid,model,project],|r|r.get::<_,bool>(0))?,"手机连接已失效");
        tx.execute("UPDATE sessions SET title=? WHERE id=? AND title='手机新会话' AND NOT EXISTS(SELECT 1 FROM messages WHERE sid=?) AND NOT EXISTS(SELECT 1 FROM queue WHERE sid=?)",params![short(&title,34),sid,sid,sid])?;
    }
    let requested = p["auto_delegate"].as_bool().unwrap_or(true);
    tx.execute("INSERT OR IGNORE INTO sessions(id,title,project,model,updated,file_root,auto_delegate) VALUES(?,?,nullif(?,''),?,unixepoch('subsec')*1000,?,?)",params![sid,short(&title,34),project,model,if project.is_empty(){&cfg.prefs.standalone_folder}else{""},requested])?;
    let auto_delegate = cfg.delegates
        && requested
        && tx.query_row(
            "SELECT auto_delegate FROM sessions WHERE id=?",
            [sid],
            |r| r.get::<_, bool>(0),
        )?;
    if role.is_empty() {
        if let crate::crew::Intent::Team { assignments, .. } =
            crate::crew::intent(body, cfg.prefs.smart_teams, !project.is_empty())?
        {
            if matches!(body.split_whitespace().next(), Some("/team" | "/swarm")) {
                ensure!(
                    auto_delegate,
                    "请先在设置中启用协作并用 /agent auto 打开本会话的调度"
                );
                if !assignments.is_empty() {
                    crate::tasks::validate(&assignments, &cfg, model)?;
                }
            }
        }
    }
    ensure!(tx.execute("UPDATE sessions SET model=?,effort=?,unread=0,updated=unixepoch('subsec')*1000 WHERE id=? AND archived=0 AND coalesce(project,'')=?",params![model,effort,sid,project])?==1,"会话已归档或项目已变更");
    let count: i64 = tx.query_row("SELECT count(*) FROM queue WHERE sid=?", [sid], |r| {
        r.get(0)
    })?;
    ensure!(count < 32, "本会话已排队 32 条，请稍后发送");
    // Only interrupt the turn the sender saw. Paused queues (including crash recovery) stay paused.
    let interrupt = delivery == "now"
        && tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM queue q JOIN sessions s ON s.id=q.sid
         WHERE q.sid=?1 AND q.status='running' AND NOT s.paused AND q.id=?2)",
            params![sid, p["running"].as_str()],
            |r| r.get::<_, bool>(0),
        )?;
    tx.execute("INSERT INTO queue (id,sid,body,model,permission,role,status,pos,files_only,effort,auto_delegate,sandbox,auto_worktrees,language_servers,from_phone) VALUES(?,?,?,?,?,?,'queued',
        (SELECT CASE WHEN ? THEN min(pos)-1 ELSE coalesce(max(pos),0)+1 END FROM queue WHERE sid=?),?,?,?,?,?,?,?)",
        params![field(p,"id")?,sid,body,model,permission,role,interrupt,sid,cfg.prefs.files_only,effort,auto_delegate,cfg.prefs.sandbox,cfg.prefs.auto_worktrees,cfg.prefs.language_servers,from_phone])?;
    tx.commit()?;
    Ok((sid.into(), interrupt))
}
pub fn edit_queue(c: &mut Connection, p: &Value) -> Result<Value> {
    let tx = c.transaction()?;
    let sid = field(p, "sid")?;
    let q = field(p, "id")?;
    let mut result = Value::Null;
    let changed = match field(p, "op")? {
        "pause" | "resume" => tx.execute(
            "UPDATE sessions SET paused=? WHERE id=?",
            params![p["op"] == "pause", sid],
        )?,
        "hold" => {
            let s: String = tx
                .query_row(
                    "SELECT body FROM queue WHERE id=? AND sid=? AND status='queued'",
                    params![q, sid],
                    |r| r.get(0),
                )
                .context("消息已开始执行")?;
            result = json!(s);
            tx.execute(
                "UPDATE queue SET status='held' WHERE id=? AND sid=?",
                params![q, sid],
            )?
        }
        "save" => {
            let body = field(p, "body")?;
            crate::flows::check_message(body)?;
            if body.starts_with("/plan ") || body.starts_with("/grill-me ") {
                let role: String = tx.query_row(
                    "SELECT role FROM queue WHERE id=? AND sid=? AND status='held'",
                    params![q, sid],
                    |r| r.get(0),
                )?;
                ensure!(
                    role.is_empty(),
                    "不能将指定角色的任务改为只读规划或需求访谈"
                );
            }
            if body.starts_with("/workflow ")
                || body.starts_with("/team ")
                || body.starts_with("/swarm ")
            {
                let (model,project,dispatch):(String,bool,bool) = tx.query_row(
                    "SELECT q.model,coalesce(s.project,'')!='',q.auto_delegate AND s.auto_delegate
                     FROM queue q JOIN sessions s ON q.sid=s.id
                     WHERE q.id=? AND q.sid=? AND q.role='' AND q.status='held'",
                    params![q,sid],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
                ).context("不能将角色任务改为工作流或团队任务")?;
                let cfg = settings(&tx)?;
                if let Some(raw) = body.strip_prefix("/workflow ") {
                    let steps = crate::tasks::parse(raw, &cfg, &model)?;
                    ensure!(
                        project || steps.iter().all(|s| s.scope.is_empty()),
                        "限定模块时请先选择项目"
                    );
                } else {
                    ensure!(cfg.delegates && dispatch, "该排队任务已关闭自动调度");
                    if let crate::crew::Intent::Team { assignments, .. } =
                        crate::crew::intent(body, false, project)?
                    {
                        if !assignments.is_empty() {
                            crate::tasks::validate(&assignments, &cfg, &model)?;
                        }
                    }
                }
            }
            tx.execute(
                "UPDATE queue SET status='queued',body=? WHERE id=? AND sid=? AND status='held'",
                params![body, q, sid],
            )?
        }
        "release" => tx.execute(
            "UPDATE queue SET status='queued' WHERE id=? AND sid=? AND status='held'",
            params![q, sid],
        )?,
        "side" => {
            // Move the held row in one transaction. Keep the original model, permission,
            // safety bounds and project root even if preferences have changed since.
            let target = id();
            let inserted = tx.execute(
                "INSERT INTO sessions(id,title,project,model,updated,file_root,auto_delegate,effort)
                 SELECT ?1,substr(trim(q.body),1,34),s.project,q.model,unixepoch('subsec')*1000,
                        s.file_root,s.auto_delegate AND q.auto_delegate,q.effort
                 FROM sessions s JOIN queue q ON q.sid=s.id
                 WHERE s.id=?2 AND q.id=?3 AND q.status='held' AND NOT s.archived",
                params![target, sid, q],
            )?;
            ensure!(inserted == 1, "排队消息已变化");
            result = json!(target);
            tx.execute(
                "UPDATE queue SET sid=?,status='queued',pos=0 WHERE sid=? AND id=? AND status='held'",
                params![target, sid, q],
            )?
        }
        "move" => {
            let mut order = tx
                .prepare("SELECT id FROM queue WHERE sid=? AND status!='running' ORDER BY pos")?
                .query_map([sid], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let i = order
                .iter()
                .position(|x| x == q)
                .context("消息已开始执行")?;
            order.remove(i);
            let dest = if let Some(anchor) = p["before"].as_str() {
                order
                    .iter()
                    .position(|x| x == anchor)
                    .context("队列已更新，请重试")?
            } else {
                order.len()
            };
            order.insert(dest, q.to_owned());
            for (i, v) in order.iter().enumerate() {
                tx.execute("UPDATE queue SET pos=? WHERE id=?", params![i, v])?;
            }
            1
        }
        "first" | "now" => {
            if p["op"] == "now" {
                tx.execute("UPDATE sessions SET paused=0 WHERE id=?", [sid])?;
            }
            tx.execute("UPDATE queue SET pos=(SELECT min(pos)-1 FROM queue WHERE sid=?) WHERE id=? AND sid=? AND status='queued'",params![sid,q,sid])?
        }
        "remove" => tx.execute(
            "DELETE FROM queue WHERE id=? AND sid=? AND status='queued'",
            params![q, sid],
        )?,
        _ => bail!("未知队列操作"),
    };
    ensure!(changed == 1, "消息已发送或状态已变化");
    if p["op"] == "remove" || p["op"] == "side" {
        tx.execute("UPDATE sessions SET paused=0 WHERE id=?1 AND NOT EXISTS(SELECT 1 FROM queue WHERE sid=?1 AND status!='running')",[sid])?;
    }
    tx.commit()?;
    Ok(result)
}
pub fn claim(c: &mut Connection, sid: &str) -> Result<Option<Job>> {
    let tx = c.transaction()?;
    let Some((id,body,model,permission,role,pid,status))=tx.query_row("SELECT q.id,body,q.model,permission,role,coalesce(s.project,''),q.status FROM queue q JOIN sessions s ON q.sid=s.id WHERE q.sid=? AND NOT s.paused AND NOT s.archived AND NOT EXISTS(SELECT 1 FROM queue WHERE sid=s.id AND status='running') ORDER BY pos LIMIT 1",[sid],|r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,String>(4)?,r.get::<_,String>(5)?,r.get::<_,String>(6)?))).optional()? else {return Ok(None)};
    if status != "queued" {
        return Ok(None);
    }
    let mut project = project(&tx, &pid)?;
    let (mut files_only, effort, auto_delegate, sandbox, auto_worktrees, language_servers, from_phone): (bool, Option<String>, bool, bool, bool, bool, bool) = tx
        .query_row(
        "SELECT files_only,effort,auto_delegate,sandbox,auto_worktrees,language_servers,from_phone FROM queue WHERE id=?",
        [&id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
    )?;
    let cfg = settings(&tx)?;
    if pid.is_empty() && !cfg.prefs.standalone_folder.is_empty() {
        let folder: String = tx.query_row(
            "SELECT coalesce(file_root,'') FROM sessions WHERE id=?",
            [sid],
            |r| r.get(0),
        )?;
        if folder == cfg.prefs.standalone_folder {
            project = Project {
                id: format!("folder:{folder}"),
                path: folder,
                name: "独立聊天文件".into(),
                host: String::new(),
            };
            files_only = true;
        }
    }
    let route = if role.is_empty() {
        cfg.model(&model)
    } else {
        cfg.child(&model, &role)
    };
    let label = route
        .map(|m| {
            let level = if m.id == model {
                effort.as_ref().unwrap_or(&m.effort)
            } else {
                &m.effort
            };
            if level.is_empty() {
                m.label()
            } else {
                format!("{} · {level}", m.label())
            }
        })
        .unwrap_or_else(|_| role.clone());
    tx.execute("UPDATE queue SET status='running' WHERE id=?", [&id])?;
    tx.execute("DELETE FROM todos WHERE sid=?", [sid])?;
    tx.execute("DELETE FROM goals WHERE sid=?", [sid])?;
    insert_record(
        &tx,
        sid,
        &id,
        "user",
        &label,
        &body,
        crate::flows::preview_activity(&body),
    )?;
    tx.commit()?;
    Ok(Some(Job {
        from_phone,
        auto_worktrees,
        language_servers,
        scope: String::new(),
        step: None,
        cancelled: false,
        auto_delegate,
        instructions: String::new(),
        memory: Default::default(),
        id,
        sid: sid.into(),
        body,
        model,
        permission,
        role,
        project,
        files_only,
        sandbox,
        resume: None,
        effort,
    }))
}
pub fn finish(
    c: &mut Connection,
    job: &Job,
    kind: &str,
    label: &str,
    text: &str,
    activity: Option<Value>,
) -> Result<()> {
    let tx = c.transaction()?;
    ensure!(
        tx.execute(
            "DELETE FROM queue WHERE id=? AND status='running'",
            [&job.id]
        )? == 1,
        "任务已结束"
    );
    tx.execute("UPDATE todos SET state=CASE state WHEN 'pending' THEN 'skipped' ELSE ? END WHERE sid=? AND job=? AND state IN ('pending','running')",params![if job.cancelled { "cancelled" } else { "failed" },job.sid,job.id])?;
    insert_record(&tx, &job.sid, &job.id, kind, label, text, activity)?;
    tx.execute("UPDATE sessions SET paused=CASE WHEN ? AND EXISTS(SELECT 1 FROM queue WHERE sid=?) THEN 1 ELSE paused END, updated=unixepoch('subsec')*1000 WHERE id=?",params![kind=="error",job.sid,job.sid])?;
    tx.commit()?;
    Ok(())
}
