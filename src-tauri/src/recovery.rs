//! A recovery is a new, explicitly confirmed attempt of ONE child. It never
//! replays a parent request, a command, an approval, or a sibling step.
use crate::{
    context::excerpt,
    store::{self, field, id, short, Job, Settings},
    tasks::Step,
};
use anyhow::{ensure, Context, Result};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

// A model entry can be edited in place. Never send a recovery transcript to
// a different provider, endpoint, protocol or gateway just because its ID survived.
pub fn target(m: &store::Model) -> String {
    json!([
        m.id,
        m.provider_id(),
        m.protocol,
        m.url,
        m.exact_url,
        m.connector,
        m.model
    ])
    .to_string()
}

pub fn remember(
    db: &Connection,
    job: &Job,
    step: &Step,
    idx: usize,
    deps: &str,
    title: &str,
    cfg: &Settings,
) -> Result<()> {
    let Ok(model) = cfg.child(&job.model, &step.role) else {
        return Ok(());
    };
    db.execute("INSERT INTO child_runs(sid,origin,idx,attempt,title,role,prompt,deps,parent,model,project,permission,files_only,sandbox,state,target) VALUES(?1,?2,?3,?2,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,'pending',?14)",
      params![job.sid,job.id,idx,title,step.role,step.prompt,deps,job.model,model.id,job.project.id,job.permission,job.files_only,job.sandbox,target(model)])?;
    if !step.scope.is_empty() {
        db.execute(
            "UPDATE child_runs SET scope=? WHERE sid=? AND attempt=? AND idx=?",
            params![step.scope, job.sid, job.id, idx],
        )?;
    }
    if job.auto_worktrees
        && matches!(step.role.as_str(), "coder" | "general")
        && job.permission != "read"
    {
        db.execute(
            "UPDATE child_runs SET isolated=1 WHERE sid=? AND attempt=? AND idx=?",
            params![job.sid, job.id, idx],
        )?;
    }
    Ok(())
}

// Save bounded public receipts only. A pending receipt can mean the operation
// completed before a crash. Never assume it is safe to issue again.
pub fn receipt(db: &Connection, job: &Job, idx: usize, line: &str) -> Result<()> {
    let text = crate::history_export::redact(&short(line, 360));
    db.execute("UPDATE child_runs SET receipts=substr(receipts || ?1 || char(10),-3600) WHERE sid=?2 AND attempt=?3 AND idx=?4 AND state='running'", params![text,job.sid,job.id,idx])?;
    Ok(())
}

pub fn outcome(db: &Connection, job: &Job, idx: usize, value: &Result<String>) -> Result<()> {
    let (output, reason) = match value {
        Ok(text) => (Some(excerpt(text, 2600, 900)), None),
        Err(e) => (
            None,
            Some(crate::history_export::redact(&short(
                &format!("{e:#}"),
                360,
            ))),
        ),
    };
    db.execute(
        "UPDATE child_runs SET output=?1,reason=?2 WHERE sid=?3 AND attempt=?4 AND idx=?5",
        params![output, reason, job.sid, job.id, idx],
    )?;
    Ok(())
}

