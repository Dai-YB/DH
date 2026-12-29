//! Native line terminal: no WebView, HTTP listener or second database writer.
use crate::{
    runtime::Core,
    skills,
    store::{self, field, id, settings},
};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    io::{self, IsTerminal, Write},
    sync::Arc,
    time::Duration,
};

const HELP: &str = "DH --cli

  项目    /projects    /project ID    /new
  会话    /sessions    /resume ID     /history    /output ID
  模型    /models      /model ID      /effort 档位|default
  上下文  /skills      /memory    /memory global|project set 内容    /memory global|project clear
  网页    /fetch 公开网址    /open [system|edge|chrome] 网址（Windows）
  权限    /read 只读   /ask 逐次确认写入和命令
  规划    /grill-me 目标    /plan 目标    /swarm 目标    /swarm board
  协作    /team 3 任务 或 /team auto 任务    /crew [编号]    /agent off|auto
  工作流  /check 预览  /run 或 /run-workflow 相对路径或 JSON    /workflow JSON
  模板    /flows 列表    /check :名称 参数    /run :名称 参数
          单独输入 /run 或 /check 后粘贴多行，用 /end 提交或 /cancel 放弃

  Enter 发送    Ctrl+C 停止当前任务    /quit 退出";

fn safe(s: &str) -> String {
    s.chars()
        .filter(|c| matches!(c, '\n' | '\t') || !c.is_control())
        .collect()
}

// The workbench and the native console share the same cell drawing.
const MARK: &str = include_str!("../../src/terminal-mark.txt");

fn banner_text(text: &str, cols: usize) -> String {
    use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};
    let text = safe(text).replace(['\n', '\t'], " ");
    if text.width() <= cols {
        return text;
    }
    let Some(mut room) = cols.checked_sub(1) else {
        return String::new();
    };
    let mut out: String = text
        .chars()
        .take_while(|c| {
            if let Some(left) = room.checked_sub(c.width().unwrap_or(0)) {
                room = left;
                true
            } else {
                false
            }
        })
        .collect();
    out.push('…');
    out
}

fn banner(model: Option<&store::Model>, cols: usize, tty: bool, color: bool) -> Vec<String> {
    let title = concat!("DH Agent v", env!("CARGO_PKG_VERSION"));
    let indent = unicode_width::UnicodeWidthStr::width(MARK.lines().next().unwrap()) + 4;
    let icon = tty && cols >= indent + 22;
    let room = cols - if icon { indent } else { 0 };
    let model_label = match model {
        Some(m) if m.connector == "magpie" => format!("{} · Magpie 路由", m.model),
        Some(m) => m.label(),
        None => "尚未选择模型".into(),
    };
    let labels = [
        banner_text(title, room),
        banner_text(&format!("模型  {model_label}"), room),
        banner_text("项目  独立会话", room),
    ];
    let mut lines: Vec<String> = if icon {
        MARK.lines()
            .zip(labels)
            .map(|(row, label)| {
                if color {
                    format!(" {}   {label}", row.replace('❯', "\x1b[36m❯\x1b[0m"))
                } else {
                    format!(" {row}   {label}")
                }
            })
            .collect()
    } else {
        labels.into()
    };
    if room >= 20 {
        let pad = if icon {
            " ".repeat(indent)
        } else {
            String::new()
        };
        let hint = if model.is_some() {
            "/projects  查看项目"
        } else {
            "/models  列出已配置模型"
        };
        lines.push(String::new());
        lines.push(format!("{pad}记忆范围  全局"));
        lines.push(format!("{pad}{}", banner_text(hint, room)));
    }
    lines
}

fn heading(model: Option<&store::Model>) {
    #[cfg(windows)]
    let columns = winapi_util::console::screen_buffer_info(io::stdout())
        .ok()
        .map(|info| {
            let rect = info.window_rect();
            (rect.right - rect.left + 1) as usize
        });
    #[cfg(not(windows))]
    let columns = std::env::var("COLUMNS")
        .ok()
        .and_then(|s| s.parse::<usize>().ok());
    let tty = io::stdout().is_terminal() && std::env::var("TERM").as_deref() != Ok("dumb");
    let color = std::env::var_os("NO_COLOR").is_none();
    #[cfg(windows)]
    let color = color
        && winapi_util::console::mode(io::stdout()).is_ok_and(|mode| {
            mode & windows_sys::Win32::System::Console::ENABLE_VIRTUAL_TERMINAL_PROCESSING != 0
        });
    for row in banner(model, columns.unwrap_or(80).saturating_sub(1), tty, color) {
        println!("{row}");
    }
}

