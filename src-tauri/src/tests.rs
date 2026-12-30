use super::*;
use std::path::Path;
use tempfile::tempdir;
fn db(path: &Path) -> rusqlite::Connection {
    let c = store::open(path).unwrap();
    c.execute(
        "INSERT OR REPLACE INTO config VALUES(1,?)",
        [
            json!({"models":[{"id":"a"},{"id":"b"}],"delegates":true,"routes":{"coder":"b"}})
                .to_string(),
        ],
    )
    .unwrap();
    c
}
fn item(i: &str) -> Value {
    json!({"id":i,"sid":"s","project":"","body":i,"model":"a","role":"","permission":"ask"})
}
#[test]
fn desktop_font_defaults_migrate_only_once() {
    let root = tempdir().unwrap();
    let path = root.path().join("dh.sqlite");
    let sizes = |db: &rusqlite::Connection| {
        let prefs = settings(db).unwrap().prefs;
        (
            prefs.ui_size,
            prefs.appearance.content_size,
            prefs.code_size,
        )
    };
    let mut db = store::open(&path).unwrap();
    assert_eq!(sizes(&db), (14, 15, 13));
    for (version, ui, content, expected) in [
        (0, 15, 16, (14, 15, 17)),
        (0, 14, 14, (14, 14, 17)),
        (1, 14, 14, (14, 14, 17)),
        (1, 15, 16, (15, 16, 17)),
        (1, 14, 19, (14, 19, 17)),
        (1, 16, 14, (16, 14, 17)),
        (2, 13, 13, (13, 13, 17)),
        (3, 14, 14, (14, 14, 17)),
        (3, 14, 16, (14, 16, 17)),
        (4, 14, 14, (14, 14, 17)),
        (4, 13, 13, (14, 15, 17)),
        (5, 14, 14, (14, 15, 17)),
        (6, 14, 14, (14, 14, 17)),
        (4, 13, 16, (13, 16, 17)),
        (5, 13, 13, (13, 13, 17)),
        (2, 13, 18, (13, 18, 17)),
        (3, 13, 13, (13, 13, 17)),
    ] {
        db.pragma_update(None, "user_version", version).unwrap();
        let config =
            json!({"prefs":{"ui_size":ui,"appearance":{"content_size":content},"code_size":17}});
        db.execute(
            "INSERT OR REPLACE INTO config VALUES(1,?)",
            [config.to_string()],
        )
        .unwrap();
        drop(db);
        db = store::open(&path).unwrap();
        assert_eq!(sizes(&db), expected);
    }
}

