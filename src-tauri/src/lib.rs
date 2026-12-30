#[cfg(desktop)]
mod artifacts;
#[cfg(test)]
mod behavior_tests;
#[cfg(windows)]
mod browser;
#[cfg(desktop)]
mod cli;
mod context;
mod crew;
mod flows;
mod history_export;
mod imports;
mod memory;
#[cfg(desktop)]
mod output_actions;
#[cfg(windows)]
mod phone;
mod provider;
mod recovery;
mod runtime;
mod share_link;
mod sidebar;
mod skills;
mod store;
#[cfg(windows)]
mod taskbar;
mod tasks;
mod templates;
#[cfg(test)]
mod tests;
#[cfg(windows)]
mod trace_rows;
#[cfg(windows)]
mod traces;
#[cfg(windows)]
mod updates;
mod usage;
mod web;
mod workspace;

use anyhow::{bail, ensure, Context, Result};
use runtime::Core;
use rusqlite::params;
use serde_json::{json, Value};
use std::sync::Arc;
use store::{field, id, settings, Model, Project, Settings};
use tauri::Manager;

fn read_secret(old: &Settings, m: &Model, provided: &str) -> Result<String> {
    let key = provider::clean_key(provided)?;
    if !key.is_empty() {
        return Ok(key.to_owned());
    }
    if let Some(prev) = old
        .models
        .iter()
        .find(|v| v.provider_id() == m.provider_id() && v.has_key)
    {
        ensure!(
            prev.connector == m.connector && provider::base(prev)? == provider::base(m)?,
            "地址变更，请重新填写 API Key"
        );
        return provider::key(prev);
    }
    Ok(String::new())
}
fn configure(core: &Core, p: &Value) -> Result<Value> {
    let db = core.conn();
    let old = settings(&db)?;
    let mut cfg: Settings = serde_json::from_value(p["settings"].clone())?;
    cfg.prefs
        .standalone_folder
        .clone_from(&old.prefs.standalone_folder);
    ensure!(cfg.child_limit <= 8, "最多同时调度 8 个子任务");
    cfg.prefs.validate()?;
    let mut unique = std::collections::HashSet::new();
    let mut groups = std::collections::HashMap::new();
    let mut replacements = std::collections::HashMap::new();
    let mut model_names = std::collections::HashSet::new();
    for m in &mut cfg.models {
        provider::validate(m)?;
        cfg.prefs.templates.resolve(m, false)?;
        uuid::Uuid::parse_str(&m.id)?;
        ensure!(unique.insert(m.id.clone()), "重复的模型配置");
        let group = m.provider_id().to_owned();
        uuid::Uuid::parse_str(&group)?;
        let base = provider::base(m)?;
        let identity = (
            base.clone(),
            m.protocol.clone(),
            m.name.clone(),
            m.provider_disabled,
            m.connector.clone(),
            m.template.clone(),
        );
        ensure!(
            groups
                .entry(group.clone())
                .or_insert_with(|| identity.clone())
                == &identity,
            "同一供应商的地址、名称和协议必须一致"
        );
        ensure!(
            model_names.insert((group.clone(), m.model.clone())),
            "供应商内的模型 ID 重复"
        );
        let prev = old.models.iter().find(|v| v.provider_id() == group);
        let secret = provider::clean_key(p["keys"][&group].as_str().unwrap_or(""))?;
        m.has_key = !secret.is_empty() || prev.is_some_and(|v| v.has_key);
        if m.magpie() {
            provider::magpie::check(m, m.has_key)?;
        }
        if !secret.is_empty() {
            // Write to a fresh entry so a failed settings save cannot replace a working credential.
            let (new_id, _) = replacements.entry(group).or_insert_with(|| (id(), secret));
            m.provider = new_id.clone();
        } else if let Some(prev) = prev.filter(|v| v.has_key) {
            ensure!(
                prev.connector == m.connector && provider::base(prev)? == base,
                "更换地址后需重新输入 API Key"
            );
        }
        ensure!(m.protocol != "gemini" || m.has_key, "Gemini 需要 API Key");
    }
    if !cfg.default.is_empty() {
        cfg.model(&cfg.default)?;
    }
    for key in cfg.routes.values().filter(|k| !k.is_empty()) {
        cfg.model(key)?;
    }
    let mut extension_ids = std::collections::HashSet::new();
    for e in &cfg.extensions {
        ensure!(
            extension_ids.insert(&e.id) && !e.id.is_empty(),
            "扩展 ID 无效或重复"
        );
        ensure!(
            matches!(
                e.kind.as_str(),
                "skill" | "before" | "after" | "mcp" | "flow"
            ),
            "未知扩展类型"
        );
        if !e.project.is_empty()
            && !old
                .extensions
                .iter()
                .any(|prev| prev.id == e.id && prev.project == e.project)
        {
            store::project(&db, &e.project).context("扩展所属项目不存在")?;
        }
        ensure!(
            !e.name.trim().is_empty() && !e.body.trim().is_empty(),
            "扩展名称和内容不能为空"
        );
        ensure!(
            cfg!(desktop) || matches!(e.kind.as_str(), "skill" | "flow"),
            "本设备仅支持提示词技能和工作流模板"
        );
        if e.kind == "flow" {
            ensure!(
                skills::valid_name(&e.name),
                "工作流名称限 1–64 位字母、数字、点、横线或下划线"
            );
            ensure!(
                !cfg.extensions.iter().any(|other| other.kind == "flow"
                    && other.id != e.id
                    && other.name.eq_ignore_ascii_case(&e.name)
                    && (other.project == e.project
                        || (other.enabled
                            && e.enabled
                            && (e.project.is_empty() || other.project.is_empty())))),
                "当前范围的工作流模板重名"
            );
            if !old.extensions.iter().any(|prev| {
                prev.kind == "flow"
                    && prev.id == e.id
                    && prev.body == e.body
                    && (!e.enabled || prev.enabled)
            }) {
                flows::template(&e.body).with_context(|| format!("请检查工作流模板 {}", e.name))?;
            }
        }
        // Keep unrelated preferences editable for users with legacy skill names.
        if e.kind == "skill"
            && !old.extensions.iter().any(|prev| {
                prev.kind == "skill"
                    && prev.id == e.id
                    && prev.name == e.name
                    && prev.body == e.body
                    && (!e.enabled || prev.enabled)
            })
        {
            ensure!(
                skills::valid_name(&e.name),
                "技能名称只能包含 1–64 个字母、数字、点、横线或下划线"
            );
            ensure!(
                e.body.len() <= skills::MAX_BYTES && !e.body.contains('\0'),
                "技能须为不超过 128 KiB 的文本"
            );
            ensure!(
                !cfg.extensions.iter().any(|other| other.kind == "skill"
                    && !std::ptr::eq(e, other)
                    && other.name.eq_ignore_ascii_case(&e.name)),
                "技能名称重复"
            );
        }
        if e.kind == "mcp" {
            ensure!(
                !cfg.extensions.iter().any(|other| other.kind == "mcp"
                    && other.enabled
                    && e.enabled
                    && other.id != e.id
                    && other.name == e.name
                    && (other.project.is_empty()
                        || e.project.is_empty()
                        || other.project == e.project)),
                "同一范围内不能启用同名 MCP 服务"
            );
            let spec: Value = serde_json::from_str(&e.body)?;
            ensure!(
                !field(&spec, "command")?.trim().is_empty(),
                "MCP 启动命令不能为空"
            );
        }
    }
    let mut written = Vec::new();
    let save = (|| -> Result<()> {
        for (group, secret) in replacements.values() {
            let m = cfg
                .models
                .iter()
                .find(|m| m.provider_id() == group)
                .context("供应商不存在")?;
            let entry = provider::entry(m)?;
            entry.set_password(secret).context("系统凭据保存失败")?;
            written.push(entry);
            ensure!(provider::key(m)? == *secret, "系统凭据回读验证失败");
        }
        db.execute(
            "INSERT OR REPLACE INTO config(id,data) VALUES(1,?)",
            [serde_json::to_string(&cfg)?],
        )?;
        Ok(())
    })();
    if let Err(e) = save {
        for entry in written {
            let _ = entry.delete_credential();
        }
        return Err(e);
    }
    drop(db);
    let mut removed = std::collections::HashSet::new();
    for m in &old.models {
        if m.has_key
            && removed.insert(m.provider_id())
            && !cfg
                .models
                .iter()
                .any(|v| v.provider_id() == m.provider_id())
        {
            let _ = provider::entry(m)?.delete_credential();
        }
    }
    core.reset_limits();
    Ok(json!(cfg))
}
async fn handle(core: Arc<Core>, cmd: &str, p: Value) -> Result<Value> {
    #[cfg(windows)]
    if matches!(
        cmd,
        "update_check" | "update_status" | "update_download" | "update_install"
    ) {
        let mut state = core.updater.try_lock().context("更新操作正在进行中")?;
        if cmd == "update_status" {
            return Ok(updates::status(&state));
        }
        if cmd == "update_check" {
            return updates::check(&mut state, p["confirming"] == true).await;
        }
        let app = core.app.as_ref().context("应用尚未就绪")?;
        let update = state.as_mut().context("请先检查更新")?;
        let version = field(&p, "version")?;
        if cmd == "update_download" {
            return updates::download(update, app, &core.data, version).await;
        }
        let mut installing = core
            .exiting
            .try_write()
            .context("仍有文件或其他操作正在运行，请稍后重试")?;
        ensure!(!*installing, "正在安装更新");
        core.ensure_idle()?;
        updates::install(update, version)?;
        *installing = true;
        app.exit(0);
        return Ok(Value::Null);
    }
    #[cfg(windows)]
    if cmd == "exit_app" {
        // Exit the single-window runtime explicitly. Waiting for WebView2's last
        // Destroyed event can leave a windowless process holding the profile lock.
        let mut exiting =
            tokio::time::timeout(std::time::Duration::from_secs(2), core.exiting.write())
                .await
                .context("仍有操作正在进行，请稍后重试")?;
        if !*exiting {
            core.ensure_no_active_tasks()?;
            let app = core.app.as_ref().context("应用尚未就绪")?;
            *exiting = true;
            app.exit(0);
        }
        return Ok(Value::Null);
    }
    #[cfg(windows)]
    let exiting = core.exiting.try_read().context("正在退出或安装更新")?;
    #[cfg(windows)]
    ensure!(!*exiting, "正在退出或安装更新");
    let sid = p["sid"].as_str().unwrap_or_default();
    let pid = p["project"].as_str().unwrap_or_default();
    // A running turn holds a queue row. Serialize its admission, as well as
    // interactive filesystem users, against removal of a managed checkout.
    #[cfg(desktop)]
    let _using_project = if matches!(
        cmd,
        "send"
            | "output_location"
            | "workflow_preview"
            | "resume_child"
            | "worktree_add"
            | "memory"
            | "code_search"
            | "code_intel"
            | "write"
            | "git"
            | "shell"
            | "git_change"
    ) || (cmd == "queue" && (p["op"] == "save" || p["op"] == "side"))
    {
        Some(
            core.projects_gate
                .try_read()
                .context("工作树正在移除，请稍后再试")?,
        )
    } else {
        None
    };
    match cmd {
        #[cfg(desktop)]
        "output_location" => {
            let file = if !p["message"].is_null() {
                let message = p["message"].as_i64().context("无效文件记录")?;
                artifacts::location(&core, sid, message).await?
            } else {
                let project = store::project(&core.conn(), pid)?;
                let file = workspace::local(&project, field(&p, "path")?).await?;
                ensure!(
                    tokio::fs::metadata(&file).await.is_ok_and(|m| m.is_file()),
                    "本地文件已移除"
                );
                file
            };
            return output_actions::perform(&core, &file, &p).await;
        }
        #[cfg(desktop)]
        "artifact_read" | "artifact_export" => {
            let message = p["message"].as_i64().context("无效的文件记录")?;
            return artifacts::open(&core, sid, message, cmd == "artifact_export").await;
        }
        #[cfg(desktop)]
        "worktree_add" | "worktree_remove" => {
            let result = if cmd == "worktree_add" {
                workspace::worktrees::create(&core, pid).await?
            } else {
                let _exclusive = core
                    .projects_gate
                    .try_write()
                    .context("请等待当前项目操作完成")?;
                workspace::worktrees::remove(&core, pid, field(&p, "branch")?).await?
            };
            core.update("");
            return Ok(result);
        }
        #[cfg(desktop)]
        "chat_folder" => {
            let folder = if p["clear"] == true {
                String::new()
            } else {
                let Some(dir) = rfd::AsyncFileDialog::new()
                    .set_title("授权新独立聊天使用此文件夹")
                    .pick_folder()
                    .await
                else {
                    return Ok(Value::Null);
                };
                let path = tokio::fs::canonicalize(dir.path()).await?;
                ensure!(
                    path.parent().is_some() && path.is_dir(),
                    "请选择专用文件夹，而非磁盘根目录"
                );
                path.to_string_lossy().into_owned()
            };
            let mut db = core.conn();
            let tx = db.transaction()?;
            let mut cfg = settings(&tx)?;
            if folder != cfg.prefs.standalone_folder {
                tx.execute(
                    "UPDATE sessions SET file_root=NULL WHERE file_root IS NOT NULL",
                    [],
                )?;
                cfg.prefs.standalone_folder = folder.clone();
                tx.execute(
                    "INSERT OR REPLACE INTO config(id,data) VALUES(1,?)",
                    [serde_json::to_string(&cfg)?],
                )?;
            }
            tx.commit()?;
            return Ok(json!(folder));
        }
        #[cfg(windows)]
        "phone" => {
            let app = core.app.as_ref().context("应用尚未就绪")?;
            return phone::command(&core, &app.state::<phone::Sharing>(), &p).await;
        }
        #[cfg(windows)]
        "hide_to_tray" => {
            let app = core.app.as_ref().context("应用尚未就绪")?;
            ensure!(
                app.tray_by_id(taskbar::TRAY).is_some(),
                "系统托盘不可用，窗口将保持打开"
            );
            app.get_webview_window("main")
                .context("主窗口不可用")?
                .hide()?;
            return Ok(Value::Null);
        }
        #[cfg(windows)]
        "taskbar_badge" => {
            let count = p["count"].as_u64().context("未读数无效")?;
            if let Some(win) = core.app.as_ref().and_then(|a| a.get_webview_window("main")) {
                win.set_overlay_icon(taskbar::badge(count))?;
                if let Some(icon) = win.app_handle().tray_by_id(taskbar::TRAY) {
                    let label = if count == 0 {
                        "DH".to_string()
                    } else {
                        format!("DH · {count} 个未读会话")
                    };
                    let _ = icon.set_tooltip(Some(label));
                }
            }
            // A presentation-only update must not trigger another index read.
            return Ok(Value::Null);
        }
        #[cfg(desktop)]
        "attention" => {
            if let Some(win) = core.app.as_ref().and_then(|a| a.get_webview_window("main")) {
                if !win.is_focused()? {
                    win.request_user_attention(Some(tauri::UserAttentionType::Informational))?;
                }
            }
        }
        #[cfg(windows)]
        "storage_paths" | "trace_reference" | "trace_export" | "trace_clear_cache" => {
            let traces = core.traces.clone();
            let op = cmd.to_owned();
            let sid = sid.to_owned();
            return tauri::async_runtime::spawn_blocking(move || match op.as_str() {
                "storage_paths" => traces.paths(),
                "trace_clear_cache" => traces.clear(),
                _ => traces.export(&sid, op == "trace_reference"),
            })
            .await?;
        }
        #[cfg(windows)]
        "desktop_settings" => {
            let windows = std::path::PathBuf::from(
                std::env::var_os("SystemRoot").context("Windows directory unavailable")?,
            );
            let mut command = std::process::Command::new(windows.join("explorer.exe"));
            match field(&p, "action")? {
                kind @ ("log" | "rollout" | "cache") => {
                    let paths = core.traces.paths()?;
                    command.arg(field(&paths, kind)?);
                }
                "app_data" => {
                    command.arg(dunce::simplified(&core.data));
                }
                "program" => {
                    let exe = std::env::current_exe()?;
                    command.arg(dunce::simplified(exe.parent().context("程序目录不可用")?));
                }
                "outputs" => {
                    let configured = settings(&core.conn())?.prefs.standalone_folder;
                    let path = if configured.is_empty() {
                        let root = artifacts::workspace_home(&core)?;
                        let path = workspace::local(&root, artifacts::WORKSPACE).await?;
                        tokio::fs::create_dir_all(&path).await?;
                        workspace::local(&root, artifacts::WORKSPACE).await?
                    } else {
                        let path = std::path::PathBuf::from(configured);
                        ensure!(
                            path.is_absolute() && path.is_dir() && path.canonicalize()? == path,
                            "文件夹已更改，请重新选择"
                        );
                        path
                    };
                    command.arg(dunce::simplified(&path));
                }
                "startup" => {
                    command.arg("ms-settings:startupapps");
                }
                "host" => {
                    command.arg("ms-settings:remotedesktop");
                }
                "connect" => {
                    command = std::process::Command::new(windows.join("System32/mstsc.exe"))
                }
                "file" => {
                    let (project, editor) = {
                        let db = core.conn();
                        (
                            store::project(&db, pid)?,
                            settings(&db)?.prefs.opener == "editor",
                        )
                    };
                    ensure!(
                        project.host.is_empty() && !project.id.is_empty(),
                        "只能打开本地项目"
                    );
                    let name = field(&p, "path")?;
                    let path = workspace::local(&project, name).await?;
                    let path = dunce::simplified(&path);
                    if path.is_dir() {
                        command.arg(path);
                    } else {
                        workspace::read(&project, name)
                            .await?
                            .context("文件不存在")?;
                        if editor {
                            command =
                                std::process::Command::new(windows.join("System32/notepad.exe"));
                            command.arg(path);
                        } else {
                            command.arg("/select,").arg(path);
                        }
                    }
                }
                _ => bail!("未知系统操作"),
            }
            command.current_dir(windows).spawn()?;
        }
        "magpie_detect" => return provider::magpie::detect().await,
        "platform" => {
            #[cfg(windows)]
            let (channel, updates) = (
                if updates::installed() {
                    "安装版"
                } else {
                    "便携版"
                },
                updates::configured(),
            );
            #[cfg(not(windows))]
            let (channel, updates) = (std::env::consts::OS, false);
            #[cfg(desktop)]
            let output_dir = artifacts::workspace_home(&core).ok().map(|home| {
                std::path::PathBuf::from(home.path)
                    .join(artifacts::WORKSPACE)
                    .components()
                    .collect::<std::path::PathBuf>()
            });
            #[cfg(not(desktop))]
            let output_dir: Option<String> = None;
            return Ok(
                json!({"output_dir":output_dir,"os":std::env::consts::OS, "shell":workspace::shell(false), "version":env!("CARGO_PKG_VERSION"), "channel":channel, "updates":updates}),
            );
        }
        "memory" => return memory::edit(&core, &p).await,
        "personalization" => {
            let update = match p.get("text") {
                None => None,
                Some(_) => {
                    let old = p.get("old").context("缺少原始指令快照")?;
                    ensure!(old.is_null() || old.is_string(), "原始指令快照无效");
                    Some((old.as_str(), field(&p, "text")?))
                }
            };
            let text = core.personalization(update).await?;
            return Ok(json!({"text":text,"path":core.data.join("AGENTS.md")}));
        }
        "latest_job" => return Ok(json!(history_export::latest_job(&core.conn(), sid)?)),
        "history_export" => {
            let core_db = Arc::clone(&core);
            // Redaction and formatting must not hold the shared conversation lock.
            return tauri::async_runtime::spawn_blocking(move || {
                let snapshot = history_export::read(&core_db.conn(), &p)?;
                Ok(snapshot.render())
            })
            .await?;
        }
        "turn_bookmark" => {
            return history_export::set_bookmark(
                &core.conn(),
                sid,
                p["id"].as_i64().context("缺少消息 ID")?,
                p["saved"].as_bool().context("缺少书签状态")?,
            );
        }
        "usage" | "share_preview" | "turns" | "turn_preview" | "turn_bookmarks"
        | "message_part" | "search" => {
            // Long history scans must never hold the shared writer or run on a Tokio worker.
            static SEARCH: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
            let search_slot = if cmd == "search" {
                Some(SEARCH.acquire().await?)
            } else {
                None
            };
            let path = core.data.join("dh.sqlite");
            let sid = sid.to_owned();
            let op = cmd.to_owned();
            return tauri::async_runtime::spawn_blocking(move || {
                let mut db = rusqlite::Connection::open_with_flags(
                    path,
                    rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
                )?;
                let tx = db.transaction()?;
                match op.as_str() {
                    "search" => {
                        let _slot = search_slot;
                        sidebar::search(&tx, field(&p, "term")?)
                    }
                    "usage" => usage::summary(&tx),
                    "message_part" => store::message_part(
                        &tx,
                        &sid,
                        p["id"].as_i64().context("缺少消息 ID")?,
                        if p["whole"] == true {
                            None
                        } else {
                            Some(p["part"].as_u64().context("缺少消息分段序号")? as usize)
                        },
                    ),
                    "share_preview" => history_export::share(&tx, &sid, i64::MAX, None),
                    "turn_preview" => history_export::turn_preview(
                        &tx,
                        &sid,
                        p["id"].as_i64().context("缺少消息 ID")?,
                    ),
                    "turn_bookmarks" => history_export::bookmarks(&tx, &sid),
                    _ => history_export::turns(&tx, &sid, p["anchor"].as_i64().unwrap_or(i64::MAX)),
                }
            })
            .await?;
        }
        "share_publish" => return share_link::publish(&p).await,
        #[cfg(desktop)]
        "share_save" => {
            let last = p["last"]
                .as_i64()
                .filter(|n| *n > 0)
                .context("没有可保存的对话")?;
            let sid = sid.to_owned();
            let path = core.data.join("dh.sqlite");
            let Some(file) = rfd::AsyncFileDialog::new()
                .set_title("保存分享副本")
                .add_filter("Markdown", &["md"])
                .set_file_name("DH 对话.md")
                .save_file()
                .await
            else {
                return Ok(json!(false));
            };
            ensure!(
                file.path()
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("md")),
                "请保存为 .md 文件"
            );
            return tauri::async_runtime::spawn_blocking(move || {
                let db = rusqlite::Connection::open_with_flags(
                    path,
                    rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
                )?;
                let mut out = std::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(file.path())
                    .context("请选择可写入的新文件，已有文件不会被覆盖")?;
                let result = (|| -> Result<Value> {
                    let saved = history_export::share(&db, &sid, last, Some(&mut out))?;
                    ensure!(saved["last"] == last, "会话已变化，请重新打开分享窗口");
                    out.sync_all()?;
                    Ok(json!(true))
                })();
                if result.is_err() {
                    drop(out);
                    let _ = std::fs::remove_file(file.path());
                }
                result
            })
            .await?;
        }
        "request_presets" => return Ok(json!(templates::presets())),
        "latest_reply" => {
            let db = core.conn();
            let id: i64 = db.query_row("SELECT id FROM messages WHERE sid=? AND kind='assistant' ORDER BY id DESC LIMIT 1", [sid], |r| r.get(0)).context("当前聊天还没有已完成的回复")?;
            return store::message_part(&db, sid, id, None);
        }
        "tool_output" => {
            let id = p["id"].as_i64().context("缺少工具记录 ID")?;
            return store::tool_output(&core.conn(), sid, id, p["view"].as_str());
        }
        "config" => return Ok(json!(settings(&core.conn())?)),
        "save" => return configure(&core, &p),
        "preferences" => {
            let db = core.conn();
            let mut cfg = settings(&db)?;
            let root = std::mem::take(&mut cfg.prefs.standalone_folder);
            cfg.prefs = serde_json::from_value(p["prefs"].clone())?;
            cfg.prefs.standalone_folder = root;
            cfg.prefs.validate()?;
            for model in &cfg.models {
                cfg.prefs.templates.resolve(model, false)?;
            }
            cfg.theme = field(&p, "theme")?.into();
            cfg.shortcut = field(&p, "shortcut")?.into();
            ensure!(
                matches!(cfg.theme.as_str(), "system" | "light" | "dark")
                    && matches!(cfg.shortcut.as_str(), "" | "ctrl"),
                "主题或快捷键无效"
            );
            db.execute(
                "INSERT OR REPLACE INTO config(id,data) VALUES(1,?)",
                [serde_json::to_string(&cfg)?],
            )?;
        }
        #[cfg(desktop)]
        "view_key" => {
            // Never return a stored key via IPC or expose it to a model, logs or chat history.
            // Disabling a route only affects inference, not local provider management.
            let id = field(&p, "id")?;
            let m = settings(&core.conn())?
                .models
                .into_iter()
                .find(|m| m.id == id)
                .context("模型配置不存在")?;
            ensure!(m.has_key, "没有已保存的密钥");
            let confirm = rfd::AsyncMessageDialog::new()
                .set_title("DH · 查看已保存的 API Key")
                .set_description(format!(
                    "将在本机窗口中显示 {} 的完整密钥。请确认没有共享屏幕，且周围无人可见。",
                    provider::base(&m)?
                ))
                .set_buttons(rfd::MessageButtons::YesNo)
                .show()
                .await;
            if confirm == rfd::MessageDialogResult::Yes {
                rfd::AsyncMessageDialog::new()
                    .set_title("DH · API Key（请勿分享）")
                    .set_description(provider::key(&m)?)
                    .show()
                    .await;
            }
            return Ok(Value::Null);
        }
        "probe" | "probe_tools" | "models" => {
            let mut m: Model = serde_json::from_value(p["model"].clone())?;
            let base = provider::base(&m)?;
            let saved = settings(&core.conn())?;
            let secret = read_secret(&saved, &m, field(&p, "key")?)?;
            m.transport = Some(saved.prefs.templates.resolve(&m, cmd == "models")?);
            if cmd == "models" {
                let mut result = provider::models(&core.http, &m, &secret).await?;
                result["base"] = json!(base);
                return Ok(result);
            }
            // Probe the configured transport. Some gateways only offer streaming Responses.
            provider::validate(&m)?;
            m.tools = cmd == "probe_tools";
            let start = std::time::Instant::now();
            let mut msgs = vec![
                json!({"role":"user","content":if m.tools{"Call dh_check once with code 42. Once a tool result arrives reply with that result exactly."}else{"Reply OK."}}),
            ];
            let tools = if m.tools {
                vec![
                    json!({"name":"dh_check","description":"Test connection","parameters":{"type":"object","properties":{"code":{"type":"integer"}},"required":["code"]}}),
                ]
            } else {
                vec![]
            };
            let result = provider::request(
                &core.http,
                &m,
                &secret,
                "Connection check.",
                &mut msgs,
                &tools,
                |_| {},
            )
            .await?;
            if m.tools {
                ensure!(
                    result.calls.len() == 1
                        && result
                            .calls
                            .values()
                            .next()
                            .is_some_and(|c| c.name == "dh_check"
                                && c.arguments().is_ok_and(|v| v["code"] == 42)),
                    "对话连通，但工具参数验证未通过"
                );
                let nonce = id();
                result.append(&m.protocol, &mut msgs, std::slice::from_ref(&nonce))?;
                let next = provider::request(
                    &core.http,
                    &m,
                    &secret,
                    "Connection check.",
                    &mut msgs,
                    &tools,
                    |_| {},
                )
                .await?;
                ensure!(next.text.contains(&nonce), "工具已调用，但结果回传未验证");
            }
            let status = if m.tools {
                "工具调用与回传通过"
            } else {
                ensure!(
                    !result.text.trim().is_empty(),
                    "已连接，但模型未返回可见文本"
                );
                "对话连接成功"
            };
            let target = match result.member.as_deref() {
                Some(member) if member != m.model => format!("{} → {member}", m.model),
                _ => m.model.clone(),
            };
            return Ok(json!(format!(
                "{status} · {target} · {} · {} ms · {base}",
                if result.streamed {
                    "流式"
                } else if m.stream {
                    "已请求流式，返回 JSON"
                } else {
                    "非流式"
                },
                start.elapsed().as_millis()
            )));
        }
        "import_preview" | "import_chat" => {
            let text = field(&p, "text")?.to_owned();
            let save = cmd == "import_chat";
            let core = core.clone();
            return tokio::task::spawn_blocking(move || {
                if save {
                    Ok(json!(imports::save(&mut core.conn(), &text)?))
                } else {
                    Ok(json!(imports::preview(&text)?))
                }
            })
            .await?;
        }
        "web_fetch" => return web::fetch(field(&p, "url")?).await,
        #[cfg(windows)]
        "browser" => return browser::run(&core, p, false).await,
        #[cfg(windows)]
        "web_open" => {
            web::launch(field(&p, "url")?, field(&p, "target")?)?;
            return Ok(Value::Null);
        }
        "index" => return core.sidebar(&p["version"]),
        "trajectory" => {
            return store::trajectory(&core.conn(), sid, p["before"].as_i64().unwrap_or(i64::MAX))
        }
        "window" => {
            return store::window(
                &core.conn(),
                sid,
                p["from"].as_i64().context("请选择会话轮次")?,
                true,
            )
        }
        "page" => {
            return match p["before"].as_i64() {
                Some(before) => store::page(&core.conn(), sid, before),
                None if p["append"] == true && p["last"].is_i64() => {
                    store::append_page(&core.conn(), sid, p["last"].as_i64().unwrap())
                }
                None => store::refresh_page(&core.conn(), sid, p["last"].as_i64()),
            };
        }
        "goal" => return store::goal(&core.conn(), sid),
        "live" => {
            if let Some(seq) = p["watch"].as_u64() {
                core.watch_preview(sid, seq);
            }
            return Ok(core.live(sid));
        }
        "delta" => {
            return Ok(core.delta(
                sid,
                p["revision"].as_u64().unwrap_or(0),
                p["offset"].as_u64().unwrap_or(0) as usize,
            ))
        }
        "workflow_preview" => {
            return Ok(json!(
                flows::preview(&core, &p, field(&p, "source")?).await?
            ))
        }
        "send" => {
            let mut p = p;
            flows::prepare(&core, &mut p).await?;
            let sid = field(&p, "sid")?;
            if let Some(seq) = p["watch"].as_u64() {
                core.watch_preview(sid, seq);
            }
            core.submit(&p)?;
            core.update(sid);
            return Ok(Value::Null);
        }
        "member_brief" | "member_details" => {
            let idx = p["idx"].as_u64().context("请输入成员编号")? as usize;
            let task = field(&p, "job")?;
            if cmd == "member_details" {
                return tasks::details(&core.conn(), sid, task, idx);
            }
            tasks::brief_member(&core.conn(), sid, task, idx, field(&p, "message")?)?;
        }
        "child_runs" => return recovery::list(&core.conn(), sid),
        "resume_child" => core.resume_child(&p)?,
        "stop_child" => core.stop_child(
            sid,
            field(&p, "job")?,
            p["idx"].as_u64().context("缺少子任务编号")? as usize,
        )?,
        "queue" => {
            let mut p = p;
            if p["op"] == "save" {
                flows::prepare_edit(&core, &mut p).await?;
            }
            return core.queue(&p);
        }
        "stop" => core.stop(sid, field(&p, "running")?)?,
        #[cfg(windows)]
        "window_choices" => {
            ensure!(core.picking(sid, field(&p, "id")?), "授权请求已过期");
            return workspace::window_action("pick", "", "", Value::Null).await;
        }
        "approve" => core.answer(
            sid,
            field(&p, "id")?,
            p["allow"] == true,
            p["target"].clone(),
        )?,
        "delete_archived" => {
            let ids = p["ids"].as_array().context("请选择归档聊天")?;
            let project = match p.get("project") {
                Some(Value::Null) => None,
                Some(Value::String(id)) => Some(id.as_str()),
                _ => bail!("归档项目无效"),
            };
            core.delete_archived(ids, project)?;
            core.update("");
            return Ok(Value::Null);
        }
        "session" => {
            let op = field(&p, "op")?;
            if op == "compact" {
                return Ok(json!(core.compact(sid).await?));
            }
            if matches!(op, "archive" | "restore" | "delete") {
                core.manage_session(sid, op)?;
                core.update(sid);
                return Ok(Value::Null);
            }
            let db = core.conn();
            match op {
                "rename" => {
                    db.execute(
                        "UPDATE sessions SET title=? WHERE id=?",
                        params![field(&p, "title")?, sid],
                    )?;
                }
                "model" => {
                    let model = field(&p, "model")?;
                    let cfg = settings(&db)?;
                    let selected = cfg.model(model)?;
                    let effort = p["effort"].as_str().unwrap_or(&selected.effort);
                    selected.validate_effort(effort)?;
                    db.execute(
                        "UPDATE sessions SET model=?,effort=? WHERE id=?",
                        params![model, effort, sid],
                    )?;
                }
                "dispatch" => {
                    let auto = p["value"].as_bool().context("缺少调度设置")?;
                    let tx = db.unchecked_transaction()?;
                    ensure!(
                        tx.execute(
                            "UPDATE sessions SET auto_delegate=? WHERE id=? AND NOT archived",
                            params![auto, sid]
                        )? == 1,
                        "当前会话不可用"
                    );
                    if !auto {
                        tx.execute(
                            "UPDATE queue SET auto_delegate=0 WHERE sid=? AND status!='running'",
                            [sid],
                        )?;
                    }
                    tx.commit()?;
                }
                "pin" | "unread" => {
                    let sql = if op == "pin" {
                        "UPDATE sessions SET pinned=? WHERE id=?"
                    } else {
                        "UPDATE sessions SET unread=? WHERE id=?"
                    };
                    db.execute(
                        sql,
                        params![p["value"].as_bool().context("缺少标记值")?, sid],
                    )?;
                }
                "fork" => {
                    let target = id();
                    let tx = db.unchecked_transaction()?;
                    let boundary = match p.get("through") {
                        Some(n) => {
                            store::Boundary::ThroughReply(n.as_i64().context("回复位置无效")?)
                        }
                        None => store::Boundary::All,
                    };
                    store::fork(&tx, sid, &target, boundary)?;
                    tx.commit()?;
                    return Ok(json!(target));
                }
                _ => bail!("未知会话操作"),
            }
        }
        "skill_install" => return skills::download(&core.http, field(&p, "url")?).await,
        "skill_draft" => return skills::draft(field(&p, "body")?, field(&p, "filename")?, ""),
        #[cfg(mobile)]
        "list_mcp" | "git_change" | "shell" | "git" | "skill" => bail!("该操作仅在桌面端可用"),
        #[cfg(desktop)]
        "list_mcp" => {
            let extension: store::Extension = serde_json::from_value(p["extension"].clone())?;
            return Ok(json!(workspace::mcp(&extension, "", &json!({})).await?));
        }
        #[cfg(desktop)]
        "skill" => {
            let Some(f) = rfd::AsyncFileDialog::new()
                .add_filter("Skill", &["md"])
                .pick_file()
                .await
            else {
                return Ok(Value::Null);
            };
            use tokio::io::AsyncReadExt;
            let path = f.path();
            let mut body = String::new();
            tokio::fs::File::open(path)
                .await?
                .take(skills::MAX_BYTES as u64 + 1)
                .read_to_string(&mut body)
                .await?;
            let filename = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or_default();
            let parent = path
                .parent()
                .and_then(|p| p.file_name())
                .and_then(|s| s.to_str())
                .unwrap_or_default();
            return skills::draft(&body, filename, parent);
        }
        #[cfg(desktop)]
        "ssh_check" => {
            let item: Project = serde_json::from_value(p["item"].clone())?;
            ensure!(!item.host.trim().is_empty(), "请输入 SSH 主机");
            return Ok(json!(workspace::normalize(item).await?.path));
        }
        "project" => {
            let mut item: Project = serde_json::from_value(p["item"].clone())?;
            #[cfg(desktop)]
            if item.host.is_empty() {
                ensure!(
                    item.path.is_empty(),
                    "本地工作区必须通过系统文件夹选择器授权"
                );
                let Some(f) = rfd::AsyncFileDialog::new().pick_folder().await else {
                    return Ok(Value::Null);
                };
                item.path = f.path().to_string_lossy().into_owned()
            }
            item.id = id();
            #[cfg(desktop)]
            let item = workspace::normalize(item).await?;
            #[cfg(mobile)]
            let item = workspace::device_project(&core.data, item)?;
            let db = core.conn();
            let mut query = db.prepare("SELECT id FROM projects WHERE host=? AND path=?")?;
            if let Some(row) = query.query(params![item.host, item.path])?.next()? {
                return Ok(json!(store::project(&db, &row.get::<_, String>(0)?)?));
            }
            drop(query);
            db.execute(
                "INSERT INTO projects VALUES(?,?,?,?)",
                params![item.id, item.name, item.host, item.path],
            )
            .context("项目已存在或无法保存")?;
            drop(db);
            core.update("");
            return Ok(json!(item));
        }
        #[cfg(desktop)]
        "git_change" => {
            let project = store::project(&core.conn(), pid)?;
            let _guard = core.lock_project(&project.id).await;
            return Ok(json!(
                workspace::git_change(&project, field(&p, "op")?, field(&p, "arg")?).await?
            ));
        }
        "unpin" => {
            #[cfg(desktop)]
            let _exclusive = core
                .projects_gate
                .try_write()
                .context("请等待当前项目操作完成")?;
            let memory = memory::Removal::prepare(&core, pid).await?;
            let mut db = core.conn();
            let tx = db.transaction()?;
            let busy:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM queue JOIN sessions ON queue.sid=sessions.id WHERE project=?)",[pid],|r|r.get(0))?;
            ensure!(!busy, "该项目存在运行中或排队的任务");
            let linked: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM worktrees WHERE project=?1 OR source=?1)",
                [pid],
                |r| r.get(0),
            )?;
            ensure!(!linked, "请先在 Git 面板管理关联的独立工作树");
            tx.execute("UPDATE sessions SET project=NULL WHERE project=?", [pid])?;
            tx.execute("DELETE FROM projects WHERE id=?", [pid])?;
            memory.commit(tx)?;
        }
        #[cfg(desktop)]
        "git" | "shell" => {
            let project = store::project(&core.conn(), pid)?;
            return Ok(json!(
                workspace::run(&project, field(&p, "command")?, cmd == "git").await?
            ));
        }
        #[cfg(desktop)]
        "code_search" | "code_intel" => {
            let project = store::project(&core.conn(), pid)?;
            let path = field(&p, "path")?;
            if cmd == "code_search" {
                return workspace::search::search(
                    &project,
                    path,
                    field(&p, "query")?,
                    p["regex"] == true,
                )
                .await;
            }
            ensure!(
                settings(&core.conn())?.prefs.language_servers,
                "请先启用本地语言服务"
            );
            return workspace::lsp::query(
                &project,
                path,
                field(&p, "action")?,
                p["line"].as_u64().unwrap_or(1),
                p["column"].as_u64().unwrap_or(1),
            )
            .await;
        }
        "list" | "read" | "diff" | "write" => {
            let project = store::project(&core.conn(), pid)?;
            ensure!(!project.id.is_empty(), "请选择项目");
            let path = p["path"].as_str().unwrap_or("");
            let old = p["old"].as_str();
            return match cmd {
                "list" => workspace::list(&project, path).await,
                "read" => Ok(json!(workspace::read(&project, path).await?)),
                "diff" => Ok(json!(workspace::diff(path, old, field(&p, "text")?)?)),
                "write" => {
                    let _guard = core.lock_project(&project.id).await;
                    workspace::write(&project, path, old, field(&p, "text")?).await?;
                    Ok(Value::Null)
                }
                _ => unreachable!(),
            };
        }
        _ => bail!("未知操作"),
    }
    core.update(sid);
    Ok(Value::Null)
}
#[tauri::command]
async fn dh(core: tauri::State<'_, Arc<Core>>, cmd: String, p: Value) -> Result<Value, String> {
    handle(core.inner().clone(), &cmd, p)
        .await
        .map_err(|e| format!("{e:#}"))
}
// Both entry points must use the exact same isolated profile in release tests.
#[cfg(windows)]
fn windows_profile(data: std::path::PathBuf) -> Result<std::path::PathBuf> {
    let Ok(token) = std::env::var("DH_SMOKE_ID") else {
        return Ok(data);
    };
    let root = std::env::temp_dir().join(format!("DH smoke {}", uuid::Uuid::parse_str(&token)?));
    ensure!(
        std::env::current_exe()?
            .canonicalize()?
            .starts_with(root.canonicalize()?),
        "Invalid temporary test directory"
    );
    Ok(root.join("data"))
}