fn line(prompt: &str) -> Result<Option<String>> {
    print!("{prompt}");
    io::stdout().flush()?;
    let mut text = String::new();
    Ok((io::stdin().read_line(&mut text)? > 0)
        .then(|| text.trim_end_matches(['\r', '\n']).to_owned()))
}

pub fn run() {
    #[cfg(windows)]
    // SAFETY: the release binary uses the GUI subsystem. Attach only to the
    // invoking console, without inheriting another process's application state.
    unsafe {
        use windows_sys::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
        AttachConsole(ATTACH_PARENT_PROCESS);
    }
    if std::env::args_os().nth(2).is_some() {
        println!("{HELP}");
        return;
    }
    if let Err(error) = start() {
        eprintln!("DH: {}", safe(&format!("{error:#}")));
        std::process::exit(1);
    }
}

// Collect a pasted workflow as a single submission. In particular, a newline
// inside the definition must not turn the following line into another prompt.
fn workflow_input(command: &str) -> Result<Option<String>> {
    println!("粘贴工作流，每行一个步骤。单独输入 /end 提交，/cancel 取消。");
    let mut source = String::new();
    let mut oversized = false;
    while let Some(row) = line("… ")? {
        match row.trim() {
            "/cancel" => return Ok(None),
            "/end" => {
                if oversized || source.trim().is_empty() {
                    println!("工作流为空或超过 256 KiB，未提交");
                    return Ok(None);
                }
                return Ok(Some(format!("{command} {source}")));
            }
            _ => {}
        }
        if !oversized {
            if !source.is_empty() {
                source.push('\n');
            }
            oversized = source.len() + row.len() > crate::flows::MAX_SOURCE;
            if !oversized {
                source.push_str(&row);
            }
        }
    }
    Ok(None)
}

fn memory_command(core: &Core, project: &str, arg: &str) -> Result<()> {
    let (which, edit) = arg.split_once(char::is_whitespace).unwrap_or((arg, ""));
    ensure!(
        matches!(which, "" | "project" | "global"),
        "用法：/memory [global|project] [set 内容|clear]"
    );
    ensure!(which != "project" || !project.is_empty(), "请先选择项目");
    for scope in ["global", "project"] {
        if (!which.is_empty() && which != scope) || (scope == "project" && project.is_empty()) {
            continue;
        }
        let mut req = json!({"scope":scope,"project":project});
        let note = tauri::async_runtime::block_on(crate::memory::edit(core, &req))?;
        println!(
            "{}\n{}",
            safe(field(&note, "path")?),
            safe(note["text"].as_str().unwrap_or("（空）"))
        );
        if edit.is_empty() {
            continue;
        }
        let value = match edit.trim() {
            "clear" => "",
            cmd => cmd
                .strip_prefix("set ")
                .filter(|v| !v.trim().is_empty())
                .context("用法：/memory global|project set 内容 或 clear")?,
        };
        println!(
            "新内容：{}",
            if value.is_empty() {
                "（删除此范围的记忆文件）".into()
            } else {
                safe(value)
            }
        );
        if !line("确认替换？[y/N] ")?.is_some_and(|v| v.eq_ignore_ascii_case("y")) {
            println!("已取消");
            return Ok(());
        }
        req["old"] = note["text"].clone();
        req["text"] = json!(value);
        tauri::async_runtime::block_on(crate::memory::edit(core, &req))?;
        println!("记忆已更新");
    }
    Ok(())
}

