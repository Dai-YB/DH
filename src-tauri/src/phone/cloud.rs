use super::*;
#[cfg(not(dh_phone))]
pub fn start(_: Arc<Link>, _: Option<binding::Binding>) -> Result<()> {
    anyhow::bail!("请使用包含手机连接组件的版本")
}

#[cfg(dh_phone)]
pub fn start(link: Arc<Link>, saved: Option<binding::Binding>) -> Result<()> {
    tokio::spawn(async move {
        if run(&link, saved).await.is_err() && !link.cancel.is_cancelled() {
            link.state
                .lock()
                .unwrap()
                .error
                .get_or_insert_with(|| "官方云连接失败，请检查网络、账号授权和设备额度。".into());
        }
        link.revoke();
    });
    Ok(())
}

#[cfg(dh_phone)]
fn extract() -> Result<tempfile::TempDir> {
    use std::io::Read;
    let dir = tempfile::Builder::new().prefix("dh-phone-").tempdir()?;
    let bytes = include_bytes!(concat!(env!("OUT_DIR"), "/node-24.18.0.gz"));
    let mut decoder = flate2::read::GzDecoder::new(&bytes[..]);
    let mut file = std::fs::File::create_new(dir.path().join("node.exe"))?;
    std::io::copy(&mut decoder.by_ref(), &mut file)?;
    std::fs::write(
        dir.path().join("cloud.mjs"),
        include_bytes!(concat!(env!("OUT_DIR"), "/cloud.mjs")),
    )?;
    Ok(dir)
}

#[cfg(dh_phone)]
async fn run(link: &Arc<Link>, saved: Option<binding::Binding>) -> Result<()> {
    use std::process::Stdio;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    // Device credentials travel over private pipes, never argv, WebView, logs or preferences.
    let dir = tokio::task::spawn_blocking(extract).await??;
    if link.cancel.is_cancelled() {
        return Ok(());
    }
    let mut child = tokio::process::Command::new(dir.path().join("node.exe"))
        .current_dir(dir.path())
        .env_clear()
        .env(
            "SystemRoot",
            std::env::var_os("SystemRoot").context("Windows 目录不可用")?,
        )
        .env("WS_NO_BUFFER_UTIL", "1")
        .env("WS_NO_UTF_8_VALIDATE", "1")
        .args(["--no-addons", "--no-global-search-paths", "cloud.mjs"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(0x08000000)
        .kill_on_drop(true)
        .spawn()?;
    let mut input = child.stdin.take().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let mut owner = None;
    let binding = saved.map(|b| json!({"user":b.user,"id":b.id,"secret":b.secret}));
    let start = json!({"type":"start","binding":binding,"remember":link.remember});
    input.write_all(format!("{start}\n").as_bytes()).await?;
    drop(start);
    drop(binding);
    loop {
        let line = tokio::select! {
            biased;
            _=link.cancel.cancelled()=>{
                let _=input.write_all(b"{\"type\":\"stop\"}\n").await;
                break
            },
            _=link.approval.notified()=>{
                input.write_all(b"{\"type\":\"approve\"}\n").await?;
                continue
            }
            line=lines.next_line()=>line?.context("连接已结束")?,
        };
        ensure!(line.len() <= 65536, "消息过大");
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        match message["type"].as_str() {
            Some("login") => {
                let url = official_url(field(&message, "url")?)?;
                let mut s = link.state.lock().unwrap();
                s.url = Some(url.to_string());
                s.code = message["code"].as_str().map(|v| short(v, 32));
                s.expires = Some(
                    Instant::now()
                        + Duration::from_secs(message["seconds"].as_u64().unwrap_or(600).min(600)),
                );
            }
            Some("account") => {
                owner = Some(field(&message, "user")?.to_owned());
                let mut s = link.state.lock().unwrap();
                s.url = None;
                s.code = None;
                s.account = Some(short(field(&message, "account")?, 240));
            }
            Some("binding") => {
                let b = &message["binding"];
                let user = owner.take().context("账号未确认")?;
                ensure!(
                    Some(user.as_str()) == b["user"].as_str(),
                    "设备所属账号不一致"
                );
                let record = binding::Binding {
                    user,
                    control: link.control,
                    account: link
                        .state
                        .lock()
                        .unwrap()
                        .account
                        .clone()
                        .context("账号未确认")?,
                    id: uuid::Uuid::parse_str(field(b, "id")?)?,
                    secret: field(b, "secret")?.into(),
                };
                let l = link.clone();
                let ok = tokio::task::spawn_blocking(move || binding::save(&l, &record))
                    .await?
                    .is_ok();
                {
                    let mut s = link.state.lock().unwrap();
                    s.remembered = ok;
                    if !ok {
                        s.error = Some("无法保存设备凭据，请关闭自动重连后重新登录。".into());
                    }
                }
                let reply = json!({"type":"saved","ok":ok});
                input.write_all(format!("{reply}\n").as_bytes()).await?;
            }
            Some("reconnecting") => {
                {
                    let mut s = link.state.lock().unwrap();
                    ensure!(s.approved, "账号未确认");
                    s.error = Some(stage_error(&message).into());
                    s.paired = false;
                    s.reconnecting = true;
                    s.expires = None;
                }
                link.notify();
            }
            Some("revoked") => {
                link.state.lock().unwrap().error = Some("设备授权已失效，请重新登录。".into());
                if let Some(c) = link.core.upgrade() {
                    let l = link.clone();
                    tokio::task::spawn_blocking(move || binding::forget_if_active(&c, &l))
                        .await??;
                }
                break;
            }
            Some("online") => {
                let approved = link.state.lock().unwrap().approved;
                ensure!(approved && link.pair(), "账号未确认");
            }
            Some("call") => {
                let args = &message["args"];
                let value = if args["action"] == "list" {
                    link.dispatch(args, true)
                } else if args["action"] == "read_output" {
                    link.read_output(args).await
                } else {
                    link.call(args)
                }
                .ok();
                let reply =
                    json!({"type":"reply","ref":message["ref"],"ok":value.is_some(),"value":value});
                input.write_all(format!("{reply}\n").as_bytes()).await?;
            }
            Some("error") => {
                link.state
                    .lock()
                    .unwrap()
                    .error
                    .get_or_insert_with(|| stage_error(&message).into());
                anyhow::bail!("连接失败")
            }
            _ => {}
        }
    }
    drop(input);
    if tokio::time::timeout(Duration::from_secs(5), child.wait())
        .await
        .is_err()
    {
        let _ = child.kill().await;
    }
    Ok(())
}

// Never pass through provider errors, URLs or device credentials to the UI.
#[cfg(dh_phone)]
fn stage_error(message: &Value) -> &'static str {
    match message["stage"].as_str() {
        Some("login") => "无法获取登录链接，请检查官方云网络连接。",
        Some("account") => "登录未完成或授权已过期，请重新登录。",
        Some("register") => "设备注册失败，请检查账号授权和设备额度。",
        Some("token") => "暂时无法获取设备连接凭据。",
        Some("router") => "官方云设备通道连接中断。",
        Some("presence") => "设备在线状态上报中断。",
        Some("list") => "暂时无法读取本机会话列表。",
        Some("binding") => "无法保存设备授权，请检查 Windows 凭据管理器。",
        _ => "官方云连接失败，请检查网络和账号授权。",
    }
}