pub fn list(db: &Connection, sid: &str) -> Result<Value> {
    let mut stmt=db.prepare("SELECT c.origin,c.idx,c.attempt,c.role,c.title,c.state,c.reason,c.model,c.receipts,c.sandbox,c.files_only,c.permission,
        NOT EXISTS(SELECT 1 FROM json_each(c.deps) d LEFT JOIN child_runs other ON other.sid=c.sid AND other.origin=c.origin AND other.idx=d.value WHERE other.state IS NOT 'done' OR other.output IS NULL)
        FROM child_runs c WHERE c.sid=? AND c.state IN ('cancelled','interrupted','failed','skipped') ORDER BY c.rowid DESC LIMIT 100")?;
    let rows=stmt.query_map([sid],|r|Ok(json!({"origin":r.get::<_,String>(0)?,"idx":r.get::<_,usize>(1)?,"attempt":r.get::<_,String>(2)?,"role":r.get::<_,String>(3)?,"title":r.get::<_,String>(4)?,"status":r.get::<_,String>(5)?,"reason":r.get::<_,Option<String>>(6)?,"model":r.get::<_,String>(7)?,"receipts":r.get::<_,String>(8)?,"sandbox":r.get::<_,bool>(9)?,"files_only":r.get::<_,bool>(10)?,"permission":r.get::<_,String>(11)?,"ready":r.get::<_,bool>(12)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!(rows))
}

pub fn claim(db: &mut Connection, p: &Value) -> Result<Job> {
    let sid = field(p, "sid")?;
    let origin = field(p, "origin")?;
    let attempt = field(p, "attempt")?;
    let idx = p["idx"].as_u64().context("缺少子任务编号")? as usize;
    let tx = db.transaction()?;
    let cfg = store::settings(&tx)?;
    let (role,mut body,deps,parent,model,project_id,original,files_only,sandbox,receipts,pid,folder):(String,String,String,String,String,String,String,bool,bool,String,String,String)=tx.query_row(
        "SELECT c.role,c.prompt,c.deps,c.parent,c.model,c.project,c.permission,c.files_only,c.sandbox,c.receipts,coalesce(s.project,''),coalesce(s.file_root,'')
        FROM child_runs c JOIN sessions s ON c.sid=s.id WHERE c.sid=? AND c.origin=? AND c.idx=? AND c.attempt=? AND c.state IN ('failed','cancelled','interrupted','skipped') AND NOT s.archived AND NOT EXISTS(SELECT 1 FROM queue WHERE sid=c.sid)",params![sid,origin,idx,attempt],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?,r.get(8)?,r.get(9)?,r.get(10)?,r.get(11)?))).context("子任务已变化、会话已归档或还有待发消息")?;
    cfg.model(&parent)?;
    let route = cfg.child(&parent, &role)?;
    let original_target: String = tx.query_row(
        "SELECT target FROM child_runs WHERE sid=? AND origin=? AND idx=?",
        params![sid, origin, idx],
        |r| r.get(0),
    )?;
    ensure!(
        route.id == model && field(p, "model")? == model && original_target == target(route),
        "角色模型已更改，请先恢复原路由"
    );
    let mut project = store::project(&tx, &pid)?;
    if pid.is_empty() && !folder.is_empty() && folder == cfg.prefs.standalone_folder {
        project = store::Project {
            id: format!("folder:{folder}"),
            path: folder,
            name: "独立聊天文件".into(),
            host: String::new(),
        };
    }
    ensure!(
        project.id == project_id,
        "工作区授权已变化，不能恢复此子任务"
    );
    // A reviewer has no checkout of its own, but still needs read-only access
    // to completed siblings from the original turn after a retry.
    let auto_worktrees: bool = tx.query_row(
        "SELECT isolated OR (role NOT IN ('coder','general') AND EXISTS(
            SELECT 1 FROM child_runs WHERE sid=?1 AND origin=?2 AND tree IS NOT NULL AND state='done'
        )) FROM child_runs WHERE sid=?1 AND origin=?2 AND idx=?3",
        params![sid, origin, idx],
        |r| r.get(0),
    )?;
    let mut handoffs = Vec::new();
    for d in serde_json::from_str::<Vec<usize>>(&deps)? {
        let output: String = tx
            .query_row(
                "SELECT output FROM child_runs WHERE sid=? AND origin=? AND idx=? AND state='done'",
                params![sid, origin, d],
                |r| r.get(0),
            )
            .with_context(|| format!("请先完成第 {d} 项"))?;
        handoffs.push((d, output));
    }
    crate::context::append_handoffs(
        &mut body,
        route,
        handoffs.iter().map(|(d, t)| (*d, t.as_str())),
    );
    if !receipts.is_empty() {
        body.push_str(&format!("\n\n本次恢复的历史操作记录（仅作参考，先核对实际状态，不要重复已完成或结果未确认的操作）：\n{receipts}"));
    }
    ensure!(
        body.len() <= crate::flows::MAX_SOURCE + 1024 * 1024,
        "步骤与恢复记录合计超过 17 MiB，请改用手动继续"
    );
    let requested = field(p, "permission")?;
    store::validate_permission(requested)?;
    let permission = if original == "read"
        || requested == "read"
        || !matches!(role.as_str(), "general" | "coder")
    {
        "read"
    } else {
        "ask"
    };
    let new_id = id();
    let files_only = files_only || cfg.prefs.files_only;
    let sandbox = sandbox || cfg.prefs.sandbox;
    tx.execute("INSERT INTO queue(id,sid,body,model,permission,role,status,pos,files_only,sandbox,auto_delegate) VALUES(?,?,?,?,?,?,'running',1,?,?,0)",params![new_id,sid,body,parent,permission,role,files_only,sandbox])?;
    tx.execute("UPDATE child_runs SET attempt=?,state='pending',accepting_mail=1,reason=NULL,output=NULL,files_only=?,sandbox=?,permission=? WHERE sid=? AND origin=? AND idx=?",params![new_id,files_only,sandbox,permission,sid,origin,idx])?;
    tx.execute("DELETE FROM todos WHERE sid=?", [sid])?;
    tx.execute("DELETE FROM goals WHERE sid=?", [sid])?;
    tx.execute("INSERT INTO todos(sid,job,idx,title,role,deps,state) SELECT sid,attempt,idx,title,role,deps,state FROM child_runs WHERE sid=? AND origin=?",params![sid,origin])?;
    store::insert(
        &tx,
        sid,
        &new_id,
        "user",
        &format!("恢复第 {idx} 项 · {}", route.label()),
        &store::short(&body, 600),
    )?;
    tx.execute(
        "UPDATE sessions SET paused=0,updated=unixepoch('subsec')*1000 WHERE id=?",
        [sid],
    )?;
    tx.commit()?;
    Ok(Job {
        from_phone: false,
        auto_worktrees,
        language_servers: false,
        scope: String::new(),
        step: None,
        cancelled: false,
        auto_delegate: false,
        instructions: String::new(),
        memory: Default::default(),
        id: new_id,
        sid: sid.into(),
        body,
        model: parent,
        permission: permission.into(),
        role,
        project,
        files_only,
        sandbox,
        resume: Some((idx, original_target)),
        effort: None,
    })
}