fn start() -> Result<()> {
    ensure!(
        io::stdin().is_terminal(),
        "请从交互终端运行 DH --cli，不支持管道输入授权"
    );
    let data = dirs::data_local_dir()
        .context("无法确定本地数据目录")?
        .join(crate::app_context().config().identifier.as_str());
    #[cfg(windows)]
    let data = crate::windows_profile(data)?;
    std::fs::create_dir_all(&data)?;
    let lock = std::fs::File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(data.join("instance.lock"))?;
    fs2::FileExt::try_lock_exclusive(&lock)
        .context("DH 正在运行。请使用工作台内的终端，或先退出工作台")?;
    let core = Core::new(None, data)?;
    let cfg = settings(&core.conn())?;
    let mut model = cfg.default.clone();
    // None inherits the model setting. An explicit empty string omits effort
    // from the wire request, even if this model has a configured default.
    let mut effort: Option<String> = None;
    let mut project = String::new();
    let mut sid = id();
    let mut permission = "read";
    let mut auto_delegate = true;
    heading(cfg.model(&model).ok());
    println!();
    loop {
        let name = store::project(&core.conn(), &project)?.name;
        let prompt = format!(
            "{} · {} · {permission} > ",
            if name.is_empty() {
                "独立会话".into()
            } else {
                safe(&name)
            },
            cfg.model(&model)
                .map(|m| {
                    let level = effort.as_deref().unwrap_or(&m.effort);
                    if level.is_empty() {
                        safe(&m.model)
                    } else {
                        format!("{} · {}", safe(&m.model), safe(level))
                    }
                })
                .unwrap_or_else(|_| "未配置模型".into())
        );
        let Some(mut body) = line(&prompt)? else {
            break;
        };
        match body.trim() {
            "/swarm board" | "/swarm status" => body = "/crew".into(),
            "/run-workflow" => body = "/run".into(),
            _ => {}
        }
        if matches!(body.trim(), "/run" | "/check") {
            let Some(block) = workflow_input(body.trim())? else {
                continue;
            };
            body = block;
        }
        let (cmd, arg) = body
            .trim()
            .split_once(char::is_whitespace)
            .map_or((body.trim(), ""), |(cmd, arg)| (cmd, arg.trim()));
        match cmd {
            "" => continue,
            "/quit" | "/exit" => break,
            "/help" | "/commands" => println!("{HELP}"),
            "/read" => permission = "read",
            "/ask" => permission = "ask",
            "/models" | "/model" if arg.is_empty() => {
                for m in &cfg.models {
                    if cfg.model(&m.id).is_ok() {
                        println!("{}  {}", safe(&m.id), safe(&m.label()));
                    }
                }
            }
            "/model" | "/effort" => {
                let Ok(selected) = cfg.model(if cmd == "/model" { arg } else { &model }) else {
                    println!("模型不可用，请用 /models 查看可选模型");
                    continue;
                };
                if cmd == "/effort" && matches!(arg, "" | "list") {
                    let levels = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]
                        .into_iter()
                        .filter(|level| selected.validate_effort(level).is_ok())
                        .collect::<Vec<_>>();
                    println!("/effort default | {}", levels.join(" | "));
                    continue;
                }
                let level = match (cmd, arg) {
                    ("/model", _) => None,
                    (_, "default") => Some(""),
                    _ => Some(arg),
                };
                // Reuse desktop validation and update an existing session immediately.
                // Fresh conversations are still only created on the first submission.
                let change = json!({"sid":sid,"op":"model","model":selected.id,"effort":level});
                match tauri::async_runtime::block_on(crate::handle(core.clone(), "session", change))
                {
                    Ok(_) => {
                        model.clone_from(&selected.id);
                        effort = level.map(str::to_owned);
                    }
                    Err(e) => eprintln!("{}", safe(&e.to_string())),
                }
            }
            "/flows" => {
                let mut count = 0;
                for e in cfg.extensions.iter().filter(|e| {
                    e.kind == "flow" && e.enabled && (e.project.is_empty() || e.project == project)
                }) {
                    count += 1;
                    let scope = if e.project.is_empty() {
                        "全局"
                    } else {
                        "项目"
                    };
                    let arg = if e.body.contains("{{input}}") {
                        " 任务内容"
                    } else {
                        ""
                    };
                    println!("{scope} · /run :{}{arg}", safe(&e.name));
                }
                if count == 0 {
                    println!("当前范围没有启用的工作流模板");
                }
            }
            "/skills" => {
                for e in &cfg.extensions {
                    if e.kind == "skill"
                        && e.enabled
                        && (e.project.is_empty() || e.project == project)
                    {
                        println!("/{}", safe(&e.name));
                    }
                }
            }
            "/projects" | "/sessions" => {
                let projects = cmd == "/projects";
                let index = core.index()?;
                for row in index[if projects { "projects" } else { "sessions" }]
                    .as_array()
                    .context("索引无效")?
                    .iter()
                    .filter(|r| r["archived"] != true)
                    .take(100)
                {
                    println!(
                        "{}  {}",
                        safe(field(row, "id")?),
                        safe(field(row, if projects { "name" } else { "title" })?)
                    );
                }
            }
            "/agent" if matches!(arg, "auto" | "off") => {
                let auto = arg == "auto";
                if auto && !cfg.delegates {
                    println!("请先在工作台设置中启用子智能体");
                    continue;
                }
                if core.conn().query_row(
                    "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?)",
                    [&sid],
                    |r| r.get::<_, bool>(0),
                )? {
                    tauri::async_runtime::block_on(crate::handle(
                        core.clone(),
                        "session",
                        json!({"sid":sid,"op":"dispatch","value":auto}),
                    ))?;
                }
                auto_delegate = auto;
                println!("会话自动调度：{}", if auto { "开启" } else { "关闭" });
            }
            "/new" => {
                sid = id();
                effort = None;
                auto_delegate = true;
            }
            "/history" => {
                let page = store::trajectory(&core.conn(), &sid, i64::MAX)?;
                for row in page["items"]
                    .as_array()
                    .context("历史记录无效")?
                    .iter()
                    .take(12)
                    .rev()
                {
                    println!(
                        "#{} {} · {}\n{}",
                        row["id"],
                        safe(field(row, "kind")?),
                        safe(field(row, "label")?),
                        safe(field(row, "body")?)
                    );
                }
                println!("/output ID 查看本会话对应的完整原文");
            }
            "/output" => {
                use rusqlite::OptionalExtension;
                let text: Option<String> = core
                    .conn()
                    .query_row(
                        "SELECT body FROM messages WHERE sid=? AND id=?",
                        rusqlite::params![sid, arg.parse::<i64>().ok()],
                        |r| r.get(0),
                    )
                    .optional()?;
                println!(
                    "{}",
                    safe(
                        text.as_deref()
                            .unwrap_or("此会话没有该记录，请用 /history 查看编号")
                    )
                );
            }
            "/project" => {
                if store::project(&core.conn(), arg).is_err() {
                    println!("项目不存在，请先在工作台中添加");
                    continue;
                }
                project = arg.into();
                sid = id();
                effort = None;
                auto_delegate = true;
            }
            "/resume" => {
                let Some(item) = core.index()?["sessions"]
                    .as_array()
                    .and_then(|rows| {
                        rows.iter().find(|r| {
                            r["id"] == arg
                                && r["archived"] == false
                                && r["paused"] == false
                                && r["pending"] == 0
                        })
                    })
                    .cloned()
                else {
                    println!("请选择未归档且无待处理队列的会话");
                    continue;
                };
                project = field(&item, "project")?.into();
                model = field(&item, "model")?.into();
                effort = item["effort"].as_str().map(str::to_owned);
                sid = arg.into();
                auto_delegate = item["auto_delegate"] != false;
                println!("继续：{}", safe(field(&item, "title")?));
            }
            "/memory" => {
                if let Err(e) = memory_command(&core, &project, arg) {
                    eprintln!("{}", safe(&format!("{e:#}")));
                }
            }
            "/fetch" => match tauri::async_runtime::block_on(crate::web::fetch(arg)) {
                Ok(v) => println!(
                    "{}\n{}\n{}{}",
                    safe(field(&v, "title")?),
                    safe(field(&v, "url")?),
                    safe(field(&v, "text")?),
                    if v["truncated"] == true {
                        "\n[已节选]"
                    } else {
                        ""
                    }
                ),
                Err(e) => eprintln!("{}", safe(&format!("{e:#}"))),
            },
            #[cfg(windows)]
            "/open" => {
                let (target, raw) = arg
                    .split_once(char::is_whitespace)
                    .unwrap_or(("system", arg));
                if !matches!(target, "system" | "edge" | "chrome") || crate::web::url(raw).is_err()
                {
                    println!("用法：/open [system|edge|chrome] HTTP(S)网址");
                    continue;
                }
                println!("{} · {}", target, safe(raw));
                if line("确认打开外部浏览器？[y/N] ")?.is_some_and(|v| v.eq_ignore_ascii_case("y"))
                {
                    if let Err(e) = crate::web::launch(raw, target) {
                        eprintln!("{}", safe(&format!("{e:#}")));
                    }
                }
            }
            "/crew" | "/board" if !arg.is_empty() => {
                let Ok(idx) = arg.parse::<usize>() else {
                    println!("用法：/crew [成员编号]");
                    continue;
                };
                let db = core.conn();
                let rows = crate::tasks::list(&db, &sid)?;
                if let Some(r) = rows.iter().find(|r| r["id"] == idx && r["role"] != "") {
                    let data = crate::tasks::details(&db, &sid, field(r, "job")?, idx)?;
                    println!("{}", safe(&serde_json::to_string_pretty(&data)?));
                } else {
                    println!("未找到该成员");
                }
            }
            "/crew" | "/todo" | "/board" => {
                let rows = crate::tasks::list(&core.conn(), &sid)?;
                if rows.is_empty() {
                    println!("本轮暂无任务");
                }
                for row in rows {
                    println!(
                        "#{} {} · {} · {} · 依赖 {}",
                        row["id"],
                        safe(row["role"].as_str().unwrap_or_default()),
                        safe(field(&row, "status")?),
                        safe(field(&row, "title")?),
                        row["after"]
                    );
                }
            }
            "/check" => {
                let p = json!({"model":model,"project":project});
                match tauri::async_runtime::block_on(crate::flows::preview(&core, &p, arg)) {
                    Ok(steps) => println!("{}", safe(&serde_json::to_string_pretty(&steps)?)),
                    Err(e) => eprintln!("{}", safe(&format!("{e:#}"))),
                }
            }
            _ if cmd.starts_with('/')
                && !matches!(
                    cmd,
                    "/workflow"
                        | "/team"
                        | "/run"
                        | "/run-workflow"
                        | "/swarm"
                        | "/grill-me"
                        | "/grill"
                        | "/plan"
                )
                && skills::selected(&cfg.extensions, &project, &body).is_none() =>
            {
                println!("命令或参数无效。输入 /help 查看命令。")
            }
            _ => {
                let item = json!({
                    "sid":sid, "id":id(), "body":body, "model":model, "effort":effort,
                    "project":project, "role":"", "permission":permission,
                    "auto_delegate":auto_delegate, "delivery":"queue"
                });
                if let Err(err) = tauri::async_runtime::block_on(turn(&core, &item)) {
                    eprintln!("{}", safe(&format!("{err:#}")));
                }
            }
        }
    }
    Ok(())
}

