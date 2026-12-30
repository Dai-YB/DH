use super::*;

fn approve_fixture(link: &Link) {
    let mut s = link.state.lock().unwrap();
    s.account = Some("test".into());
    s.approved = true;
}

fn fixture(control: bool) -> Result<(tempfile::TempDir, Arc<Core>, Arc<Link>)> {
    let temp = tempfile::tempdir()?;
    let core = Core::new(None, temp.path().into())?;
    {
        let db = core.conn();
        db.execute("INSERT INTO config(id,data) VALUES(1,?)",[json!({"models":[{"id":"m","name":"demo","model":"demo","protocol":"chat","effort":"high","limit":65536}],"default":"m"}).to_string()])?;
        db.execute_batch("INSERT INTO sessions(id,title,model,updated,paused) VALUES('a','DH test','m',500,1),('b','other','m',0,1);
          INSERT INTO messages(sid,kind,label,body) VALUES('a','assistant','demo','public message'),('b','assistant','demo','secret text'),('a','tool','shell','secret output'),('a','error','','secret log');")?;
    }
    let link = Link::new(&core, &json!({"cloud":true,"control":control}))?;
    Ok((temp, core, link))
}
#[tokio::test]
async fn sharing_checks_scope_lifetime_and_permissions() -> Result<()> {
    let (_dir, _core, link) = fixture(false)?;
    let state = json!({"action":"state","sid":"a"});
    assert!(link.call(&state).is_err());
    assert!(!link.pair());
    approve_fixture(&link);
    assert!(link.pair());
    let view = link.call(&state)?.to_string();
    assert!(view.contains("public message") && !view.contains("secret"));
    assert!(link.call(&json!({"action":"state"})).is_err());
    assert_eq!(
        link.call(&json!({"action":"state","sid":"b"}))?["messages"][0]["body"],
        "secret text"
    );
    for action in ["create", "send", "stop", "shell", "approve", "write"] {
        assert!(link
            .call(&json!({"action":action,"sid":"a","body":"ignored"}))
            .is_err());
    }
    assert!(link.status()["seconds"].is_null());
    link.revoke();
    assert!(link.call(&state).is_err());
    Ok(())
}
#[tokio::test]
async fn phone_rechecks_approval_redacts_secrets_and_honors_read_only() -> Result<()> {
    let (_dir, core, link) = fixture(true)?;
    let list = json!({"action":"list"});
    let state = json!({"action":"state","sid":"a"});
    let send = json!({"action":"send","sid":"a","body":"follow up"});
    link.state.lock().unwrap().approved = true;
    assert!(!link.pair());
    assert!(link.dispatch(&list, true).is_err());
    approve_fixture(&link);
    assert!(link.pair());
    core.conn().execute_batch(
        "UPDATE sessions SET title='token=hidden-title' WHERE id='a';
         INSERT INTO messages(sid,kind,label,body) VALUES('a','assistant','','Bearer hidden-value');
         UPDATE config SET data=json_set(data,'$.prefs.permission','read') WHERE id=1;",
    )?;
    for req in [&list, &state] {
        let view = link.call(req)?.to_string();
        assert!(view.contains("敏感字段已隐藏") && !view.contains("hidden-"));
    }
    link.call(&send)?;
    let mut db = core.conn();
    db.execute("UPDATE sessions SET paused=0 WHERE id='a'", [])?;
    let job = crate::store::claim(&mut db, "a")?.unwrap();
    assert!(job.from_phone);
    assert_eq!(job.permission, "read");
    drop(db);
    link.state.lock().unwrap().reconnecting = true;
    assert!(link.call(&state).is_err());
    assert!(link.call(&list).is_err());
    link.revoke();
    assert!(link.dispatch(&list, true).is_err());
    assert!(!link.pair());
    Ok(())
}

#[tokio::test]
async fn sharing_cannot_override_queue_permissions_or_target() -> Result<()> {
    let (_dir, core, link) = fixture(true)?;
    approve_fixture(&link);
    assert!(link.pair());
    assert!(link
        .call(&json!({"action":"send","sid":"a","body":" /workflow x"}))
        .is_err());
    let result = link.call(
        &json!({"action":"send","body":"follow up","sid":"b","permission":"full","delivery":"now"}),
    )?;
    assert_eq!(result["ok"], true);
    let db = core.conn();
    let count:i64=db.query_row("SELECT count(*) FROM queue WHERE sid='b' AND body='follow up' AND permission='ask' AND status='queued' AND from_phone=1",[],|r|r.get(0))?;
    assert_eq!(count, 1);
    db.execute("UPDATE sessions SET archived=1 WHERE id='a'", [])?;
    drop(db);
    assert!(link.call(&json!({"action":"state","sid":"a"})).is_err());
    assert_eq!(
        link.call(&json!({"action":"list"}))?["sessions"][0]["sid"],
        "b"
    );
    Ok(())
}
#[tokio::test]
async fn device_share_tracks_new_chats_and_revokes_every_target() -> Result<()> {
    let (_dir, core, link) = fixture(true)?;
    let list = json!({"action":"list"});
    assert!(link.call(&list).is_err());
    approve_fixture(&link);
    assert!(link.pair());
    let directory = link.call(&list)?;
    assert_eq!(directory["sessions"].as_array().unwrap().len(), 2);
    assert!(!directory.to_string().contains("secret text"));
    core.conn().execute("UPDATE sessions SET archived=1", [])?;
    assert_eq!(link.call(&list)?["sessions"], json!([]));
    let new = link.call(&json!({"action":"create","project":"forbidden","model":"bad"}))?;
    let sid = field(&new, "sid")?;
    assert_eq!(link.call(&list)?["sessions"][0]["sid"], sid);
    assert_eq!(
        core.conn().query_row(
            "SELECT coalesce(project,'')||':'||model FROM sessions WHERE id=?",
            [sid],
            |r| r.get::<_, String>(0)
        )?,
        ":m"
    );
    core.conn()
        .execute("UPDATE sessions SET paused=1 WHERE id=?", [sid])?;
    link.call(&json!({"action":"send","sid":sid,"body":"我的手机任务"}))?;
    assert_eq!(link.call(&list)?["sessions"][0]["title"], "我的手机任务");
    core.conn()
        .execute("UPDATE sessions SET archived=0 WHERE id='a'", [])?;
    link.call(&json!({"action":"send","sid":"a","body":"other task"}))?;
    assert_eq!(
        core.conn()
            .query_row("SELECT count(distinct sid) FROM queue", [], |r| r
                .get::<_, i64>(0))?,
        2
    );
    link.revoke();
    for req in [
        list,
        json!({"action":"state","sid":sid}),
        json!({"action":"state","sid":"a"}),
    ] {
        assert!(link.call(&req).is_err());
    }
    Ok(())
}

#[tokio::test]
async fn pairing_deadline_only_applies_before_confirmation() -> Result<()> {
    let (_dir, core, expired) = fixture(false)?;
    approve_fixture(&expired);
    expired.state.lock().unwrap().expires = Some(Instant::now());
    assert!(!expired.pair());
    for mode in ["local", "lan"] {
        assert!(Link::new(&core, &json!({(mode):true})).is_err());
        assert!(Link::new(&core, &json!({(mode):true,"cloud":true})).is_err());
    }
    {
        let link = Link::new(&core, &json!({"cloud":true,"remember":true}))?;
        assert!(link.remember);
        assert!(link.status()["seconds"].as_u64().unwrap() > 0);
        approve_fixture(&link);
        assert!(link.pair());
        assert!(link.state.lock().unwrap().expires.is_none());
        assert!(!link.pair());
        assert_eq!(link.status()["active"], true);
        link.revoke();
        assert!(link.call(&json!({"action":"list"})).is_err());
    }
    Ok(())
}

#[cfg(dh_phone)]
#[tokio::test]
async fn remembered_device_requires_approval_and_restores_original_scope() -> Result<()> {
    let (dir, core, _) = fixture(false)?;
    let link = Link::new(
        &core,
        &json!({"cloud":true,"remember":true,"control":false}),
    )?;
    let mut binding = binding::Binding {
        id: uuid::Uuid::new_v4(),
        user: "mock-user".into(),
        account: "fixture".into(),
        secret: id(),
        control: false,
    };
    assert!(binding::save(&link, &binding).is_err());
    {
        let mut s = link.state.lock().unwrap();
        s.account = Some(binding.account.clone());
        s.approved = true;
    }
    binding.control = true;
    assert!(binding::save(&link, &binding).is_err());
    binding.control = false;
    binding::save(&link, &binding)?;
    let second = Core::new(None, dir.path().to_owned())?;
    let saved = binding::load(&second);
    binding::forget(&second)?;
    let restored = saved?.unwrap().restore(&second)?;
    assert!(binding::load(&core)?.is_none());
    assert_eq!(restored.status()["reconnecting"], true);
    assert!(!restored.status().to_string().contains(&binding.secret));
    assert!(restored.call(&json!({"action":"list"})).is_err());
    assert!(restored.pair());
    assert_eq!(restored.call(&json!({"action":"list"}))?["control"], false);
    assert!(restored.call(&json!({"action":"create"})).is_err());
    link.revoke();
    assert!(binding::save(&link, &binding).is_err());
    Ok(())
}

#[tokio::test]
async fn browser_opens_only_current_official_target() -> Result<()> {
    let (_dir, _core, link) = fixture(false)?;
    let directory = json!({"action":"list"});
    assert!(link.dispatch(&directory, true).is_err());
    let login = "open_login";
    let home = "open_workspace";
    assert!(link.browser_target(login).is_err());
    for raw in [
        "https://agents-anywhere.com.evil.invalid",
        "https://evilagents-anywhere.com",
        "https://a@agents-anywhere.com",
        "http://agents-anywhere.com",
        "https://v3.agents-anywhere.com:444",
        "file:///test",
    ] {
        assert!(official_url(raw).is_err());
    }
    let raw = "https://v3.agents-anywhere.com/auth?code=A%2FB&x=1";
    link.state.lock().unwrap().url = Some(raw.into());
    assert_eq!(link.browser_target(login)?.as_str(), raw);
    assert!(link.browser_target(home).is_err());
    approve_fixture(&link);
    assert!(link.browser_target(login).is_err());
    assert!(link.dispatch(&directory, true).is_ok());
    assert!(link.call(&directory).is_err());
    assert!(link.call(&json!({"action":"state","sid":"a"})).is_err());
    assert!(link.pair());
    assert_eq!(
        link.browser_target(home)?.as_str(),
        "https://v3.agents-anywhere.com/"
    );
    link.revoke();
    assert!(link.browser_target(home).is_err());
    Ok(())
}
use std::net::Ipv4Addr;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};
// A single loopback Chat Completions request. Only the model is simulated.
async fn model_request(listener: &TcpListener) -> Result<(TcpStream, Value)> {
    timeout(Duration::from_secs(10), async {
        let (mut socket, _) = listener.accept().await?;
        let mut bytes = Vec::new();
        loop {
            ensure!(
                socket.read_buf(&mut bytes).await? > 0 && bytes.len() < 1_048_576,
                "invalid local model request"
            );
            if let Some(i) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
                if let Ok(payload) = serde_json::from_slice(&bytes[i + 4..]) {
                    return Ok((socket, payload));
                }
            }
        }
    })
    .await?
}

