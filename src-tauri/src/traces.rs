//! Windows diagnostics are disposable projections. SQLite stays authoritative.
//! Serialise refresh, rotation and deletion independently of the live database.
use crate::trace_rows;
use anyhow::{ensure, Context, Result};
use ring::digest::{digest, Digest, SHA256};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use uuid::Uuid;

const PREVIEW: usize = 48 * 1024;
const EXPORT: usize = 4 * 1024 * 1024;
const ROLLOUTS: usize = 16;
const CACHED: usize = 32;
const DAYS: usize = 14;
const REPARSE: u32 = 0x400;
struct Preview {
    tip: i64,
    hash: Digest,
    clipped: bool,
}
pub(crate) struct Store {
    base: PathBuf,
    db: PathBuf,
    index: Mutex<HashMap<String, Preview>>,
}
fn key(sid: &str) -> String {
    if let Ok(id) = Uuid::parse_str(sid) {
        if id.to_string() == sid {
            return sid.to_owned();
        }
    }
    // Imported and test identifiers need not be UUIDs. Never interpret them as paths.
    format!(
        "id-{:x}",
        u128::from_be_bytes(
            digest(&SHA256, sid.as_bytes()).as_ref()[..16]
                .try_into()
                .unwrap()
        )
    )
}
fn managed(name: &str, kind: &str) -> bool {
    let Some(base) = name.strip_suffix(".jsonl") else {
        return false;
    };
    if kind == "log" {
        return base.strip_prefix("dh-").is_some_and(|date| {
            date.len() == 10
                && date.bytes().enumerate().all(|(i, b)| {
                    if i == 4 || i == 7 {
                        b == b'-'
                    } else {
                        b.is_ascii_digit()
                    }
                })
        });
    }
    let prefix = if kind == "cache" {
        "preview-"
    } else {
        "session-"
    };
    base.strip_prefix(prefix).is_some_and(|s| {
        key(s) == s
            || s.strip_prefix("id-")
                .is_some_and(|v| v.len() == 32 && v.bytes().all(|b| b.is_ascii_hexdigit()))
    })
}
fn plain(p: &Path) -> bool {
    fs::symlink_metadata(p).is_ok_and(|m| m.is_file() && m.file_attributes() & REPARSE == 0)
}
fn prune(dir: &Path, kind: &str, keep: usize, current: Option<&Path>) -> Result<usize> {
    let mut list = vec![];
    for entry in fs::read_dir(dir)? {
        let p = entry?.path();
        if current == Some(&p)
            || !p
                .file_name()
                .and_then(|s| s.to_str())
                .is_some_and(|s| managed(s, kind))
            || !plain(&p)
        {
            continue;
        }
        list.push((fs::metadata(&p)?.modified()?, p));
    }
    list.sort_unstable_by(|a, b| b.cmp(a));
    let mut removed = 0;
    for (_, p) in list
        .into_iter()
        .skip(keep.saturating_sub(usize::from(current.is_some())))
    {
        fs::remove_file(p)?;
        removed += 1;
    }
    Ok(removed)
}
fn replace(path: &Path, content: &str) -> Result<()> {
    let mut f = tempfile::NamedTempFile::new_in(path.parent().context("目录无效")?)?;
    f.write_all(content.as_bytes())?;
    f.persist(path)?;
    Ok(())
}
impl Store {
    pub fn new(data: &Path) -> Self {
        let base = dirs::home_dir()
            .filter(|_| data.ends_with("dev.dh.workbench"))
            .unwrap_or_else(|| data.to_owned());
        Self {
            base,
            db: data.join("dh.sqlite"),
            index: Default::default(),
        }
    }
    fn dir(&self, kind: &str) -> Result<PathBuf> {
        ensure!(matches!(kind, "rollout" | "log" | "cache"), "未知诊断目录");
        let mut dir = self.base.clone();
        for segment in [".dh", "cli", kind] {
            dir.push(segment);
            match fs::create_dir(&dir) {
                Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => return Err(e.into()),
                _ => {}
            }
            let meta = fs::symlink_metadata(&dir)?;
            ensure!(
                meta.is_dir() && meta.file_attributes() & REPARSE == 0,
                "诊断目录不允许使用链接"
            );
        }
        Ok(dir)
    }
    fn reader(&self) -> Result<Connection> {
        Ok(Connection::open_with_flags(
            &self.db,
            OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?)
    }
    fn today(&self, db: &Connection) -> Result<PathBuf> {
        let date: String = db.query_row("SELECT date('now','localtime')", [], |r| r.get(0))?;
        Ok(self.dir("log")?.join(format!("dh-{date}.jsonl")))
    }
    pub fn paths(&self) -> Result<Value> {
        let today = self.today(&self.reader()?)?;
        Ok(
            json!({"rollout":self.dir("rollout")?,"log":today.parent(),"cache":self.dir("cache")?,"today":plain(&today).then_some(&today)}),
        )
    }
    pub fn clear(&self) -> Result<Value> {
        let mut index = self.index.lock().unwrap();
        index.clear();
        Ok(json!({"removed":prune(&self.dir("cache")?,"cache",0,None)?}))
    }
    pub fn forget(&self, sid: &str) {
        let mut index = self.index.lock().unwrap();
        let k = key(sid);
        index.remove(&k);
        for (kind, prefix) in [("cache", "preview"), ("rollout", "session")] {
            if let Ok(dir) = self.dir(kind) {
                let p = dir.join(format!("{prefix}-{k}.jsonl"));
                if plain(&p) {
                    let _ = fs::remove_file(p);
                }
            }
        }
    }
    pub fn export(&self, sid: &str, preview: bool) -> Result<Value> {
        let mut index = self.index.lock().unwrap();
        let mut reader = self.reader()?;
        let db = reader.transaction()?;
        let k = key(sid);
        let (kind, prefix, limit, keep) = if preview {
            ("cache", "preview", PREVIEW, CACHED)
        } else {
            ("rollout", "session", EXPORT, ROLLOUTS)
        };
        let dir = self.dir(kind)?;
        let path = dir.join(format!("{prefix}-{k}.jsonl"));
        let tip: i64 = db.query_row(
            "SELECT coalesce(max(id),0) FROM messages WHERE sid=?",
            [sid],
            |r| r.get(0),
        )?;
        ensure!(tip > 0, "该会话暂无轨迹");
        if let Some(c) = index
            .get(&k)
            .filter(|c| preview && c.tip == tip && plain(&path))
        {
            let mut text = String::new();
            if fs::File::open(&path)
                .and_then(|f| f.take(PREVIEW as u64 + 1).read_to_string(&mut text))
                .is_ok()
                && digest(&SHA256, text.as_bytes()).as_ref() == c.hash.as_ref()
            {
                return Ok(json!({"text":text,"clipped":c.clipped}));
            }
        }
        let rows = trace_rows::snapshot(&db, sid, limit)?;
        drop(db);
        ensure!(rows.rows > 0, "该会话暂无可用轨迹");
        replace(&path, &rows.text)?;
        prune(&dir, kind, keep, Some(&path))?;
        if preview {
            if index.len() >= CACHED {
                index.clear();
            }
            index.insert(
                k,
                Preview {
                    tip,
                    hash: digest(&SHA256, rows.text.as_bytes()),
                    clipped: rows.clipped,
                },
            );
            Ok(json!({"text":rows.text,"clipped":rows.clipped}))
        } else {
            Ok(json!({"path":path,"rows":rows.rows,"clipped":rows.clipped}))
        }
    }
    pub fn refresh(self: &Arc<Self>, sid: String) {
        let store = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let _ = store.export(&sid, false);
        });
    }
    // Only timings, status and reported counters. No provider payload or dialogue.
    pub fn request(self: &Arc<Self>, sid: &str, info: Value) {
        let store = self.clone();
        let k = key(sid);
        tauri::async_runtime::spawn_blocking(move || {
            let _ = store.append(&k, info);
        });
    }
    fn append(&self, k: &str, mut info: Value) -> Result<()> {
        let _guard = self.index.lock().unwrap();
        let db = self.reader()?;
        let path = self.today(&db)?;
        let created: i64 = db.query_row("SELECT unixepoch('subsec')*1000", [], |r| {
            r.get::<_, f64>(0)
        })? as i64;
        info["time_ms"] = json!(created);
        info["session"] = json!(k);
        info["event"] = json!("model_request");
        let mut line = serde_json::to_vec(&info)?;
        line.push(b'\n');
        let mut f = fs::OpenOptions::new()
            .append(true)
            .create(true)
            .custom_flags(0x00200000)
            .open(&path)?;
        let meta = f.metadata()?;
        ensure!(
            meta.is_file()
                && meta.file_attributes() & REPARSE == 0
                && winapi_util::file::information(&f)?.number_of_links() == 1,
            "诊断日志不是独立文件"
        );
        if meta.len() == 0 {
            prune(path.parent().unwrap(), "log", DAYS, Some(&path))?;
        }
        if meta.len() + line.len() as u64 <= 2 * 1024 * 1024 {
            f.write_all(&line)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{store, Core};

    #[test]
    fn projection_cache_and_deletion_are_session_scoped() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let core = Core::new(None, temp.path().into())?;
        let t = &core.traces;
        for sid in ["a", "b"] {
            core.conn()
                .execute("INSERT INTO sessions(id,title) VALUES(?1,?1)", [sid])?;
            store::insert(&core.conn(), sid, "j", "user", "", sid)?;
            t.export(sid, false)?;
        }
        let path = |s: &str| {
            t.dir("rollout")
                .unwrap()
                .join(format!("session-{}.jsonl", key(s)))
        };
        let cached = t.dir("cache")?.join(format!("preview-{}.jsonl", key("a")));
        let a = t.export("a", true)?;
        fs::write(&cached, "injected")?;
        assert_eq!(t.export("a", true)?, a);
        store::insert(&core.conn(), "a", "j", "assistant", "", "新回答")?;
        assert!(t.export("a", true)?["text"]
            .as_str()
            .unwrap()
            .contains("新回答"));
        let other = t.dir("cache")?.join("mine.jsonl");
        fs::write(&other, "keep")?;
        assert_eq!(t.clear()?["removed"], 1);
        assert!(other.exists() && path("a").exists() && !cached.exists());
        t.export("a", true)?;
        core.manage_session("a", "delete")?;
        assert!(t.export("a", false).is_err());
        assert!(!cached.exists() && !path("a").exists() && path("b").exists());
        core.manage_session("b", "archive")?;
        assert!(path("b").exists());
        core.delete_archived(&[json!("b")], None)?;
        assert!(!path("b").exists());
        Ok(())
    }
    #[test]
    fn diagnostic_rollover_and_log_hardlink_guard() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let core = Core::new(None, temp.path().into())?;
        let t = &core.traces;
        let dir = t.dir("log")?;
        for d in 1..=17 {
            fs::write(dir.join(format!("dh-1999-01-{d:02}.jsonl")), "old")?;
        }
        t.append(&key("../../escape"), json!({"ok":true}))?;
        let path = PathBuf::from(t.paths()?["today"].as_str().unwrap());
        assert_eq!(fs::read_dir(dir)?.count(), DAYS);
        let line: Value = serde_json::from_str(&fs::read_to_string(&path)?)?;
        assert_eq!(line["event"], "model_request");
        assert!(!line["session"].as_str().unwrap().contains('/'));
        let alias = temp.path().join("other");
        fs::hard_link(&path, &alias)?;
        assert!(t.append("a", json!({"ok":false})).is_err());
        assert_eq!(fs::read_to_string(alias)?.lines().count(), 1);
        Ok(())
    }
}
