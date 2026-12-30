use super::*;

async fn request(server: &TcpListener) -> (TcpStream, String, Value) {
    timeout(Duration::from_secs(6), async {
        let (mut sock, _) = server.accept().await.unwrap();
        let mut bytes = Vec::new();
        loop {
            assert!(sock.read_buf(&mut bytes).await.unwrap() > 0);
            if let Some(end) = bytes.windows(4).position(|s| s == b"\r\n\r\n") {
                let headers = String::from_utf8_lossy(&bytes[..end]).to_string();
                if headers.starts_with("GET ") {
                    return (sock, headers, Value::Null);
                }
                if let Ok(body) = serde_json::from_slice(&bytes[end + 4..]) {
                    return (sock, headers, body);
                }
            }
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn magpie_detection_checks_identity_then_reads_one_anonymous_catalog() {
    for case in ["other", "key", "slow", "empty"] {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let detect = provider::magpie::detect_at(server.local_addr().unwrap().port());
        let handle = async {
            let (socket, h, _) = request(&server).await;
            assert!(h.starts_with("GET /api/hello HTTP") && !h.contains("authorization:"));
            if case == "other" {
                respond(socket, "200 OK", json!({"name":"other"})).await;
                return;
            }
            respond(socket, "200 OK", json!({"name":"magpie","version":"test"})).await;
            let (socket, h, _) = request(&server).await;
            assert!(
                h.starts_with("GET /v1/models?kind=chat HTTP") && !h.contains("authorization:")
            );
            match case {
                "key" => respond(socket, "401 Unauthorized", json!({})).await,
                "empty" => respond(socket, "200 OK", json!({"data":[]})).await,
                _ => {
                    sleep(Duration::from_millis(400)).await;
                    respond(
                        socket,
                        "200 OK",
                        json!({"data":[{"id":"group/daily"},{"id":"models/flash"}]}),
                    )
                    .await;
                }
            }
        };
        let (result, ()) = tokio::join!(detect, handle);
        let value = result.unwrap();
        assert_eq!(value["found"], case != "other");
        if case != "other" {
            assert_eq!(value["requires_key"], case == "key");
        }
        if case == "slow" {
            assert_eq!(value["models"], json!(["group/daily", "models/flash"]));
        }
    }
}

fn expect_ua(headers: &str, expected: &str) {
    let ua: Vec<_> = headers
        .lines()
        .filter_map(|h| h.strip_prefix("user-agent: "))
        .collect();
    assert_eq!(ua, [expected]);
}

#[cfg(windows)]
#[tokio::test]
async fn command_activity_is_visible_during_approval_and_redacted_in_history() {
    let t = Fixture::new().await;
    t.core.submit(&t.item("trace")).unwrap();
    let (socket, _) = t.next().await;
    let call = json!({"id":"x","function":{"name":"shell","arguments":json!({"command":"Write-Output 42 # api_key=test-placeholder"}).to_string()}});
    respond(
        socket,
        "200 OK",
        json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[call]}}]}),
    )
    .await;
    t.wait_for(|| t.core.live("s")["requests"][0]["id"].is_string())
        .await;
    let live = t.core.live("s");
    let preview = live["command"].as_str().unwrap();
    assert!(preview.starts_with("Write-Output 42") && !preview.contains("test-placeholder"));
    t.core
        .answer(
            "s",
            live["requests"][0]["id"].as_str().unwrap(),
            true,
            Value::Null,
        )
        .unwrap();
    let (socket, _) = t.next().await;
    assert!(t.core.live("s")["command"].is_null());
    answer(socket, "done").await;
    t.finish().await;
    let items = t.items();
    assert_eq!(items[1]["activity"]["command"], preview);
    assert!(!items.to_string().contains("test-placeholder"));
    assert_eq!(items[1]["activity"]["ok"], true);
}