async fn local_model(core: &Arc<Core>) -> Result<(String, TcpListener)> {
    let model = crate::store::id();
    let provider = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let url = format!("http://{}/v1", provider.local_addr()?);
    crate::configure(
        core,
        &json!({"settings":{
            "default":model,"delegates":false,"theme":"system",
            "models":[{"id":model,"name":"Loopback","model":"local-test","protocol":"chat",
                "url":url,"stream":true,"tools":true,"limit":65536,"output":4096,"parallel":1}]
        }}),
    )?;
    Ok((model, provider))
}

#[tokio::test]
async fn phone_home_creates_standalone_session_and_receives_first_reply() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let core = Core::new(None, dir.path().to_owned())?;
    let (model, provider) = local_model(&core).await?;
    let link = Link::new(&core, &json!({"cloud":true,"control":true}))?;
    approve_fixture(&link);
    assert!(link.pair());
    let created = link.call(&json!({"action":"create"}))?;
    let sid = field(&created, "sid")?;
    let prompt = "你是什么模型";
    let sent = link.call(&json!({"action":"send","sid":sid,"body":prompt}))?;
    let (mut socket, input) = model_request(&provider).await?;
    assert_eq!(input["model"], "local-test");
    assert!(input["messages"].to_string().contains(prompt));
    let bound: (String, String, String, String) = core.conn().query_row(
        "SELECT model,coalesce(project,''),file_root,title FROM sessions WHERE id=?",
        [sid],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;
    assert_eq!(bound, (model, String::new(), String::new(), prompt.into()));
    let answer = "DH OK";
    let end = json!({"choices":[{"delta":{"content":answer},"finish_reason":"stop"}]});
    socket
        .write_all(
            format!(
                "HTTP/1.1 200 OK
Content-Type: text/event-stream
Connection: close

data: {end}

data: [DONE]

"
            )
            .as_bytes(),
        )
        .await?;
    drop(socket);
    let view = timeout(Duration::from_secs(8), async {
        loop {
            let view = link.call(&json!({"action":"state","sid":sid}))?;
            if view["running"].is_null() {
                return Ok::<_, anyhow::Error>(view);
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await??;
    assert_eq!(view["messages"][0]["body"], prompt);
    assert_eq!(view["messages"][1]["body"], answer);
    assert_eq!(view["messages"][1]["job"], sent["id"]);
    link.revoke();
    Ok(())
}

#[tokio::test]
async fn cloud_phone_send_executes_agent_and_returns_result() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let core = crate::Core::new(None, temp.path().join("app"))?;
    let project = temp.path().join("project");
    std::fs::create_dir(&project)?;
    let raw = format!("code=42;internal={}", crate::store::id());
    std::fs::write(project.join("sample.txt"), &raw)?;
    let (model, provider) = local_model(&core).await?;
    core.conn().execute(
        "INSERT INTO projects VALUES ('pr','test','',?)",
        [project.canonicalize()?.to_str().unwrap()],
    )?;
    core.conn().execute("INSERT INTO sessions(id,title,model,project,updated,paused) VALUES('mobile','手机测试',?,'pr',0,0)",[&model])?;
    let link = Link::new(&core, &json!({"cloud":true,"control":true}))?;
    approve_fixture(&link);
    assert!(link.pair());
    let prompt = "请读取 sample.txt，把 code 的值写入 result.txt 并告知我。";
    let sent =
        link.call(&json!({"action":"send","sid":"mobile","body":prompt,"permission":"full"}))?;
    assert_eq!(sent["ok"], true);
    let job = sent["id"].as_str().unwrap();

    let (mut first, input) = model_request(&provider).await?;
    assert_eq!(input["model"], "local-test");
    assert!(input["messages"].to_string().contains(prompt));
    assert!(input["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["function"]["name"] == "read_file"));
    let running = link.call(&json!({"action":"state","sid":"mobile"}))?;
    assert_eq!(running["control"], true);
    assert_eq!(running["running"], job);
    let permission: String = core.conn().query_row(
        "SELECT permission FROM queue WHERE id=? AND status='running'",
        [job],
        |r| r.get(0),
    )?;
    assert_eq!(permission, "ask");

    let tools=json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[
        {"id":"read-1","type":"function","function":{"name":"read_file","arguments":json!({"path":"sample.txt"}).to_string()}}
    ]}}]}).to_string();
    first.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{tools}",tools.len()).as_bytes()).await?;
    drop(first);
    let (mut second, continued) = model_request(&provider).await?;
    let read = continued["messages"].as_array().unwrap().last().unwrap();
    assert_eq!(read["role"], "tool");
    assert_eq!(read["tool_call_id"], "read-1");
    assert_eq!(read["content"], raw);
    let write = json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[
        {"id":"write-1","type":"function","function":{"name":"write_file","arguments":json!({"path":"result.txt","text":"42"}).to_string()}}
    ]}}]}).to_string();
    second.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{write}",write.len()).as_bytes()).await?;
    drop(second);
    let approval = timeout(Duration::from_secs(10), async {
        loop {
            if let Some(id) = core.live("mobile")["requests"][0]["id"].as_str() {
                break id.to_owned();
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await?;
    let waiting = link.call(&json!({"action":"state","sid":"mobile"}))?;
    assert_eq!(waiting["waiting"], true);
    assert!(waiting["requests"].is_null());
    let output = project.join("result.txt");
    assert!(!output.exists());
    // Only the simulated desktop user can approve the pending write.
    core.answer("mobile", &approval, true, Value::Null)?;
    let (mut third, written) = model_request(&provider).await?;
    let result = written["messages"].as_array().unwrap().last().unwrap();
    assert_eq!(result["tool_call_id"], "write-1");
    assert!(result["content"].as_str().unwrap().contains("写入成功"));
    assert_eq!(std::fs::read_to_string(output)?, "42");
    let answer = "已写入 result.txt，编号为 42。";
    let end = json!({"choices":[{"delta":{"content":answer},"finish_reason":"stop"}]});
    third.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {end}\n\ndata: [DONE]\n\n").as_bytes()).await?;
    drop(third);

    let finished = timeout(Duration::from_secs(10), async {
        loop {
            let view = link.call(&json!({"action":"state","sid":"mobile"}))?;
            if view["running"].is_null() {
                return Ok::<Value, anyhow::Error>(view);
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await??;
    link.revoke();
    assert_eq!(finished["pending"], 0);
    let rows = finished["messages"].as_array().unwrap();
    for (kind, body) in [
        ("user", prompt),
        ("tool", "read_file"),
        ("tool", "write_file"),
        ("assistant", answer),
    ] {
        assert!(
            rows.iter()
                .any(|m| m["job"] == job && m["kind"] == kind && m["body"] == body),
            "missing {kind} on phone"
        );
    }
    assert!(!finished.to_string().contains("internal="));
    core.ensure_idle()?;
    Ok(())
}

#[cfg(windows)]
#[tokio::test]
async fn default_browser_loopback_handoff() -> Result<()> {
    if std::env::var_os("DH_TEST_DEFAULT_BROWSER").is_none() {
        return Ok(());
    }
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let path = format!("/dh-browser-check/{}?code=A%2FB&check=1", id());
    let url = format!("http://{}{path}", listener.local_addr()?);
    tokio::task::spawn_blocking(move || crate::web::launch(&url, "system")).await??;
    let (mut socket, _) = timeout(Duration::from_secs(12), listener.accept()).await??;
    let mut buf = [0; 4096];
    let n = timeout(Duration::from_secs(3), socket.read(&mut buf)).await??;
    socket
        .write_all(
            b"HTTP/1.1 204 No Content\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        )
        .await?;
    assert!(buf[..n].starts_with(format!("GET {path} HTTP/").as_bytes()));
    Ok(())
}

#[tokio::test]
async fn remote_output_sharing_is_opt_in_and_rechecked_against_live_receipts() -> Result<()> {
    let (_dir, core, link) = fixture(false)?;
    let receipt = crate::artifacts::save(&core, "a", &id(), "结果.html", "本地结果").await?;
    let mut activity = json!({"ok":true,"name":"save_artifact"});
    crate::artifacts::record(&mut activity, &receipt)?;
    crate::store::insert_record(
        &core.conn(),
        "a",
        "test",
        "tool",
        "save_artifact",
        "ok",
        Some(activity),
    )?;
    link.state.lock().unwrap().approved = true;
    link.state.lock().unwrap().account = Some("test".into());
    assert!(link.pair());
    let shared = Sharing::default();
    {
        let mut slot = shared.0.lock().await;
        slot.initialized = true;
        slot.link = Some(link.clone());
    }
    let list = json!({"action":"outputs"});
    let state = json!({"action":"state","sid":"a"});
    assert_eq!(link.call(&list)?, json!([]));
    assert!(!link.call(&state)?.to_string().contains("结果.html"));
    let mut grant = json!({"action":"share_outputs","account":"other","enabled":true});
    assert!(command(&core, &shared, &grant).await.is_err());
    grant["account"] = json!("test");
    command(&core, &shared, &grant).await?;
    let files = link.call(&list)?;
    assert_eq!(files[0]["name"], "结果.html");
    assert!(!files.to_string().contains("sha256"));
    let projected = link.call(&state)?;
    let message = projected["messages"].as_array().unwrap().last().unwrap();
    assert_eq!(message["id"], files[0]["message"]);
    assert_eq!(message["shared_file"], "结果.html");
    assert!(message.get("sha256").is_none());
    assert!(message.get("owner").is_none() && message.get("artifact").is_none());
    let req = json!({"message":files[0]["message"],"path":"ignored"});
    assert_eq!(link.read_output(&req).await?, "本地结果");
    let message_id = files[0]["message"].as_i64().unwrap();
    let first_grant = link.output_grant(&core, message_id)?;
    assert!(link.read_output(&json!({"message":1})).await.is_err());
    grant["enabled"] = json!(false);
    command(&core, &shared, &grant).await?;
    assert!(!link.call(&state)?.to_string().contains("结果.html"));
    assert!(link.read_output(&req).await.is_err());
    grant["enabled"] = json!(true);
    command(&core, &shared, &grant).await?;
    assert_ne!(link.output_grant(&core, message_id)?, first_grant);
    core.conn()
        .execute("UPDATE sessions SET archived=1 WHERE id='a'", [])?;
    assert_eq!(link.call(&list)?, json!([]));
    assert!(link.read_output(&req).await.is_err());
    link.revoke();
    assert!(link.read_output(&req).await.is_err());
    Ok(())
}

#[tokio::test]
async fn shared_documents_reject_changed_content_links_and_invalid_receipts() -> Result<()> {
    use std::fs;
    let (dir, core, _) = fixture(false)?;
    let body = "document";
    let receipt = crate::artifacts::save(&core, "a", &id(), "demo.html", body).await?;
    let mut record = json!({"ok":true,"name":"save_artifact"});
    let public = crate::artifacts::record(&mut record, &receipt)?;
    let digest = field(&record, "sha256")?;
    assert!(!public.contains(digest));
    let home = crate::artifacts::workspace_home(&core)?;
    let path = std::path::Path::new(&home.path).join(crate::artifacts::receipt_path(&record)?);
    let read = |record: &Value| output::read(&home.path, record);
    assert_eq!(read(&record)?, body);
    let mut legacy = record.clone();
    legacy.as_object_mut().unwrap().remove("sha256");
    assert_eq!(read(&legacy)?, body);
    for (key, value) in [
        ("owner", ".."),
        ("artifact", "../other"),
        ("path", "../other.html"),
        ("path", "nested\\other.html"),
        ("path", "file.txt:ads"),
        ("storage", "folder"),
    ] {
        let mut other = record.clone();
        other[key] = json!(value);
        assert!(shared_receipt(&other.to_string()).is_none());
    }
    fs::write(&path, "replaced")?;
    assert!(read(&record).is_err());
    fs::write(&path, body)?;
    let alias = dir.path().join("alias.html");
    fs::hard_link(&path, &alias)?;
    assert!(read(&legacy).is_err());
    fs::remove_file(&path)?;
    match std::os::windows::fs::symlink_file(&alias, &path) {
        Ok(()) => assert!(read(&legacy).is_err()),
        Err(e) if e.raw_os_error() == Some(1314) => (), // Requires Windows developer mode or privilege.
        Err(e) => return Err(e.into()),
    }
    Ok(())
}