#[test]
fn child_routing() {
    let cfg = settings(&db(Path::new(":memory:"))).unwrap();
    assert_eq!(cfg.child("a", "explore").unwrap().id, "a");
    assert_eq!(cfg.child("a", "coder").unwrap().id, "b");
    assert!(cfg.child("gone", "reviewer").is_err());
}
#[test]
fn edit_blocks_claim_and_move_respects_anchor() {
    let mut c = db(Path::new(":memory:"));
    for i in ["1", "2", "3"] {
        store::enqueue(&mut c, &item(i)).unwrap();
    }
    store::edit_queue(
        &mut c,
        &json!({"sid":"s","op":"move","id":"3","before":"1"}),
    )
    .unwrap();
    assert_eq!(
        store::edit_queue(&mut c, &json!({"sid":"s","op":"hold","id":"3"})).unwrap(),
        "3"
    );
    assert!(store::claim(&mut c, "s").unwrap().is_none());
    store::edit_queue(
        &mut c,
        &json!({"sid":"s","op":"save","id":"3","body":"updated"}),
    )
    .unwrap();
    let job = store::claim(&mut c, "s").unwrap().unwrap();
    assert_eq!(job.body, "updated");
    assert!(store::claim(&mut c, "s").unwrap().is_none());
    assert!(store::edit_queue(&mut c, &json!({"sid":"s","op":"remove","id":"3"})).is_err());
    store::finish(&mut c, &job, "assistant", "a", "ok", None).unwrap();
    assert!(store::finish(&mut c, &job, "assistant", "a", "again", None).is_err());
    assert_eq!(store::claim(&mut c, "s").unwrap().unwrap().id, "1");
}
#[test]
fn restart_pauses_instead_of_replaying() {
    let temp = tempdir().unwrap();
    let path = temp.path().join("test.db");
    {
        let mut c = db(&path);
        for i in ["sent", "later"] {
            store::enqueue(&mut c, &item(i)).unwrap();
        }
        store::claim(&mut c, "s").unwrap().unwrap();
    }
    let mut c = db(&path);
    assert!(store::claim(&mut c, "s").unwrap().is_none());
    let page = store::page(&c, "s", i64::MAX).unwrap();
    assert_eq!(page["items"][1]["kind"], "error");
    assert_eq!(page["queue"][0]["body"], "later");
}
#[tokio::test]
async fn file_guards() {
    let t = tempdir().unwrap();
    let p = Project {
        path: t.path().to_str().unwrap().into(),
        ..Default::default()
    };
    assert!(workspace::read(&p, "../escape").await.is_err());
    workspace::write(&p, "dir/test.txt", None, "first")
        .await
        .unwrap();
    assert!(workspace::write(&p, "dir/test.txt", None, "lost")
        .await
        .is_err());
    workspace::write(&p, "dir/test.txt", Some("first"), "second")
        .await
        .unwrap();
    assert_eq!(
        workspace::read(&p, "dir/test.txt").await.unwrap().unwrap(),
        "second"
    );
}
#[tokio::test]
async fn device_workspace_is_private_and_reopens_by_name() {
    let dir = tempdir().unwrap();
    let open = |name: &str| {
        workspace::device_project(
            dir.path(),
            Project {
                name: name.into(),
                ..Default::default()
            },
        )
    };
    for name in [
        "",
        "..",
        ".",
        "../private",
        "a/b",
        "a\\b",
        "C:",
        "a\nsecret",
    ] {
        assert!(open(name).is_err());
    }
    let mut supplied = Project {
        name: "project".into(),
        path: dir.path().display().to_string(),
        ..Default::default()
    };
    assert!(workspace::device_project(dir.path(), supplied.clone()).is_err());
    supplied.path.clear();
    supplied.host = "remote".into();
    assert!(workspace::device_project(dir.path(), supplied).is_err());
    let a = open("我的项目").unwrap();
    workspace::write(&a, "src/hello.txt", None, "你好")
        .await
        .unwrap();
    assert_eq!(
        workspace::read(&open("我的项目").unwrap(), "src/hello.txt")
            .await
            .unwrap()
            .as_deref(),
        Some("你好")
    );
    assert!(
        workspace::read(&open("另一个项目").unwrap(), "src/hello.txt")
            .await
            .unwrap()
            .is_none()
    );
    assert!(workspace::read(&a, "../../dh.sqlite").await.is_err());
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(dir.path(), dir.path().join("workspaces/link")).unwrap();
        assert!(open("link").is_err());
    }
}

#[test]
fn moving_app_container_rebases_only_project_paths() {
    let dir = tempdir().unwrap();
    let mut db = store::open(&dir.path().join("dh.sqlite")).unwrap();
    db.execute(
        "INSERT INTO projects VALUES ('p','示例','','/old/sandbox')",
        [],
    )
    .unwrap();
    workspace::restore_device_projects(&mut db, dir.path()).unwrap();
    let project = store::project(&db, "p").unwrap();
    assert_eq!(
        std::path::Path::new(&project.path),
        dir.path().canonicalize().unwrap().join("workspaces/示例")
    );
    assert!(std::path::Path::new(&project.path).is_dir());
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "requires a private container D-Bus and disposable keyring"]
fn linux_secret_service_roundtrip() {
    assert_eq!(std::env::var("DH_TEST_KEYRING").as_deref(), Ok("isolated"));
    let key = id();
    let model = Model {
        id: id(),
        has_key: true,
        ..Model::default()
    };
    let entry = provider::entry(&model).unwrap();
    entry.set_password(&key).unwrap();
    assert_eq!(provider::key(&model).unwrap(), key);
    entry.delete_credential().unwrap();
    assert!(provider::key(&model).is_err());
}