async fn turn(core: &Arc<Core>, item: &Value) -> Result<()> {
    let sid = field(item, "sid")?;
    let job = field(item, "id")?;
    let ready = core.console.get_or_init(Default::default);
    let mut last = core.conn().query_row(
        "SELECT coalesce(max(id),0) FROM messages WHERE sid=?",
        [sid],
        |r| r.get::<_, i64>(0),
    )?;
    let mut prepared = item.clone();
    crate::flows::prepare(core, &mut prepared).await?;
    core.submit(&prepared)?;
    let (mut revision, mut preview) = (0, String::new());
    let mut stopping = false;
    loop {
        let state = core.delta(sid, revision, preview.len());
        let next = state["revision"].as_u64();
        if next != Some(revision) {
            // Persisted rows also catch tools that start and finish between two
            // screen updates. Do not reprint the streamed part of a preamble.
            let rows = {
                let db = core.conn();
                let mut stmt = db.prepare_cached("SELECT id,kind,label,CASE WHEN kind='tool' THEN substr(body,1,2601) ELSE body END, activity FROM messages WHERE sid=? AND job=? AND id>? AND kind IN ('progress','tool') ORDER BY id")?;
                let rows = stmt.query_map(rusqlite::params![sid, job, last], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, Option<String>>(4)?,
                    ))
                })?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            };
            for (id, kind, label, body, raw) in rows {
                last = id;
                let meta = raw
                    .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                    .unwrap_or_default();
                if kind == "progress" {
                    println!("{}", safe(body.strip_prefix(&preview).unwrap_or(&body)));
                    preview.clear();
                    if let Some(summary) = meta["summary"].as_str() {
                        println!("· 思考摘要  {}", safe(summary));
                    }
                } else {
                    let status = if meta["ok"] == false { "×" } else { "↳" };
                    println!(
                        "{status} #{} {}  {}",
                        id,
                        safe(&label),
                        safe(
                            meta["command"]
                                .as_str()
                                .or_else(|| meta["path"].as_str())
                                .unwrap_or_default()
                        )
                    );
                    if let Some((end, _)) = body.char_indices().nth(2600) {
                        println!("{}\n[… /output {} 查看全部]", safe(&body[..end]), id);
                    } else if !body.is_empty() {
                        println!("{}", safe(&body));
                    }
                }
            }
            let Some(next) = next else { break };
            let text = field(&state, "part")?;
            if !preview.is_empty() && text.starts_with(&preview) {
                print!("{}", safe(&text[preview.len()..]));
            } else {
                if !preview.is_empty() {
                    println!();
                }
                print!("· {}\n{}", safe(field(&state, "phase")?), safe(text));
            }
            revision = next;
            text.clone_into(&mut preview);
        } else {
            let part = field(&state, "part")?;
            print!("{}", safe(part));
            preview.push_str(part);
        }
        io::stdout().flush()?;
        if let Some(q) = core.console_question(sid) {
            let ask = q["kind"] == "ask";
            println!(
                "\n{}\n{}",
                safe(field(&q, "title")?),
                safe(field(&q, "detail")?)
            );
            let reply = if q["window"] == true {
                println!("窗口操作只能在桌面端确认，已拒绝");
                String::new()
            } else {
                line(if ask {
                    "回复（空行拒绝）> "
                } else {
                    "允许一次？[y/N] "
                })?
                .unwrap_or_default()
            };
            let allow = if ask {
                !reply.trim().is_empty()
            } else {
                reply.eq_ignore_ascii_case("y")
            };
            if let Err(e) = core.answer(sid, field(&q, "id")?, allow, json!({"answer":reply})) {
                eprintln!("{}", safe(&e.to_string()));
            }
            continue;
        }
        tokio::select! {
            _ = ready.notified() => tokio::time::sleep(Duration::from_millis(16)).await,
            _ = tokio::signal::ctrl_c(), if !stopping => {stopping=true; let _ = core.stop(sid,job);}
        }
    }
    let (kind, body, summary): (String, String, Option<String>) = core.conn().query_row(
        "SELECT kind,body,json_extract(activity, '$.summary') FROM messages WHERE sid=? AND job=? AND kind IN ('assistant','error','interrupted') ORDER BY id DESC LIMIT 1",
        [sid, job],
        |r| Ok((r.get(0)?, r.get(1)?,r.get(2)?)),
    )?;
    if kind == "assistant" && body.starts_with(&preview) {
        println!("{}", safe(&body[preview.len()..]));
    } else {
        println!("\n{}: {}", safe(&kind), safe(&body));
    }
    if let Some(text) = summary.filter(|s| !s.is_empty()) {
        println!("· 思考摘要  {}", safe(&text));
    }
    Ok(())
}

