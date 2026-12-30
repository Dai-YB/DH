//! The official cloud uses this revocable, device-wide interface.
//! Never pass a remote command through Tauri's general IPC dispatcher.
mod binding;
mod cloud;
mod output;
#[cfg(test)]
mod tests;
use crate::{
    history_export::redact,
    store::{field, id, short},
    Core,
};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

#[derive(Default)]
pub struct Sharing(tokio::sync::Mutex<Slot>);
#[derive(Default)]
struct Slot {
    initialized: bool,
    link: Option<Arc<Link>>,
    error: Option<String>,
}
impl State {
    fn expired(&self) -> bool {
        self.expires
            .is_some_and(|deadline| Instant::now() >= deadline)
    }
}
struct State {
    expires: Option<Instant>,
    remembered: bool,
    reconnecting: bool,
    paired: bool,
    outputs: bool,
    outputs_epoch: u64,
    url: Option<String>,
    code: Option<String>,
    account: Option<String>,
    approved: bool,
    error: Option<String>,
    last_write: std::collections::HashMap<String, Instant>,
    last_create: Option<Instant>,
}
pub(super) struct Link {
    core: Weak<Core>,
    control: bool,
    remember: bool,
    state: Mutex<State>,
    cancel: CancellationToken,
    approval: tokio::sync::Notify,
}
fn official_url(raw: &str) -> Result<reqwest::Url> {
    let u = crate::web::url(raw)?;
    ensure!(
        u.scheme() == "https"
            && u.port().is_none()
            && u.host_str()
                .is_some_and(|h| h == "agents-anywhere.com" || h.ends_with(".agents-anywhere.com")),
        "授权域名不符"
    );
    Ok(u)
}
impl Link {
    fn browser_target(&self, action: &str) -> Result<reqwest::Url> {
        let s = self.state.lock().unwrap();
        ensure!(
            !s.expired() && !self.cancel.is_cancelled(),
            "连接已失效，请重新登录"
        );
        match action {
            "open_login" if !s.paired && !s.approved && s.account.is_none() => {
                official_url(s.url.as_deref().context("登录链接尚未就绪")?)
            }
            "open_workspace" if s.approved && s.paired && !s.reconnecting => {
                official_url("https://v3.agents-anywhere.com/")
            }
            _ => anyhow::bail!("连接状态已变化，请重新打开手机控制"),
        }
    }