fn app_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(desktop)]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--cli")) {
        cli::run();
        return;
    }
    tauri::Builder::default()
        .setup(|app| {
            #[cfg(target_os = "android")]
            android_keyring::set_android_keyring_credential_builder()
                .map_err(|e| std::io::Error::other(format!("Android Keystore 初始化失败：{e}")))?;
            let data = app.path().app_local_data_dir()?;
            #[cfg(windows)]
            let data = windows_profile(data)?;
            std::fs::create_dir_all(&data)?;
            #[cfg(windows)]
            let previous = updates::previous_build();
            #[cfg(desktop)]
            {
                let lock = std::fs::File::options()
                    .read(true)
                    .write(true)
                    .create(true)
                    .truncate(false)
                    .open(data.join("instance.lock"))?;
                #[cfg(windows)]
                let retries = if previous.is_some() { 100 } else { 0 };
                #[cfg(not(windows))]
                let retries = 0;
                if !(0..=retries).any(|attempt| {
                    if attempt > 0 {
                        std::thread::sleep(std::time::Duration::from_millis(50));
                    }
                    fs2::FileExt::try_lock_exclusive(&lock).is_ok()
                }) {
                    rfd::MessageDialog::new()
                        .set_title("DH")
                        .set_description("DH 已在运行，请切回已打开的窗口。")
                        .show();
                    std::process::exit(0)
                }
                app.manage(lock);
            }
            // Retain the previous build if opening or migrating the database fails.
            let core = Core::new(Some(app.handle().clone()), data)?;
            #[cfg(windows)]
            updates::cleanup(&core.data, previous);
            #[cfg(windows)]
            if let Err(error) = taskbar::setup_tray(app.handle()) {
                eprintln!("无法初始化系统托盘: {error}");
            }
            #[cfg(windows)]
            {
                app.manage(phone::Sharing::default());
                let handle = app.handle().clone();
                let c = core.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = phone::command(
                        &c,
                        &handle.state::<phone::Sharing>(),
                        &json!({"action":"status"}),
                    )
                    .await;
                });
            }
            app.manage(core);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![dh])
        .run(app_context())
        .expect("启动 DH 失败");
}