#[test]
fn console_mark_has_three_aligned_rows_of_printable_cells() {
    let rows: Vec<_> = MARK.lines().collect();
    assert_eq!(rows.len(), 3);
    use unicode_width::UnicodeWidthStr;
    let width = rows[0].width();
    assert!((8..=16).contains(&width));
    assert_eq!(MARK.matches('❯').count(), 1);
    for row in rows {
        assert_eq!(row.width(), width);
        assert!(row.chars().all(|c| "█▀▄❯ ".contains(c)));
    }
}

#[test]
fn banner_preserves_context_on_narrow_and_plain_terminals() {
    use unicode_width::UnicodeWidthStr;
    let model = store::Model {
        model: "group/研发项目长名字🌿".repeat(10),
        connector: "magpie".into(),
        ..Default::default()
    };
    let narrow = banner(Some(&model), 26, true, true);
    assert!(narrow[0].starts_with("DH Agent v"));
    assert!(narrow[1].starts_with("模型  group/"));
    assert!(narrow[1].ends_with('…'));
    assert!(narrow[2].contains("独立会话"));
    assert!(narrow
        .iter()
        .all(|row| row.width() <= 26 && !row.contains('\x1b')));
    assert!(banner(Some(&model), 80, true, true)[1].contains("\x1b[36m❯\x1b[0m"));
    let plain = banner(None, 80, false, true);
    assert!(plain[1].contains("尚未选择模型"));
    assert!(!plain.join("\n").contains(['❯', '\x1b']));
}

#[test]
fn terminal_output_cannot_inject_control_codes() {
    assert_eq!(safe("\x1b[31m中文🌿\r\n\u{009b}x\x07"), "[31m中文🌿\nx");
}