    fn new(core: &Arc<Core>, p: &Value) -> Result<Arc<Self>> {
        ensure!(
            p["cloud"] == true && p["local"] != true && p["lan"] != true,
            "仅支持 Agents Anywhere 官方云"
        );
        Ok(Arc::new(Self {
            core: Arc::downgrade(core),
            control: p["control"] == true,
            remember: p["remember"] == true,
            state: Mutex::new(State {
                expires: Some(Instant::now() + Duration::from_secs(600)),
                remembered: false,
                reconnecting: false,
                paired: false,
                outputs: false,
                outputs_epoch: 0,
                url: None,
                account: None,
                approved: false,
                code: None,
                error: None,
                last_write: Default::default(),
                last_create: None,
            }),
            cancel: CancellationToken::new(),
            approval: Default::default(),
        }))
    }
    fn status(&self) -> Value {
        let s = self.state.lock().unwrap();
        if self.cancel.is_cancelled() || s.expired() {
            return json!({"active":false,"error":s.error});
        }
        json!({"active":true,"scope":"global","control":self.control,"error":s.error,
        "paired":s.paired,"outputs":s.outputs,"url":s.url,"code":s.code,"account":s.account,"approved":s.approved,
        "remember":self.remember,"remembered":s.remembered, "reconnecting":s.reconnecting,
        "seconds":s.expires.map(|deadline|deadline.saturating_duration_since(Instant::now()).as_secs().max(1))})
    }
    fn pair(&self) -> bool {
        let mut s = self.state.lock().unwrap();
        if !s.approved
            || s.account.is_none()
            || s.paired
            || self.cancel.is_cancelled()
            || s.expired()
        {
            return false;
        }
        s.paired = true;
        s.error = None;
        s.url = None;
        s.code = None;
        s.expires = None;
        s.reconnecting = false;
        drop(s);
        self.notify();
        true
    }
    fn notify(&self) {
        use tauri::Emitter;
        if let Some(core) = self.core.upgrade() {
            if let Some(app) = &core.app {
                let status = self.status();
                let _=app.emit("phone-status",json!({"active":status["active"],"paired":status["paired"]==true,"reconnecting":status["reconnecting"]==true}));
            }
        }
    }
    fn revoke(&self) {
        let mut guard = self.state.lock().unwrap();
        if self.cancel.is_cancelled() {
            return;
        }
        self.cancel.cancel();
        guard.paired = false;
        guard.approved = false;
        guard.outputs = false;
        guard.outputs_epoch = guard.outputs_epoch.wrapping_add(1);
        guard.url = None;
        guard.code = None;
        guard.account = None;
        drop(guard);
        self.notify();
    }
    // Project names are display-only. Paths, provider details, command output,
    // pending prompts and private drafts never belong in the device directory.
    fn directory(&self, core: &Core) -> Result<Value> {
        let idle = core.live("");
        let waiting: std::collections::HashSet<&str> = idle["waiting"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        let db = core.conn();
        let mut query=db.prepare_cached(
            "SELECT s.id,substr(s.title,1,160),substr(coalesce(p.name,''),1,128),coalesce(s.updated,0),s.paused,
                    EXISTS(SELECT 1 FROM queue WHERE sid=s.id AND status='running'),
                    (SELECT count(*) FROM queue WHERE sid=s.id AND status!='running')
             FROM sessions s LEFT JOIN projects p ON p.id=s.project
             WHERE s.archived=0 ORDER BY s.pinned DESC,s.updated DESC,s.rowid DESC")?;
        let sessions=query.query_map([], |r| {
            let sid=r.get::<_,String>(0)?;
            Ok(json!({"sid":sid,"title":redact(&r.get::<_,String>(1)?),"project":redact(&r.get::<_,String>(2)?),
                      "updated":r.get::<_,i64>(3)?,"paused":r.get::<_,bool>(4)?,"running":r.get::<_,bool>(5)?,
                      "pending":r.get::<_,i64>(6)?,"waiting":waiting.contains(sid.as_str())}))
        })?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(json!({"sessions":sessions,"control":self.control}))
    }
    fn call(&self, p: &Value) -> Result<Value> {
        self.dispatch(p, false)
    }
    fn dispatch(&self, p: &Value, presence: bool) -> Result<Value> {
        let core = self.core.upgrade().context("已关闭")?;
        let exiting = core.exiting.try_read()?;
        let _gate = core.projects_gate.try_read()?;
        let mut s = self.state.lock().unwrap();
        let action = field(p, "action")?;
        // The owner has approved the directory before the first presence report.
        let initial_directory = presence && action == "list";
        ensure!(
            !*exiting
                && s.approved
                && s.account.is_some()
                && ((s.paired && !s.reconnecting) || initial_directory)
                && !s.expired()
                && !self.cancel.is_cancelled(),
            "连接已关闭"
        );
        if action == "list" {
            return self.directory(&core);
        }
        if action == "outputs" {
            if !s.outputs {
                return Ok(json!([]));
            }
            return outputs(&core, p["message"].as_i64());
        }
        if action == "create" {
            ensure!(self.control, "只读连接");
            ensure!(
                s.last_create
                    .is_none_or(|t| t.elapsed() >= Duration::from_secs(2)),
                "新建过快"
            );
            let sid = id();
            {
                let db = core.conn();
                let cfg = crate::store::settings(&db)?;
                let model = cfg.model(&cfg.default).or_else(|_| {
                    cfg.models
                        .iter()
                        .find(|m| !m.disabled && !m.provider_disabled)
                        .context("请先配置可用模型")
                })?;
                db.execute("INSERT INTO sessions(id,title,model,effort,updated,file_root) VALUES(?,'手机新会话',?,?,unixepoch('subsec')*1000,?)",
                    rusqlite::params![sid,model.id,model.effort,cfg.prefs.standalone_folder])?;
            }
            s.last_create = Some(Instant::now());
            core.update(&sid);
            return Ok(json!({"sid":sid}));
        }
        let sid = field(p, "sid")?;
        let (title,model,effort,paused,pending,project):(String,String,Option<String>,bool,i64,String)=core.conn().query_row(
            "SELECT title,model,effort,paused,(SELECT count(*) FROM queue WHERE sid=s.id AND status!='running'),coalesce(project,'') FROM sessions s WHERE id=? AND archived=0",
            [sid],|r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?)))?;
        match action {
            "state" => {
                let live = core.live(sid);
                let db = core.conn();
                // Never forward raw tool output, provider traffic, approvals or private drafts.
                let mut q = db.prepare_cached(
                    "SELECT id,kind,CASE kind WHEN 'tool' THEN substr(label,1,64)
                       WHEN 'error' THEN '任务中止，请在电脑查看详情' ELSE substr(body,1,4001) END,
                       coalesce(job,''),created*1000,
                       CASE WHEN ?2 AND kind='tool' AND label='save_artifact' THEN activity END
                     FROM messages WHERE sid=?1 AND kind IN ('user','progress','assistant','tool','error')
                       AND coalesce(label,'')!='待写入' ORDER BY id DESC LIMIT 24",
                )?;
                let mut messages = q.query_map(rusqlite::params![sid,s.outputs && project.is_empty()], |r| {
                    let mut message = json!({"created_at":r.get::<_,i64>(4)?,"job":r.get::<_,String>(3)?,
                        "id":r.get::<_,i64>(0)?,"kind":r.get::<_,String>(1)?,"body":short(&redact(&r.get::<_,String>(2)?),4000)});
                    // Only a display filename for linking within this turn. Never
                    // expose the private receipt, owner or physical location.
                    if let Some(receipt) = r.get::<_, Option<String>>(5)?.as_deref().and_then(shared_receipt) {
                        message["shared_file"] = receipt["path"].clone();
                    }
                    Ok(message)
                })?.collect::<rusqlite::Result<Vec<_>>>()?;
                messages.reverse();
                let waiting = live["requests"].as_array().is_some_and(|a| !a.is_empty());
                let phase = if !live["command"].is_null() {
                    "执行命令"
                } else if !live["file"].is_null() {
                    "生成文件"
                } else {
                    "执行中"
                };
                Ok(
                    json!({"control":self.control,"title":redact(&title),"running":live["running"],"pending":pending,"paused":paused,"waiting":waiting,"phase":phase,
                    "text":redact(&short(live["text"].as_str().unwrap_or(""),4000)),"messages":messages}),
                )
            }
            "stop" if self.control => {
                core.stop(sid, field(p, "job")?)?;
                Ok(json!({"ok":true}))
            }
            "send" if self.control => {
                let body = field(p, "body")?.trim();
                ensure!(
                    !body.is_empty()
                        && !body.starts_with('/')
                        && body.chars().count() <= 2000
                        && !body.contains('\0'),
                    "请输入简短的追问"
                );
                ensure!(
                    s.last_write
                        .get(sid)
                        .is_none_or(|t| t.elapsed() >= Duration::from_secs(2)),
                    "发送太快"
                );
                let job = id();
                core.submit(&json!({"from_phone":true,"sid":sid,"id":job,"model":model,"effort":effort,"body":body,
                    "permission":"ask","project":project,"delivery":"queue","role":""}))?;
                s.last_write
                    .retain(|_, t| t.elapsed() < Duration::from_secs(2));
                s.last_write.insert(sid.into(), Instant::now());
                core.update(sid);
                Ok(json!({"ok":true,"id":job}))
            }
            _ => anyhow::bail!("未授权"),
        }
    }
}

