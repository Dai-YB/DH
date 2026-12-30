//! The writer connection maintains one rollback-safe counter, independent of the
//! number of messages or chats. Never persist WebView cache state in a profile.
use anyhow::{ensure, Context, Result};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub fn watch(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TEMP TABLE sidebar_seq(n INTEGER NOT NULL);
                      INSERT INTO sidebar_seq VALUES(0);",
    )?;
    for table in ["sessions", "projects", "worktrees", "queue"] {
        for op in ["INSERT", "UPDATE", "DELETE"] {
            db.execute_batch(&format!(
                "CREATE TEMP TRIGGER sidebar_{table}_{op} AFTER {op} ON main.{table}
                 BEGIN UPDATE sidebar_seq SET n=n+1; END;"
            ))?;
        }
    }
    Ok(())
}

// Also observe changes from other SQLite connections, including a restored
// database. Manual compaction can start/finish without changing any queue row.
pub fn refresh(
    db: &Connection,
    active: &BTreeMap<String, (String, String)>,
    previous: &Value,
) -> Result<Value> {
    let (local, external): (i64, i64) = db
        .prepare_cached("SELECT n, data_version FROM sidebar_seq, pragma_data_version")?
        .query_row([], |row| Ok((row.get(0)?, row.get(1)?)))?;
    let jobs: Vec<_> = active.iter().map(|(id, (job, _))| (id, job)).collect();
    let version = json!([local, external, jobs]);
    if &version == previous {
        // Each generated file can have dozens of phase labels. The rows,
        // ordering and active job identities have already been reconciled.
        let phases: Vec<_> = active.iter().map(|(id, (_, phase))| (id, phase)).collect();
        return Ok(json!({"phases": phases}));
    }
    let mut index = crate::store::index(db)?;
    if !active.is_empty() {
        for row in index["sessions"].as_array_mut().context("会话索引无效")? {
            if let Some((job, phase)) = active.get(crate::store::field(row, "id")?) {
                row["running"] = Value::Bool(true);
                row["job"] = json!(job);
                row["phase"] = json!(phase);
            }
        }
    }
    index["version"] = version;
    Ok(index)
}

// Reuse one case-insensitive literal matcher. Search SQLite's borrowed bytes
// directly, without lowercasing large replies or allocating a searchable copy.
pub fn search(db: &Connection, term: &str) -> Result<Value> {
    let term = term.trim();
    ensure!(
        !term.is_empty() && term.chars().count() <= 512,
        "请输入 1 至 512 个字符"
    );
    let matcher = aho_corasick::AhoCorasick::builder()
        .ascii_case_insensitive(true)
        .build([term])?;
    let mut sessions =
        db.prepare("SELECT id,title FROM sessions WHERE archived=0 ORDER BY updated DESC")?;
    let mut messages =
        db.prepare("SELECT body FROM messages WHERE sid=? AND kind IN ('user','assistant')")?;
    let mut rows = sessions.query([])?;
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        let id = row.get_ref(0)?.as_str()?;
        if row
            .get_ref(1)?
            .as_bytes_or_null()?
            .is_some_and(|s| matcher.is_match(s))
        {
            result.push(Value::from(id));
            continue;
        }
        let mut bodies = messages.query([id])?;
        while let Some(body) = bodies.next()? {
            if body
                .get_ref(0)?
                .as_bytes_or_null()?
                .is_some_and(|s| matcher.is_match(s))
            {
                result.push(Value::from(id));
                break;
            }
        }
    }
    Ok(Value::Array(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sidebar_tracks_transactions_and_live_jobs() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("dh.sqlite");
        let db = crate::store::open(&path)?;
        watch(&db)?;
        db.execute_batch("INSERT INTO sessions(id,title,model) VALUES('s','title','m')")?;
        let mut jobs = BTreeMap::new();
        let read = |jobs: &_, prev: &Value| refresh(&db, jobs, &prev["version"]);
        let first = read(&jobs, &Value::Null)?;
        assert_eq!(first["sessions"][0]["title"], "title");
        db.execute_batch(
            "BEGIN; UPDATE sessions SET title='rollback'; ROLLBACK;
                          INSERT INTO messages(sid,kind,body) VALUES('s','assistant','text');",
        )?;
        assert_eq!(read(&jobs, &first)?, json!({"phases":[]}));
        jobs.insert("s".into(), ("job".into(), "running".into()));
        let running = read(&jobs, &first)?;
        assert_eq!(running["sessions"][0]["job"], "job");
        jobs.get_mut("s").unwrap().1 = "writing".into();
        assert_eq!(read(&jobs, &running)?, json!({"phases":[["s","writing"]]}));
        jobs.clear();
        assert_eq!(read(&jobs, &running)?["sessions"][0]["running"], false);
        let mut last = first;
        for change in [
            "INSERT INTO projects VALUES ('a','P','','a'),('b','B','','b')",
            "INSERT INTO worktrees VALUES ('b','a','branch','base')",
            "INSERT INTO queue(id,sid,status) VALUES('id','s','queued')",
            "UPDATE queue SET status='running'",
            "DELETE FROM queue",
            "UPDATE sessions SET unread=1",
            "DELETE FROM sessions",
        ] {
            db.execute_batch(change)?;
            let new = read(&jobs, &last)?;
            assert!(new["sessions"].is_array(), "{change}");
            last = new;
        }
        Connection::open(path)?.execute("UPDATE projects SET name='renamed'", [])?;
        assert_eq!(read(&jobs, &last)?["projects"][0]["name"], "renamed");
        Ok(())
    }

    #[test]
    fn literal_search_includes_only_user_and_assistant_text() -> Result<()> {
        let db = crate::store::open(std::path::Path::new(":memory:"))?;
        db.execute_batch("INSERT INTO sessions (id,title,updated) VALUES ('s',NULL,42),('t','A.[b]你🐈',44);
            INSERT INTO messages(sid,kind,body) VALUES('s','user','a.[B]你🐈'),('s','assistant','a.[B]你🐈'),('s','tool','hidden');")?;
        assert_eq!(search(&db, "a.[b]你🐈")?, json!(["t", "s"]));
        assert_eq!(search(&db, "hidden")?, json!([]));
        assert!(search(&db, &"🐈".repeat(513)).is_err());
        Ok(())
    }
}