#[cfg(windows)]
#[tokio::test]
async fn powershell_and_file_guards_in_unicode_project() {
    let dir = tempdir().unwrap();
    let sub = dir.path().join("DH 空格");
    std::fs::create_dir(&sub).unwrap();
    let project = workspace::normalize(Project {
        id: "project".into(),
        path: sub.display().to_string(),
        ..Default::default()
    })
    .await
    .unwrap();
    for bad in [
        "dir/../test.txt",
        "C:/outside",
        "a:b",
        ".Git/config",
        "AUX.txt",
        "dir/COM1",
        "NUL",
        "file. ",
    ] {
        assert!(workspace::read(&project, bad).await.is_err(), "{bad}");
    }
    let outside = dir.path().join("outside.txt");
    std::fs::write(&outside, "outside").unwrap();
    std::fs::hard_link(&outside, sub.join("alias")).unwrap();
    assert!(workspace::read(&project, "alias").await.is_err());
    workspace::write(&project, "文本.txt", None, "中文输出 🧪")
        .await
        .unwrap();
    let output = workspace::run(&project, "Get-Content -Raw -Encoding UTF8 -LiteralPath '文本.txt'; [Console]::Error.WriteLine('warning')", false).await.unwrap();
    assert_eq!(output.trim(), "中文输出 🧪\nwarning");
    assert!(workspace::run(&project, "exit 7", false).await.is_err());
}

#[cfg(all(desktop, unix))]
#[tokio::test]
async fn unix_shell_runs_in_project_with_unicode() {
    let dir = tempdir().unwrap();
    let p = Project {
        path: dir.path().display().to_string(),
        ..Default::default()
    };
    workspace::write(&p, "message.txt", None, "你好 DH")
        .await
        .unwrap();
    assert_eq!(workspace::shell(false), Some("sh"));
    let result = workspace::run(
        &p,
        "read -r text < message.txt; printf '%s' \"$text\"",
        false,
    )
    .await
    .unwrap();
    assert_eq!(result, "你好 DH");
    assert!(workspace::run(&p, "exit 7", false).await.is_err());
}