#[tokio::test]
async fn probe_matches_streaming_transport_and_stops_on_authorization_errors() {
    let t = Fixture::new().await;
    let mut m = settings(&t.core.conn()).unwrap().models.remove(0);
    m.protocol = "responses".into();
    m.stream = true;
    let probe = handle(t.core.clone(), "probe", json!({"model":m,"key":"dummy"}));
    let server = async {
        let (socket, h, b) = request(&t.server).await;
        assert!(
            h.starts_with("POST /v1/responses HTTP") && h.contains("accept: text/event-stream")
        );
        assert_eq!(b["stream"], true);
        respond(
            socket,
            "403 Forbidden",
            json!({"error":{"code":"model_not_allowed","message":"dummy"}}),
        )
        .await;
    };
    let (result, ()) = tokio::join!(probe, server);
    let e = result.unwrap_err().to_string();
    assert!(e.contains("403") && e.contains("未获此模型授权") && !e.contains("dummy"));
}

#[tokio::test]
async fn magpie_catalog_and_routing_group_keep_ids_across_tool_calls() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    let m = &mut cfg.models[0];
    m.connector = "magpie".into();
    m.model = "group/daily".into();
    m.stream = true;
    cfg.prefs.templates.default = "codex".into();
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let list = handle(
        t.core.clone(),
        "models",
        json!({"model":cfg.models[0],"key":"dummy-gateway"}),
    );
    let server = async {
        let (socket, h, _) = request(&t.server).await;
        assert!(
            h.starts_with("GET /v1/models?kind=chat HTTP")
                && h.contains("authorization: Bearer dummy-gateway")
        );
        assert!(h.contains("user-agent: DH/") && !h.contains("x-magpie-session:"));
        respond(socket,"200 OK",json!({"data":[{"id":"models/one"},{"id":"group/daily","context_length":128000,"max_output_tokens":2048},{"id":"group/daily"}]})).await;
    };
    let (result, ()) = tokio::join!(list, server);
    let result = result.unwrap();
    assert_eq!(result["models"], json!(["models/one", "group/daily"]));
    assert_eq!(result["metadata"]["group/daily"]["output"], 2048);
    let session = |h: &str| {
        h.lines()
            .find_map(|s| s.strip_prefix("x-magpie-session: "))
            .unwrap()
            .to_string()
    };
    t.core.submit(&t.item("private-job")).unwrap();
    let (socket, h, b) = request(&t.server).await;
    assert!(
        h.starts_with("POST /v1/chat/completions HTTP")
            && !h.contains("authorization:")
            && !h.contains("private-job")
    );
    let first = session(&h);
    uuid::Uuid::parse_str(&first).unwrap();
    assert_eq!(b["model"], "group/daily");
    let call = json!({"id":"x","function":{"name":"list_files","arguments":"{\"path\":\"\"}"}});
    respond(
        socket,
        "200 OK",
        json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[call]}}]}),
    )
    .await;
    let (mut socket, h, b) = request(&t.server).await;
    assert_eq!(session(&h), first);
    assert_eq!(b["model"], "group/daily");
    assert_eq!(
        b["messages"].as_array().unwrap().last().unwrap()["role"],
        "tool"
    );
    let event = json!({"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]});
    socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nX-Magpie-Model: studio/code\r\nConnection: close\r\n\r\ndata: {event}\n\ndata: [DONE]\n\n").as_bytes()).await.unwrap();
    drop(socket);
    t.finish().await;
    let items = t.items();
    let last = items.as_array().unwrap().last().unwrap();
    assert_eq!(last["activity"]["member"], "studio/code");
    assert_eq!(last["activity"]["requests"], 2);
    assert_eq!(last["activity"]["target"], "group/daily");
    assert_eq!(last["body"], "done");
    t.core.submit(&t.item("another")).unwrap();
    let (socket, h, _) = request(&t.server).await;
    assert_ne!(session(&h), first);
    respond(socket, "503 Unavailable", json!({})).await;
    t.finish().await;
    assert_eq!(
        t.items().as_array().unwrap().last().unwrap()["kind"],
        "error"
    );
}

#[tokio::test]
async fn magpie_reconnects_before_delivery_but_does_not_replay_forbidden_requests() {
    let mut t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.models[0].connector = "magpie".into();
    cfg.prefs.retries = 2;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let addr = t.server.local_addr().unwrap();
    // Keep a spare listener while taking the configured gateway offline.
    t.server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    t.core.submit(&t.item("offline")).unwrap();
    t.wait_for(|| {
        t.core.live("s")["phase"]
            .as_str()
            .is_some_and(|p| p.contains("重试 1/2"))
    })
    .await;
    t.server = TcpListener::bind(addr).await.unwrap();
    let (socket, _) = t.next().await;
    assert_eq!(t.core.live("s")["phase"], "正在重连 · 1/2");
    answer(socket, "online").await;
    t.finish().await;
    assert_eq!(t.items()[1]["body"], "online");
    assert_eq!(t.items()[1]["activity"]["retries"], 1);

    t.core.submit(&t.item("forbidden")).unwrap();
    let (socket, _) = t.next().await;
    respond(socket, "403 Forbidden", json!({"error":{}})).await;
    t.finish().await;
    let items = t.items();
    assert!(items[3]["body"].as_str().unwrap().contains("HTTP 403"));
    assert_eq!(items[3]["activity"]["requests"], 1);
    assert_eq!(items[3]["activity"]["retries"], 0);
}

#[test]
fn magpie_requires_explicit_remote_credentials_and_does_not_guess_member() {
    let m = Model {
        connector: "magpie".into(),
        protocol: "chat".into(),
        url: "https://example.invalid/v1".into(),
        ..Default::default()
    };
    assert!(provider::magpie::check(&m, false).is_err());
    assert!(!provider::magpie::check(&m, true).unwrap());
    let mut headers = reqwest::header::HeaderMap::new();
    assert!(provider::magpie::member(&headers, "secret").is_none());
    headers.insert("x-magpie-model", "provider/secret".parse().unwrap());
    assert!(provider::magpie::member(&headers, "secret").is_none());
}

#[tokio::test]
async fn every_preset_uses_its_exact_ua_for_discovery_and_probe() {
    let t = Fixture::new().await;
    let mut model = settings(&t.core.conn()).unwrap().models.remove(0);
    for preset in templates::presets() {
        assert_eq!(preset.ua.contains("DH/"), preset.id == "dh");
        model.template = preset.id;
        for cmd in ["models", "probe"] {
            let task = handle(t.core.clone(), cmd, json!({"model":model,"key":"dummy"}));
            let server = async {
                let (socket, headers, _) = request(&t.server).await;
                expect_ua(&headers, &preset.ua);
                if cmd == "models" {
                    respond(socket, "200 OK", json!({"data":[{"id":"sample"}]})).await;
                } else {
                    answer(socket, "ok").await;
                }
            };
            let (result, ()) = tokio::join!(task, server);
            result.unwrap();
        }
    }
}

#[tokio::test]
async fn routed_model_does_not_leak_its_profile_to_summary_or_tool_continuation() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.models[0].template = "codex".into();
    let mut child = cfg.models[0].clone();
    child.id = id();
    child.model = "other".into();
    child.model_template = "claude-vscode".into();
    cfg.routes.insert("general".into(), child.id.clone());
    cfg.models.push(child);
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let parent = "Codex-CLI-compatible/0.180.0";
    t.seed(80);
    let compact = t.core.compact("s");
    let server = async {
        let (socket, headers, _) = request(&t.server).await;
        expect_ua(&headers, parent);
        answer(socket, "summary").await;
    };
    let (result, ()) = tokio::join!(compact, server);
    result.unwrap();
    t.core.submit(&t.item("routed")).unwrap();
    let (socket, headers, _) = request(&t.server).await;
    expect_ua(&headers, parent);
    let tool = json!({"id":"tool-1","function":{"name":"delegate","arguments":json!({"role":"general","prompt":"local test"}).to_string()}});
    respond(
        socket,
        "200 OK",
        json!({"choices":[{"message":{"tool_calls":[tool]},"finish_reason":"tool_calls"}]}),
    )
    .await;
    let (socket, headers, body) = request(&t.server).await;
    expect_ua(&headers, "Claude-Code-VSCode-compatible/2.1.358");
    assert_eq!(body["model"], "other");
    answer(socket, "subtask result").await;
    let (socket, headers, body) = request(&t.server).await;
    expect_ua(&headers, parent);
    assert!(body["messages"].to_string().contains("subtask result"));
    answer(socket, "done").await;
    t.finish().await;
    let stats = handle(t.core.clone(), "usage", json!({})).await.unwrap();
    assert_eq!(stats["days"][0]["requests"], 4);
    assert_eq!(stats["days"][0]["reported"], 0);
}