// Only durable DH documents referenced by successful tool receipts. The
// remote side supplies an ID, never a local path or a workspace name.
fn shared_receipt(raw: &str) -> Option<Value> {
    let a: Value = serde_json::from_str(raw).ok()?;
    if a["storage"] != "workspace" || !(1..=1024 * 1024).contains(&a["bytes"].as_u64()?) {
        return None;
    }
    crate::artifacts::receipt_path(&a).ok()?;
    Some(a)
}

fn outputs(core: &Core, message: Option<i64>) -> Result<Value> {
    let db = core.conn();
    let mut stmt = db.prepare_cached(
        "SELECT m.id,m.sid,m.created*1000,m.activity FROM messages m
         JOIN sessions s ON s.id=m.sid
         WHERE s.archived=0 AND coalesce(s.project,'')='' AND m.kind='tool'
           AND m.label='save_artifact' AND m.activity IS NOT NULL
           AND (?1 IS NULL OR m.id=?1) ORDER BY m.id DESC LIMIT 257",
    )?;
    let mut result = Vec::new();
    let mut rows = stmt.query([message])?;
    while let Some(row) = rows.next()? {
        if let Some(a) = shared_receipt(row.get_ref(3)?.as_str()?) {
            result.push(
                json!({"message":row.get::<_,i64>(0)?, "sid":row.get::<_,String>(1)?,
                "updated":row.get::<_,i64>(2)?, "name":a["path"], "bytes":a["bytes"]}),
            );
        }
    }
    Ok(Value::Array(result))
}

impl Link {
    async fn read_output(&self, p: &Value) -> Result<Value> {
        let message = p["message"].as_i64().context("缺少文件编号")?;
        let core = self.core.upgrade().context("已关闭")?;
        let grant = self.output_grant(&core, message)?;
        let root = crate::artifacts::workspace_home(&core)?;
        let receipt = grant.2.clone();
        let data =
            tokio::task::spawn_blocking(move || output::read(&root.path, &receipt)).await??;
        ensure!(
            self.output_grant(&core, message)? == grant,
            "共享范围已变化"
        );
        Ok(Value::String(data))
    }

