use super::*;

#[test]
fn action_previews_validate_types_and_bound_input() {
    for (action, label, text) in [
        ("inspect", "", ""),
        ("scroll", "", "up"),
        ("click", "报价", ""),
        ("fill", "地区", "西南"),
    ] {
        let summary = describe(&json!({"action":action,"label":label,"text":text})).unwrap();
        if action == "fill" {
            assert!(summary.contains(text) && summary.contains(label));
        }
    }
    for (action, label, text) in [
        ("inspect", "注入", ""),
        ("click", "", ""),
        ("click", "报价\n提交", ""),
        ("scroll", "", "all"),
        ("fill", "备注", "bad\ntext"),
        ("script", "", "1"),
    ] {
        assert!(describe(&json!({"action":action,"label":label,"text":text})).is_err());
    }
    assert!(bounds(&json!({"x":0,"y":0,"width":0,"height":160})).is_err());
    assert!(bounds(&json!({"x":1,"y":10,"width":360,"height":300})).is_ok());
}

// The test host has no DH invoke handler. All browser operations use the
// production dispatch path and a disposable local page, never a user profile.
#[test]
#[ignore = "requires Windows desktop and WebView2; run in a separate test process"]
fn native_page_lifetime_and_actions() {
    let dir = tempfile::tempdir().unwrap();
    let mut context = crate::app_context();
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .any_thread()
        .build(context)
        .unwrap();
    let handle = app.handle().clone();
    tauri::WebviewWindowBuilder::new(
        &handle,
        "main",
        tauri::WebviewUrl::External("about:blank".parse().unwrap()),
    )
    .title("DH · 浏览器隔离测试")
    .data_directory(dir.path().join("test-host"))
    .inner_size(560., 400.)
    .focused(false)
    .build()
    .unwrap();
    let core = Core::new(Some(handle.clone()), dir.path().join("app")).unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    tauri::async_runtime::spawn(async move {
        let result = tokio::time::timeout(Duration::from_secs(50), exercise(&core)).await;
        let _ = tx.send(result);
        handle.exit(0);
    });
    app.run_return(|_, _| {});
    rx.recv_timeout(Duration::from_secs(3))
        .unwrap()
        .unwrap()
        .unwrap();
}

async fn exercise(core: &Core) -> Result<()> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}/", listener.local_addr()?);
    let server = tokio::spawn(async move {
        while let Ok((mut conn, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut input = [0; 4096];
                if conn.read(&mut input).await.is_err() {
                    return;
                }
                let page = r#"<!doctype html><meta charset=utf-8><title>DH fixture</title>
                    <label for="city">城市</label><input id="city">
                    <input type=password aria-label="不可见密码" value="do-not-return">
                    <button onclick="document.querySelector('p').textContent=document.querySelector('input').value">提交测试</button>
                    <p>页面就绪</p><span id="comment">意见</span><textarea aria-labelledby="comment"></textarea>
                    <button>同名按钮</button><button>同名按钮</button>
                    <script>if(window.__TAURI_INTERNALS__)document.body.innerText='unexpected bridge'</script>"#;
                let _=conn.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",page.len(),page).as_bytes()).await;
            });
        }
    });
    let id = crate::store::id();
    let owner = crate::store::id();
    let manual = |op: &str| {
        run(
            core,
            json!({"id":id,"sid":owner,"op":op,"url":url,"x":4,"y":4,"width":490,"height":265}),
            false,
        )
    };
    let current = || run(core, json!({"sid":owner,"op":"active"}), true);
    let action = |tab: &Value, op: &str, label: &str, text: &str| {
        run(
            core,
            json!({"id":id,"sid":owner,"op":op,"page":tab["page"],"url":url,"selector":label,"text":text}),
            true,
        )
    };
    manual("create").await?;
    ensure!(current().await.is_err(), "hidden page was exposed");
    manual("show").await?;
    let ready = || async {
        for _ in 0..90 {
            if let Ok(tab) = current().await {
                if let Ok(data) = action(&tab, "inspect", "", "").await {
                    if data["title"] == "DH fixture" {
                        return Ok::<_, anyhow::Error>((tab, data));
                    }
                }
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        bail!("本地测试页面未就绪：{:?}", current().await)
    };
    let (tab, data) = ready().await?;
    ensure!(
        data.to_string().contains("页面就绪")
            && !data.to_string().contains("密码")
            && !data.to_string().contains("do-not-return"),
        "未正确隔离表单：{data}"
    );
    ensure!(
        run(core, json!({"op":"active","sid":"unrelated"}), true)
            .await
            .is_err(),
        "跨会话网页访问"
    );
    ensure!(manual("click").await.is_err(), "手动接口不应执行脚本");
    ensure!(
        action(&tab, "fill", "不可见密码", "x").await.is_err(),
        "错误填入密码框"
    );
    ensure!(
        action(&tab, "click", "同名按钮", "").await.is_err(),
        "不应点击同名按钮"
    );
    action(&tab, "fill", "意见", "欢迎").await?;
    action(&tab, "fill", "城市", "厦门").await?;
    action(&tab, "click", "提交测试", "").await?;
    let shot = manual("screenshot").await?;
    ensure!(
        field(&shot, "jpeg")?.starts_with("/9j/") && field(&shot, "jpeg")?.len() > 500,
        "无效截图"
    );
    manual("hide").await?;
    ensure!(
        action(&tab, "inspect", "", "").await.is_err(),
        "隐藏网页不应允许操作"
    );
    manual("show").await?;
    let restored = current().await?;
    ensure!(
        action(&tab, "click", "提交测试", "").await.is_err(),
        "切回网页后仍接受隐藏前的授权"
    );
    ensure!(
        action(&restored, "inspect", "", "")
            .await?
            .to_string()
            .contains("厦门"),
        "切换时丢失网页状态"
    );
    manual("reload").await?;
    for _ in 0..50 {
        if current().await.is_ok_and(|v| v["page"] != restored["page"]) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    ensure!(
        action(&restored, "click", "提交测试", "").await.is_err(),
        "刷新后仍接受旧授权"
    );
    manual("close").await?;
    ensure!(current().await.is_err(), "关闭标签后仍可访问");
    server.abort();
    Ok(())
}