#[tokio::test]
async fn streaming_has_packet_idle_timeout_not_total_request_deadline() {
    let t = Fixture::new().await;
    let model = settings(&t.core.conn()).unwrap().models.remove(0);
    let http = t.core.http.clone();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let task = tokio::spawn(async move {
        provider::request(
            &http,
            &model,
            "",
            "",
            &mut vec![json!({"role":"user","content":"hello"})],
            &[],
            |event| {
                if let provider::Output::Text(delta) = event {
                    tx.send(delta.to_owned()).unwrap();
                }
            },
        )
        .await
    });
    let (mut socket, _) = t.next().await;
    socket
        .write_all(
            b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
        )
        .await
        .unwrap();
    let chunk = b"data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n";
    socket.write_all(chunk).await.unwrap();
    assert_eq!(rx.recv().await.as_deref(), Some("a"));
    // Advance only this test runtime, avoiding wall-clock sleeps. Keep polling
    // while waiting for socket readiness to avoid Tokio's automatic time jump.
    tokio::time::pause();
    for _ in 0..5 {
        tokio::time::advance(Duration::from_secs(50)).await;
        socket.write_all(b": keep-alive\n\n").await.unwrap();
        for _ in 0..64 {
            tokio::task::yield_now().await;
        }
        tokio::time::advance(Duration::from_secs(50)).await;
        socket.write_all(chunk).await.unwrap();
        for _ in 0..2000 {
            if !rx.is_empty() || task.is_finished() {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert_eq!(rx.try_recv().as_deref(), Ok("a"));
    }
    tokio::time::resume();
    socket.write_all(b"data: [DONE]\n\n").await.unwrap();
    assert_eq!(task.await.unwrap().unwrap().text, "aaaaaa");
}

#[tokio::test]
async fn template_overrides_and_usage_trailer_reach_actual_chat() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.prefs.templates.default = "codex".into();
    cfg.models[0].template = "gemini".into();
    cfg.models[0].model_template = "claude".into();
    cfg.models[0].stream = true;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    t.core.submit(&t.item("first")).unwrap();
    let (mut sock, headers, body) = request(&t.server).await;
    assert_eq!(
        headers
            .lines()
            .filter(|h| h.starts_with("user-agent:"))
            .collect::<Vec<_>>(),
        ["user-agent: Claude-Code-compatible/2.1.358"]
    );
    assert!(body["parallel_tool_calls"].is_null());
    assert_eq!(body["stream_options"]["include_usage"], true);
    let delta = json!({"choices":[{"delta":{"content":"正文"},"finish_reason":"stop"}],"usage":{"total_tokens":500}});
    let trailer = json!({"choices":[],"usage":{"prompt_tokens":420,"completion_tokens":80}});
    let cache = json!({"choices":[],"usage":{"prompt_tokens_details":{"cached_tokens":300}}});
    sock.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {delta}\n\ndata: {trailer}\n\ndata: {cache}\n\ndata: [DONE]\n\n").as_bytes()).await.unwrap();
    drop(sock);
    t.finish().await;
    t.core.submit(&t.item("second")).unwrap();
    let (socket, _, _) = request(&t.server).await;
    respond(
        socket,
        "400 Bad Request",
        json!({"error":{"param":"stream_options"}}),
    )
    .await;
    let (socket, headers, body) = request(&t.server).await;
    assert!(headers.contains("user-agent: Claude-Code-compatible/2.1.358"));
    assert!(body["stream_options"].is_null());
    answer(socket, "accepted").await;
    t.finish().await;
    let summary = handle(t.core.clone(), "usage", json!({})).await.unwrap();
    assert_eq!(summary["days"][0]["requests"], 2);
    assert_eq!(summary["days"][0]["reported"], 1);
    assert_eq!(summary["days"][0]["tokens"], 500);
    assert_eq!(
        summary["cache"],
        json!({"hits":300,"input":420,"reports":1})
    );
    assert_eq!(summary["models"][0]["model"], "sample");
    assert!(!summary.to_string().contains("正文"));
}

#[tokio::test]
async fn share_and_turn_window_stay_in_one_conversation() {
    let t = Fixture::new().await;
    t.seed(4);
    let db = t.core.conn();
    for (role, body) in [
        ("assistant", "ok 🌱"),
        ("tool", "excluded-output"),
        ("error", "excluded-error"),
        ("user", "api_key=excluded-key"),
    ] {
        store::insert(&db, "s", "task-not-shared", role, "private-label", body).unwrap();
    }
    store::insert(&db, "s", "test", "progress", "进度", "公开进度").unwrap();
    store::insert(&db, "s", "test", "progress", "待写入", "excluded-draft").unwrap();
    let share = history_export::share(&db, "s", i64::MAX, None).unwrap();
    let text = share.to_string();
    assert!(text.contains("ok 🌱") && text.contains("敏感字段已隐藏"));
    assert!(
        !text.contains("excluded-")
            && !text.contains("task-not-shared")
            && !text.contains("private-label")
    );
    for i in 0..220 {
        store::insert(&db, "s", "test", "user", "", &i.to_string()).unwrap();
    }
    let turns = history_export::turns(&db, "s", i64::MAX).unwrap();
    assert_eq!(turns.as_array().unwrap().len(), 223);
    let from = turns[1]["id"].as_i64().unwrap();
    let result = store::window(&db, "s", from, true).unwrap();
    assert_eq!(result["items"][0]["body"], "最近输入");
    assert_eq!(result["items"].as_array().unwrap().len(), 32);
    assert_eq!(result["more"], true);
    assert_eq!(
        store::window(&db, "other", from, true).unwrap()["items"],
        json!([])
    );
    let full = history_export::share(&db, "s", i64::MAX, None).unwrap();
    let md = full["text"].as_str().unwrap();
    assert!(md.contains("最近输入") && md.contains("公开进度") && md.ends_with("219"));
    assert!(!md.contains("excluded-"));
    assert_eq!(
        full["count"].as_u64(),
        Some(share["count"].as_u64().unwrap() + 220)
    );
    store::insert(&db, "s", "test", "user", "", "after preview").unwrap();
    let mut file = Vec::new();
    history_export::share(&db, "s", full["last"].as_i64().unwrap(), Some(&mut file)).unwrap();
    assert_eq!(file, md.as_bytes());
}

#[test]
fn versioned_endpoints_preserve_gateway_prefixes() {
    for (protocol, raw, exact, expected) in [
        ("responses", "", false, "/v1"),
        ("chat", "/v1/chat/completions/", false, "/v1"),
        ("responses", "/api/v1/responses", false, "/api/v1"),
        ("chat", "/proxy", false, "/proxy"),
        ("anthropic", "/v1/messages", false, "/v1"),
        ("gemini", "/", false, "/v1beta"),
        ("chat", "/", true, "/v1"),
        ("chat", "/proxy", true, "/proxy"),
        ("responses", "/v1/models", false, "/v1"),
    ] {
        let m = Model {
            url: format!("https://gateway.example{raw}"),
            protocol: protocol.into(),
            exact_url: exact,
            ..Default::default()
        };
        assert_eq!(
            provider::base(&m).unwrap(),
            format!("https://gateway.example{expected}")
        );
    }
    assert!(provider::clean_key("bad\nheader").is_err());
}

#[tokio::test]
async fn discover_and_probe_use_the_same_auth_without_requiring_tools() {
    let t = Fixture::new().await;
    for (protocol, list, path, header, answer) in [
        (
            "responses",
            "/v1/models",
            "/v1/responses",
            "authorization: Bearer dummy",
            json!({"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"OK"}]}]}),
        ),
        (
            "chat",
            "/v1/models",
            "/v1/chat/completions",
            "authorization: Bearer dummy",
            json!({"choices":[{"message":{"content":"OK"},"finish_reason":"stop"}]}),
        ),
        (
            "anthropic",
            "/v1/models",
            "/v1/messages",
            "x-api-key: dummy",
            json!({"type":"message","content":[{"type":"text","text":"OK"}]}),
        ),
        (
            "gemini",
            "/v1beta/models",
            "/v1beta/models/sample:generateContent",
            "x-goog-api-key: dummy",
            json!({"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"OK"}]}}]}),
        ),
    ] {
        let mut m = settings(&t.core.conn()).unwrap().models.remove(0);
        m.url = format!("http://{}/", t.server.local_addr().unwrap());
        m.protocol = protocol.into();
        m.stream = false;
        let payload = json!({"model":m,"key":" Bearer dummy  "});
        let task = handle(t.core.clone(), "models", payload.clone());
        let server = async {
            let (socket, headers, _) = request(&t.server).await;
            assert!(headers.starts_with(&format!("GET {list} HTTP")) && headers.contains(header));
            assert!(headers.contains("accept: application/json"));
            assert!(
                headers.contains(concat!("user-agent: DH/", env!("CARGO_PKG_VERSION")))
                    && !headers.contains("cookie:")
            );
            assert_eq!(
                headers.contains("x-client-request-id:"),
                matches!(protocol, "chat" | "responses")
            );
            respond(
                socket,
                "200 OK",
                json!({"data":[{"id":"sample"},"sample",{"name":"models/other"}]}),
            )
            .await;
        };
        let (result, ()) = tokio::join!(task, server);
        assert_eq!(result.unwrap()["models"], json!(["sample", "other"]));
        let task = handle(t.core.clone(), "probe", payload);
        let server = async {
            let (socket, headers, body) = request(&t.server).await;
            assert!(headers.starts_with(&format!("POST {path} HTTP")) && headers.contains(header));
            assert!(
                headers.contains("content-type: application/json")
                    && headers.contains("accept: application/json")
            );
            assert!(
                headers.contains(concat!("user-agent: DH/", env!("CARGO_PKG_VERSION")))
                    && !headers.contains("cookie:")
            );
            assert_eq!(
                headers.contains("anthropic-version:"),
                protocol == "anthropic"
            );
            if protocol == "responses" {
                assert_eq!(body["store"], false);
            }
            assert!(body.get("tools").is_none());
            respond(socket, "200 OK", answer).await;
        };
        let (result, ()) = tokio::join!(task, server);
        assert!(result.unwrap().as_str().unwrap().contains("对话连接成功"));
    }
}

#[tokio::test]
async fn responses_stream_personalization_and_tool_continuation_stay_scoped() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.models[0].protocol = "responses".into();
    cfg.models[0].stream = true;
    cfg.extensions.push(store::Extension {
        id: id(),
        name: "oldskill".into(),
        project: String::new(),
        kind: "skill".into(),
        body: "should-not-enable".into(),
        enabled: true,
    });
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    t.core
        .personalization(Some((None, "personal marker")))
        .await
        .unwrap();
    std::fs::write(t.root.path().join("fixture.txt"), "read result").unwrap();
    let mut job = t.item("local-turn-id");
    job["body"] = json!("请参考记录\n> /oldskill hello\n请读文件");
    t.core.submit(&job).unwrap();
    let (mut sock, headers, first) = request(&t.server).await;
    assert!(headers.starts_with("POST /v1/responses HTTP"));
    assert!(
        headers.contains("accept: text/event-stream, application/json")
            && headers.contains("cache-control: no-cache")
    );
    assert!(
        !headers.contains("local-turn-id")
            && headers.contains(concat!("user-agent: DH/", env!("CARGO_PKG_VERSION")))
    );
    let request_id = |h: &str| {
        h.lines()
            .find(|s| s.starts_with("x-client-request-id:"))
            .unwrap()
            .to_owned()
    };
    assert_eq!(first["store"], false);
    assert!(first["instructions"]
        .as_str()
        .unwrap()
        .contains("personal marker"));
    assert!(!first.to_string().contains("should-not-enable"));
    t.core
        .personalization(Some((Some("personal marker"), "changed")))
        .await
        .unwrap();
    let item = json!({"type":"function_call","call_id":"c1","name":"read_file","arguments":json!({"path":"fixture.txt"}).to_string()});
    let event =
        json!({"type":"response.completed","response":{"status":"completed","output":[item]}});
    sock.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {event}\n\n").as_bytes()).await.unwrap();
    drop(sock);
    let (socket, headers2, second) = request(&t.server).await;
    assert_ne!(request_id(&headers), request_id(&headers2));
    assert_eq!(first["instructions"], second["instructions"]);
    let output = second["input"].as_array().unwrap().last().unwrap();
    assert_eq!(output["type"], "function_call_output");
    assert_eq!(output["call_id"], "c1");
    assert_eq!(output["output"], "read result");
    respond(
        socket,
        "200 OK",
        json!({"status":"completed","output_text":"done"}),
    )
    .await;
    t.finish().await;
    let log = handle(
        t.core.clone(),
        "history_export",
        json!({"lookup":"local-turn-id"}),
    )
    .await
    .unwrap();
    assert!(log["text"].as_str().unwrap().contains("read result"));
    assert!(!log.to_string().contains("personal marker"));
    assert_eq!(
        handle(t.core.clone(), "latest_job", json!({"sid":"s"}))
            .await
            .unwrap(),
        "local-turn-id"
    );
}

#[tokio::test]
async fn forbidden_diagnostics_never_echo_provider_body_or_key() {
    let t = Fixture::new().await;
    for cmd in ["models", "probe"] {
        let payload =
            json!({"model":settings(&t.core.conn()).unwrap().models[0],"key":"fictional-test-key"});
        let server = async {
            let (socket, _, _) = request(&t.server).await;
            respond(
                socket,
                "403 Forbidden",
                json!({"error":{"message":"fictional-test-key"}}),
            )
            .await;
        };
        let (result, ()) = tokio::join!(handle(t.core.clone(), cmd, payload), server);
        let error = format!("{:#}", result.unwrap_err());
        assert!(error.contains("403") && !error.contains("fictional-test-key"));
        assert!(error.contains(if cmd == "models" {
            "GET /v1/models"
        } else {
            "POST /v1/chat/completions"
        }));
    }
}

#[cfg(windows)]
#[tokio::test]
async fn shared_windows_credential_survives_model_changes_and_authenticates_chat() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    let group = cfg.models[0].id.clone();
    let mut second = cfg.models[0].clone();
    second.id = id();
    second.provider = group.clone();
    second.model = "second".into();
    cfg.models.push(second);
    let marker = id();
    let saved = configure(&t.core, &json!({"settings":cfg, "keys":{(group):marker}})).unwrap();
    struct Remove(keyring::Entry);
    impl Drop for Remove {
        fn drop(&mut self) {
            let _ = self.0.delete_credential();
        }
    }
    let mut cfg = settings(&t.core.conn()).unwrap();
    let cleanup = Remove(provider::entry(&cfg.models[0]).unwrap());
    assert!(!saved.to_string().contains(&marker));
    assert_eq!(cfg.models[0].provider_id(), cfg.models[1].provider_id());
    let mut changed = cfg.models[1].clone();
    changed.url = "https://elsewhere.example".into();
    assert!(read_secret(&cfg, &changed, "").is_err());
    cfg.models.remove(0);
    cfg.default = cfg.models[0].id.clone();
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let server = async {
        let (socket, headers, _) = request(&t.server).await;
        assert!(headers.contains(&format!("authorization: Bearer {marker}")));
        respond(socket, "200 OK", json!({"models":["second"]})).await;
    };
    let (result, ()) = tokio::join!(
        handle(
            t.core.clone(),
            "models",
            json!({"model":cfg.models[0],"key":""})
        ),
        server
    );
    result.unwrap();
    let mut job = t.item("one");
    job["model"] = json!(cfg.default);
    job["effort"] = json!("high");
    t.core.submit(&job).unwrap();
    let (socket, headers, body) = request(&t.server).await;
    assert!(headers.contains(&format!("authorization: Bearer {marker}")));
    assert_eq!(body["model"], "second");
    assert_eq!(body["reasoning_effort"], "high");
    assert!(!body.to_string().contains(&marker));
    answer(socket, "OK").await;
    t.finish().await;
    assert!(!t.items().to_string().contains(&marker));
    configure(&t.core, &json!({"settings":{}})).unwrap();
    assert!(matches!(
        cleanup.0.get_password(),
        Err(keyring::Error::NoEntry)
    ));
}

#[tokio::test]
async fn edited_turn_branches_without_future_messages_or_stale_summary() {
    let t = Fixture::new().await;
    t.seed(1);
    let original = t.items();
    let cutoff = original[1]["id"].as_i64().unwrap();
    t.core
        .conn()
        .execute(
            "UPDATE sessions SET summary='prior',cutoff=? WHERE id='s'",
            [cutoff],
        )
        .unwrap();
    for (row, target) in [(0, "first"), (2, "second")] {
        let mut edit = t.item(target);
        edit["sid"] = json!(target);
        edit["before"] = original[row]["id"].clone();
        edit["source"] = json!("s");
        edit["effort"] = json!("medium");
        let mut db = t.core.conn();
        store::enqueue(&mut db, &edit).unwrap();
        let job = store::claim(&mut db, target).unwrap().unwrap();
        assert_eq!(job.effort.as_deref(), Some("medium"));
        let (summary, boundary): (String, i64) = db
            .query_row(
                "SELECT summary,cutoff FROM sessions WHERE id=?",
                [target],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(summary, if row == 0 { "" } else { "prior" });
        let items = store::page(&db, target, i64::MAX).unwrap();
        if row == 2 {
            assert_eq!(items["items"][1]["id"], boundary);
        }
        assert_eq!(items["items"].as_array().unwrap().len(), row + 1);
        assert!(!items.to_string().contains("最近回复"));
        let trace = store::trajectory(&db, target, i64::MAX).unwrap();
        assert!(trace["items"][0]["label"]
            .as_str()
            .unwrap()
            .contains("medium"));
    }
    assert_eq!(t.items(), original);
    handle(
        t.core.clone(),
        "session",
        json!({"sid":"s","op":"pin","value":true}),
    )
    .await
    .unwrap();
    assert_eq!(
        store::index(&t.core.conn()).unwrap()["sessions"][0]["id"],
        "s"
    );
}

#[tokio::test]
async fn template_bindings_distinguish_provider_and_model_and_preserve_auth() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    let profile = templates::Profile {
        id: id(),
        name: "Gateway".into(),
        ua: "LocalApp/3".into(),
        headers: [("X-Client-Name".into(), "LocalTest".into())].into(),
        parallel_tools: Some(false),
    };
    cfg.models[0].template = "codex".into();
    cfg.models[0].model_template = profile.id.clone();
    cfg.prefs.templates.custom = vec![profile];
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let query = handle(
        t.core.clone(),
        "models",
        json!({"key":"dummy","model":cfg.models[0]}),
    );
    let server = async {
        let (socket, headers, _) = request(&t.server).await;
        assert!(
            headers.contains("user-agent: Codex-CLI-compatible/0.180.0")
                && !headers.contains("LocalTest")
                && !headers.contains("DH/")
        );
        respond(socket, "200 OK", json!({"data":[{"id":"sample"}]})).await
    };
    let (result, ()) = tokio::join!(query, server);
    result.unwrap();
    let test = handle(
        t.core.clone(),
        "probe",
        json!({"key":"dummy","model":cfg.models[0]}),
    );
    let server = async {
        let (socket, headers, _) = request(&t.server).await;
        assert!(
            headers.contains("user-agent: LocalApp/3")
                && headers.contains("authorization: Bearer dummy")
        );
        answer(socket, "OK").await
    };
    let (result, ()) = tokio::join!(test, server);
    result.unwrap();
    t.core.submit(&t.item("bound")).unwrap();
    let (socket, headers, body) = request(&t.server).await;
    assert!(
        headers.contains("user-agent: LocalApp/3") && headers.contains("x-client-name: LocalTest")
    );
    assert_eq!(body["parallel_tool_calls"], false);
    answer(socket, "ok").await;
    t.finish().await;
}

#[tokio::test]
async fn independent_probes_reach_transport_before_either_returns() {
    let t = Fixture::new().await;
    let mut m = settings(&t.core.conn()).unwrap().models.remove(0);
    m.stream = false;
    let one = handle(t.core.clone(), "probe", json!({"model":m,"key":"dummy"}));
    m.model = "second".into();
    let two = handle(t.core.clone(), "probe", json!({"model":m,"key":"dummy"}));
    let server = async {
        let (first, _, a) = request(&t.server).await;
        let (second, _, b) = request(&t.server).await;
        assert_ne!(a["model"], b["model"]);
        answer(second, "OK").await;
        answer(first, "OK").await;
    };
    let (a, b, ()) = timeout(Duration::from_secs(8), async {
        tokio::join!(one, two, server)
    })
    .await
    .unwrap();
    a.unwrap();
    b.unwrap();
}