    fn output_grant(&self, core: &Core, message: i64) -> Result<(u64, String, Value)> {
        let exiting = core.exiting.try_read()?;
        let _gate = core.projects_gate.try_read()?;
        let s = self.state.lock().unwrap();
        ensure!(
            !*exiting
                && s.outputs
                && s.paired
                && !s.reconnecting
                && s.approved
                && s.account.is_some()
                && !s.expired()
                && !self.cancel.is_cancelled(),
            "未共享生成文件"
        );
        let (sid, activity): (String, String) = core.conn().query_row(
            "SELECT m.sid,m.activity FROM messages m JOIN sessions s ON s.id=m.sid
             WHERE m.id=? AND s.archived=0 AND coalesce(s.project,'')='' AND m.kind='tool'
               AND m.label='save_artifact' AND m.activity IS NOT NULL",
            [message],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        Ok((
            s.outputs_epoch,
            sid,
            shared_receipt(&activity).context("未共享此文件")?,
        ))
    }
}

pub async fn command(core: &Arc<Core>, shared: &Sharing, p: &Value) -> Result<Value> {
    let mut state = shared.0.lock().await;
    let action = field(p, "action")?;
    if !state.initialized {
        state.initialized = true;
        if action != "stop" {
            let c = core.clone();
            let saved = tokio::task::spawn_blocking(move || binding::load(&c)).await?;
            match saved {
                Ok(Some(binding)) => {
                    let link = binding.restore(core)?;
                    cloud::start(link.clone(), Some(binding))?;
                    link.notify();
                    state.link = Some(link);
                }
                Ok(None) => {}
                Err(_) => state.error = Some("无法读取已保存的设备授权，请重新登录。".into()),
            }
        }
    }
    let slot = &mut state.link;
    match action {
        "start" => {
            if let Some(link) = slot.as_ref() {
                ensure!(link.status()["active"] != true, "请先关闭现有连接");
                link.revoke();
            }
            ensure!(
                p["scope"] == "global" && p.get("sid").is_none(),
                "请确认开启全局共享"
            );
            let link = Link::new(core, p)?;
            let c = core.clone();
            tokio::task::spawn_blocking(move || binding::forget(&c)).await??;
            cloud::start(link.clone(), None)?;
            *slot = Some(link.clone());
            state.error = None;
            link.notify();
            tokio::spawn(async move {
                loop {
                    tokio::select! {
                        _=link.cancel.cancelled()=>break,
                        _=tokio::time::sleep(Duration::from_secs(2))=>{
                            let (expired,paired)={let s=link.state.lock().unwrap();(s.expired(),s.paired)};
                            if expired || link.core.strong_count()==0{link.revoke();break}
                            if paired {break}
                        }
                    }
                }
            });
        }
        "stop" => {
            if let Some(link) = slot.take() {
                link.revoke();
            }
            state.error = None;
            let c = core.clone();
            tokio::task::spawn_blocking(move || binding::forget(&c)).await??;
        }
        "approve" => {
            let link = slot.as_ref().context("连接已关闭")?;
            let mut s = link.state.lock().unwrap();
            ensure!(
                s.account.is_some()
                    && s.account.as_deref() == p["account"].as_str()
                    && !s.approved
                    && !link.cancel.is_cancelled()
                    && !s.expired(),
                "请重新核对账号"
            );
            s.approved = true;
            link.approval.notify_one();
        }
        "share_outputs" => {
            let link = slot.as_ref().context("连接已关闭")?;
            let mut s = link.state.lock().unwrap();
            let enabled = p["enabled"] == true;
            ensure!(
                (!enabled || (s.paired && !s.reconnecting && !s.expired()))
                    && s.approved
                    && !link.cancel.is_cancelled()
                    && s.account.is_some()
                    && s.account.as_deref() == p["account"].as_str(),
                "请重新核对连接账号"
            );
            if s.outputs != enabled {
                s.outputs_epoch = s.outputs_epoch.wrapping_add(1);
                s.outputs = enabled;
            }
        }
        "open_login" | "open_workspace" => {
            let url = slot
                .as_ref()
                .context("连接已关闭")?
                .browser_target(action)?;
            drop(state);
            tokio::task::spawn_blocking(move || crate::web::launch(url.as_str(), "system"))
                .await??;
            return Ok(Value::Null);
        }
        "status" => {}
        _ => anyhow::bail!("无效操作"),
    }
    Ok(state.link.as_ref().map_or_else(
        || json!({"active":false,"error":state.error}),
        |l| l.status(),
    ))
}