#[tokio::test]
async fn model_loop_delivers_child_result_and_filters_private_output() {
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };
    let temp = tempdir().unwrap();
    let core = Core::new(None, temp.path().to_owned()).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1", listener.local_addr().unwrap());
    let model = |name: &str| json!({"id":id(),"name":name,"model":name,"url":url,"limit":16000,"output":2000,"parallel":2,"protocol":"chat","tools":true,"stream":true});
    let a = model("parent");
    let b = model("worker");
    configure(&core,&json!({"settings":{"models":[a,b],"delegates":true,"routes":{"explore":b["id"]},"child_limit":2}})).unwrap();
    let server = tokio::spawn(async move {
        for step in 0..3 {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = Vec::new();
            let mut tmp = [0u8; 2048];
            let request: Value = loop {
                let n = sock.read(&mut tmp).await.unwrap();
                assert!(n > 0);
                buf.extend_from_slice(&tmp[..n]);
                if let Some(at) = buf.windows(4).position(|a| a == b"\r\n\r\n") {
                    if let Ok(v) = serde_json::from_slice(&buf[at + 4..]) {
                        break v;
                    }
                }
            };
            assert_eq!(
                request["model"],
                if step == 1 { "worker" } else { "parent" }
            );
            if step == 2 {
                let last = request["messages"].as_array().unwrap().last().unwrap();
                assert_eq!(last["tool_call_id"], "c1");
                assert_eq!(last["content"], "child-result");
            }
            let frames = match step {
                0 => vec![
                    json!({"tool_calls":[{"index":0,"id":"c1","function":{"name":"delegate","arguments":"{\"role\":\"explore\","}}]}),
                    json!({"tool_calls":[{"index":0,"function":{"arguments":"\"prompt\":\"read\"}"}}]}),
                ],
                1 => vec![
                    json!({"reasoning_content":"private-data"}),
                    json!({"content":"child-result"}),
                ],
                _ => vec![
                    json!({"content":"<thi"}),
                    json!({"content":"nk>private-data</think>任务完成"}),
                ],
            };
            sock.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
            )
            .await
            .unwrap();
            for delta in frames {
                let event = json!({"choices":[{"delta":delta}]});
                sock.write_all(format!("data: {event}\r\n\r\n").as_bytes())
                    .await
                    .unwrap()
            }
            sock.write_all(b"data: [DONE]\n\n").await.unwrap();
        }
    });
    let mut p = item("dispatch");
    p["model"] = a["id"].clone();
    handle(core.clone(), "send", p).await.unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(12), async {
        loop {
            if core.live("s")["phase"].is_null() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let page = store::page(&core.conn(), "s", i64::MAX).unwrap();
    assert!(!page.to_string().contains("private-data"));
    assert_eq!(
        page["items"].as_array().unwrap().last().unwrap()["body"],
        "任务完成",
        "{page}"
    );
    server.await.unwrap();
}
#[test]
fn goals_are_scoped_to_the_current_turn_and_returned_with_page() {
    let mut c = db(Path::new(":memory:"));
    store::enqueue(&mut c, &item("first")).unwrap();
    let first = store::claim(&mut c, "s").unwrap().unwrap();
    c.execute(
        "INSERT INTO goals(sid,job,body,state,updated) VALUES('s',?,'keep this','active',1)",
        [&first.id],
    )
    .unwrap();
    store::finish(&mut c, &first, "assistant", "ok", "done", None).unwrap();
    store::enqueue(&mut c, &item("second")).unwrap();
    let second = store::claim(&mut c, "s").unwrap().unwrap();
    assert!(store::goal(&c, "s").unwrap().is_null());
    c.execute(
        "INSERT INTO goals(sid,job,body,state,updated) VALUES('s',?,'new goal','completed',2)",
        [&second.id],
    )
    .unwrap();
    let page = store::page(&c, "s", i64::MAX).unwrap();
    assert_eq!(page["goal"]["text"], "new goal");
    assert_eq!(page["goal"]["state"], "completed");
}

#[test]
fn bounded_history() {
    let mut c = db(Path::new(":memory:"));
    store::enqueue(&mut c, &item("a")).unwrap();
    for i in 0..2000 {
        store::insert(&c, "s", "job", "user", "", &format!("turn {i}")).unwrap();
    }
    let page = store::page(&c, "s", i64::MAX).unwrap();
    assert_eq!(page["items"].as_array().unwrap().len(), 32);
    assert_eq!(page["more"], true);
    let history = context::History::load(&c, "s").unwrap();
    assert!(history.messages.len() <= 120 && history.more);
    assert!(history.plan(&Model::default(), 0).is_none());
    assert_eq!(store::page(&c, "s", 100).unwrap()["items"][31]["id"], 99);
}

#[cfg(windows)]
#[tokio::test]
async fn window_actions_reject_invalid_scope_and_payload_before_automation() {
    for (action, button, text) in [
        ("press", "Yes", "extra"),
        ("press", "", ""),
        ("fill", "Name", "line\nbreak"),
        ("scroll", "Document", "left"),
        ("buttons", "unexpected", ""),
        ("fields", "", "unexpected"),
    ] {
        let error = workspace::window_action(action, button, text, Value::Null)
            .await
            .unwrap_err();
        assert_eq!(error.to_string(), "不支持此操作");
    }
    let own = json!({"pid":std::process::id(),"window":1,"title":"fixture","born":"1"});
    for target in [Value::Null, own] {
        let error = workspace::window_action("buttons", "", "", target)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("授权窗口标识无效"));
    }
}

#[cfg(windows)]
#[tokio::test]
async fn approved_window_actions_are_scoped_to_one_fixture() {
    use std::process::Stdio;
    use tokio::io::{AsyncBufReadExt, BufReader};
    use tokio::time::{timeout, Duration};
    // Use only the HWND and PID reported by this child; never inspect the user's applications.
    let mut child=tokio::process::Command::new("powershell.exe").creation_flags(0x08000000)
        .args(["-NoProfile","-NonInteractive","-STA","-Command",r#"
        $ErrorActionPreference='Stop'
        [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
        # WPF provides native Button and Edit automation peers, even without legacy UIA proxies.
        Add-Type -AssemblyName PresentationFramework
        $w=New-Object System.Windows.Window
        $w.Title='DH UIA test'
        # Do not steal keyboard focus from the user or another test.
        $w.ShowActivated=$false
        $w.Width=240; $w.Height=285
        $w.WindowStartupLocation='CenterScreen'
        $panel=New-Object System.Windows.Controls.StackPanel
        $w.Content=$panel
        $b=New-Object System.Windows.Controls.Button
        $b.Content='Fixture42'
        $null=$panel.Children.Add($b)
        $edit=New-Object System.Windows.Controls.TextBox
        [System.Windows.Automation.AutomationProperties]::SetName($edit,'Venue')
        $edit.Text='not-for-disclosure'
        $null=$panel.Children.Add($edit)
        $secret=New-Object System.Windows.Controls.PasswordBox
        [System.Windows.Automation.AutomationProperties]::SetName($secret,'HiddenSecret')
        $null=$panel.Children.Add($secret)
        foreach ($name in @('Fixed','API Key','禁用输入')) {
            $field=New-Object System.Windows.Controls.TextBox
            [System.Windows.Automation.AutomationProperties]::SetName($field,$name)
            $field.IsReadOnly=$name -eq 'Fixed'
            $field.IsEnabled=$name -ne '禁用输入'
            $null=$panel.Children.Add($field)
        }
        foreach ($n in 1..2) {
            $other=New-Object System.Windows.Controls.Button
            $other.Content='同名操作'
            $other.Add_Click({[Console]::WriteLine('wrong-button')})
            $null=$panel.Children.Add($other)
        }
        $area=New-Object System.Windows.Controls.ScrollViewer
        [System.Windows.Automation.AutomationProperties]::SetName($area,'区域')
        $area.Height=40
        $inner=New-Object System.Windows.Controls.Border
        $inner.Height=250
        $area.Content=$inner
        $null=$panel.Children.Add($area)
        $area.Add_ScrollChanged({
            if ($area.VerticalOffset -gt 0) { [Console]::WriteLine('scrolled') }
        })
        # The observer lives in our own fixture. The actual tool never reads a field value.
        $edit.Add_TextChanged({
            if ($edit.Text -ceq '会场42') { [Console]::WriteLine('filled') }
        })
        $b.Add_Click({
            if ($edit.Text -ceq '会场42') { [Console]::WriteLine('pressed') }
            else { [Console]::WriteLine('unexpected-value') }
            $null=$w.Dispatcher.BeginInvoke([System.Windows.Threading.DispatcherPriority]::ApplicationIdle,[Action]{$w.Close()})
        })
        $w.Add_Closed({$w.Dispatcher.InvokeShutdown()})
        $w.Add_ContentRendered({
            $hwnd=[System.Windows.Interop.WindowInteropHelper]::new($w).Handle
            [Console]::WriteLine((@{pid=$PID;born=(Get-Process -Id $PID).StartTime.Ticks.ToString();window=$hwnd.ToInt64();title=$w.Title}|ConvertTo-Json -Compress))
        })
        $w.Show()
        [System.Windows.Threading.Dispatcher]::Run()
        "#]).kill_on_drop(true).stdout(Stdio::piped()).spawn().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let raw = timeout(Duration::from_secs(15), lines.next_line())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let target: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(target["pid"], child.id().unwrap());
    let buttons = workspace::window_action("buttons", "", "", target.clone())
        .await
        .unwrap();
    assert!(buttons.as_array().unwrap().iter().any(|n| n == "Fixture42"));
    assert!(!buttons.to_string().contains("not-for-disclosure"));
    let fields = workspace::window_action("fields", "", "", target.clone())
        .await
        .unwrap();
    assert_eq!(fields, json!(["Venue"]));
    assert!(
        workspace::window_action("fill", "HiddenSecret", "ignored", target.clone())
            .await
            .is_err()
    );
    for (action, label, input, expected) in [
        ("fill", "Fixed", "ignored", "只读"),
        ("fill", "API Key", "ignored", "未找到"),
        ("press", "同名操作", "", "同名控件"),
    ] {
        let error = workspace::window_action(action, label, input, target.clone())
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains(expected), "{error}");
        assert!(!error.contains(label));
    }
    for (action, label, input, event) in [
        ("scroll", "区域", "down", "scrolled"),
        ("fill", "Venue", "会场42", "filled"),
    ] {
        workspace::window_action(action, label, input, target.clone())
            .await
            .unwrap();
        // Synchronize on the actual control event, not process exit or a sleep.
        let observed = timeout(Duration::from_secs(5), lines.next_line())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(observed.as_deref(), Some(event));
    }
    let mut stale = target.clone();
    stale["title"] = json!("stale");
    let error = workspace::window_action("press", "Fixture42", "", stale)
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("授权窗口已关闭或标识发生变化"));
    assert!(!error.contains("stale"));
    workspace::window_action("press", "Fixture42", "", target)
        .await
        .unwrap();
    assert_eq!(
        timeout(Duration::from_secs(5), lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .as_deref(),
        Some("pressed")
    );
    assert!(timeout(Duration::from_secs(5), child.wait())
        .await
        .unwrap()
        .unwrap()
        .success());
}

#[test]
fn queue_edit_holds_position_and_side_chat_moves_the_original_once() {
    let mut c = db(Path::new(":memory:"));
    for id in ["a", "b", "c"] {
        store::enqueue(&mut c, &item(id)).unwrap();
    }
    let edit = |db: &mut rusqlite::Connection, id: &str, op: &str| {
        store::edit_queue(db, &json!({"sid":"s","id":id,"op":op,"body":"updated"}))
    };
    assert!(edit(&mut c, "b", "side").is_err());
    assert_eq!(edit(&mut c, "b", "hold").unwrap(), "b");
    assert!(edit(&mut c, "b", "hold").is_err());
    assert!(edit(&mut c, "b", "remove").is_err());
    let first = store::claim(&mut c, "s").unwrap().unwrap();
    assert_eq!(first.id, "a");
    store::finish(&mut c, &first, "assistant", "a", "ok", None).unwrap();
    assert!(store::claim(&mut c, "s").unwrap().is_none());
    edit(&mut c, "b", "save").unwrap();
    let next = store::claim(&mut c, "s").unwrap().unwrap();
    assert_eq!((next.id.as_str(), next.body.as_str()), ("b", "updated"));
    edit(&mut c, "c", "hold").unwrap();
    let target = edit(&mut c, "c", "side").unwrap();
    assert!(edit(&mut c, "c", "side").is_err());
    let side = store::claim(&mut c, target.as_str().unwrap())
        .unwrap()
        .unwrap();
    assert_eq!((side.id.as_str(), side.permission.as_str()), ("c", "ask"));
    assert_ne!(side.sid, next.sid);
    assert_eq!(store::page(&c, "s", i64::MAX).unwrap()["queue"], json!([]));
}
