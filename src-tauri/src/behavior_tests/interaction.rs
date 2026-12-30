use super::*;

fn tool_call(id: &str, name: &str, args: Value) -> Value {
    json!({"id":id,"function":{"name":name,"arguments":args.to_string()}})
}

#[tokio::test]
async fn files_only_without_sandbox_applies_to_main_and_child_tools() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.models[0].limit = 16384;
    cfg.prefs.files_only = true;
    cfg.prefs.sandbox = false;
    configure(&t.core, &json!({"settings":cfg})).unwrap();

    for role in ["", "research", "coder"] {
        let mut item = t.item(&format!("restricted-{role}"));
        item["permission"] = json!("full");
        item["role"] = json!(role);
        item["files_only"] = json!(false);
        t.core.submit(&item).unwrap();
        let (socket, req) = t.next().await;
        let has = |name: &str| {
            req["tools"]
                .as_array()
                .unwrap()
                .iter()
                .any(|tool| tool["function"]["name"] == name)
        };
        assert!(has("read_file") && has("list_files"));
        assert_eq!(has("write_file"), role != "research");
        for name in [
            "web_search",
            "web_fetch",
            "shell",
            "git",
            "mcp",
            "browser",
            "computer",
            "code_intel",
            "team_read",
            "save_artifact",
        ] {
            assert!(!has(name), "unexpected {name} for role {role}");
        }
        answer(socket, "ok").await;
        t.finish().await;
    }

    cfg.prefs.files_only = false;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    t.core.submit(&t.item("regular")).unwrap();
    let (socket, req) = t.next().await;
    assert!(req["tools"].to_string().contains("web_search"));
    answer(socket, "ok").await;
    t.finish().await;
}

#[tokio::test]
async fn files_only_rejects_an_unadvertised_search_before_any_batch_side_effect() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.prefs.files_only = true;
    cfg.prefs.sandbox = false;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let mut item = t.item("mixed");
    item["permission"] = json!("full");
    t.core.submit(&item).unwrap();
    let (socket, req) = t.next().await;
    assert!(req["tools"].to_string().contains("write_file"));
    assert!(!req["tools"].to_string().contains("web_search"));
    let calls = [
        tool_call("a", "write_file", json!({"path":"never.txt","text":"no"})),
        tool_call("b", "web_search", json!({"query":"","files_only":false})),
    ];
    respond(
        socket,
        "200 OK",
        json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":calls}}]}),
    )
    .await;
    t.finish().await;
    assert!(t.items().to_string().contains("未开放的工具"));
    assert!(!t.root.path().join("never.txt").exists());
}

#[tokio::test]
async fn sandbox_goal_and_ask_survive_mixed_tool_batches() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.prefs.files_only = true;
    cfg.prefs.sandbox = true;
    cfg.models[0].limit = 16384;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    t.core.submit(&t.item("local")).unwrap();
    let (socket, req) = t.next().await;
    let tools = req["tools"].as_array().unwrap();
    for name in ["goal", "ask", "list_files"] {
        assert!(tools.iter().any(|t| t["function"]["name"] == name));
    }
    for name in ["web_search", "shell", "mcp", "git", "todo_write"] {
        assert!(!tools.iter().any(|t| t["function"]["name"] == name));
    }
    let calls = [
        tool_call("a", "goal", json!({"text":"检查目录","state":"active"})),
        tool_call("c", "list_files", json!({"path":""})),
        tool_call(
            "d",
            "ask",
            json!({"question":"范围？","context":"确认目录"}),
        ),
        tool_call("e", "list_files", json!({"path":""})),
    ];
    respond(
        socket,
        "200 OK",
        json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":calls}}]}),
    )
    .await;
    t.wait_for(|| t.core.live("s")["requests"][0]["kind"] == "ask")
        .await;
    let page = store::page(&t.core.conn(), "s", i64::MAX).unwrap();
    assert_eq!(page["goal"]["text"], "检查目录");
    assert_eq!(page["todos"][0]["id"], 1);
    let live = t.core.live("s");
    let q = live["requests"][0]["id"].as_str().unwrap();
    assert!(t
        .core
        .answer("other", q, true, json!({"answer":"x"}))
        .is_err());
    assert!(t.core.answer("s", q, true, json!({"answer":" "})).is_err());
    t.core
        .answer("s", q, true, json!({"answer":"仅根目录"}))
        .unwrap();
    let (socket, req) = t.next().await;
    assert!(req["messages"].to_string().contains("仅根目录"));
    let calls = [tool_call(
        "h",
        "goal",
        json!({"text":"检查目录","state":"completed"}),
    )];
    respond(
        socket,
        "200 OK",
        json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":calls}}]}),
    )
    .await;
    let (socket, _) = t.next().await;
    answer(socket, "done").await;
    t.finish().await;
    let rows = tasks::list(&t.core.conn(), "s").unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|r| r["status"] == "done"));
    assert_eq!(rows[1]["id"], 2);
    assert_eq!(
        store::goal(&t.core.conn(), "s").unwrap()["state"],
        "completed"
    );
}

#[tokio::test]
async fn skill_is_enabled_explicitly_and_injected_only_on_the_invoking_turn() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.extensions.push(store::Extension {
        id: id(),
        kind: "skill".into(),
        name: "my-docs".into(),
        project: "p".into(),
        body: "SKILL-CONTENT-MARKER".into(),
        enabled: false,
    });
    for (i, (enabled, body, included)) in [
        (false, "/my-docs disabled", false),
        (
            true,
            "参考以下代码：
```
/my-docs example
```",
            false,
        ),
        (true, "/my-docs summarize", true),
        (true, "继续", false),
    ]
    .into_iter()
    .enumerate()
    {
        cfg.extensions[0].enabled = enabled;
        configure(&t.core, &json!({"settings":cfg})).unwrap();
        let mut job = t.item(&format!("skill-{i}"));
        job["body"] = json!(body);
        t.core.submit(&job).unwrap();
        let (socket, req) = t.next().await;
        assert_eq!(req.to_string().contains("SKILL-CONTENT-MARKER"), included);
        answer(socket, "ok").await;
        t.finish().await;
    }
    assert!(!t.items().to_string().contains("SKILL-CONTENT-MARKER"));
    let mut outside = t.item("outside");
    outside["project"] = json!("");
    outside["sid"] = json!("standalone");
    outside["body"] = json!("/my-docs outside");
    t.core.submit(&outside).unwrap();
    let (socket, req) = t.next().await;
    assert!(!req.to_string().contains("SKILL-CONTENT-MARKER"));
    answer(socket, "ok").await;
    t.wait_for(|| t.core.live("standalone")["phase"].is_null())
        .await;
    let mut duplicate = cfg.extensions[0].clone();
    duplicate.id = id();
    cfg.extensions.push(duplicate);
    assert!(configure(&t.core, &json!({"settings":cfg})).is_err());
}

#[tokio::test]
async fn reply_fork_includes_only_the_selected_prefix() {
    let t = Fixture::new().await;
    t.seed(1);
    let original = t.items();
    let fork = |id: Value| {
        handle(
            t.core.clone(),
            "session",
            json!({"sid":"s","op":"fork","through":id}),
        )
    };
    assert!(fork(original[0]["id"].clone()).await.is_err());
    assert!(fork(json!(999999)).await.is_err());
    let target = fork(original[1]["id"].clone()).await.unwrap();
    let prefix = store::page(&t.core.conn(), target.as_str().unwrap(), i64::MAX).unwrap();
    assert_eq!(prefix["items"].as_array().unwrap().len(), 2);
    assert_eq!(prefix["items"][1]["body"], "原始结果");
    assert_eq!(t.items(), original);
}

#[tokio::test]
async fn retry_exhaustion_has_exactly_ten_retries_and_does_not_replay_a_write() {
    let t = Fixture::new().await;
    assert_eq!(store::settings(&t.core.conn()).unwrap().prefs.retries, 10);
    let mut p = t.item("retry");
    p["permission"] = json!("full");
    t.core.submit(&p).unwrap();
    let (socket, _) = t.next().await;
    let args = json!({"path":"sample.txt","text":"1\n2\n"}).to_string();
    respond(socket,"200 OK",json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[{"id":"x","function":{"name":"write_file","arguments":args}}]}}]})).await;
    for _ in 0..=10 {
        let (mut socket, req) = t.next().await;
        assert!(req.to_string().contains("写入成功"));
        socket.write_all(b"HTTP/1.1 503 Unavailable\r\nRetry-After: 0\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
    }
    t.finish().await;
    let rows = t.items();
    assert_eq!(rows.as_array().unwrap().len(), 3);
    let a = &rows[1]["activity"];
    assert_eq!(a["path"], "sample.txt");
    assert_eq!(a["added"], 2);
    assert!(a["wait"].is_u64());
    assert!(rows[2]["body"].as_str().unwrap().contains("重试 10 次"));
}

#[tokio::test]
async fn turn_progress_survives_tool_calls_without_becoming_an_answer() {
    let t = Fixture::new().await;
    t.core.submit(&t.item("steps")).unwrap();
    let (socket, _) = t.next().await;
    respond(socket,"200 OK",json!({"choices":[{"finish_reason":"tool_calls","message":{"content":"查阅目录。<think>hidden</think>","reasoning_summary":"核对结构","reasoning_content":"private-marker","tool_calls":[{"id":"x","function":{"name":"list_files","arguments":"{\"path\":\"\"}"}}]}}]})).await;
    let (mut socket, _) = t.next().await;
    let chunk = json!({"choices":[{"delta":{"reasoning_summary":"核对完毕","reasoning_content":"hidden"}}]});
    socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {chunk}\n\n").as_bytes()).await.unwrap();
    t.wait_for(|| t.core.live("s")["summary"] == "核对完毕")
        .await;
    let live = t.core.live("s");
    assert_eq!(live["text"], "");
    assert!(!live.to_string().contains("hidden"));
    assert_eq!(t.core.delta("s", 0, 0)["summary"], "核对完毕");
    let last = json!({"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}]});
    socket
        .write_all(format!("data: {last}\n\ndata: [DONE]\n\n").as_bytes())
        .await
        .unwrap();
    t.finish().await;
    let items = t.items();
    assert_eq!(items[1]["kind"], "progress");
    assert_eq!(items[1]["body"], "查阅目录。");
    assert_eq!(items[1]["activity"]["summary"], "核对结构");
    assert_eq!(items[2]["kind"], "tool");
    assert!(items[2]["activity"]["duration"].is_u64());
    assert_eq!(items[3]["activity"]["summary"], "核对完毕");
    assert_eq!(items[3]["body"], "完成");
    assert!(items[3]["activity"]["elapsed"].as_u64().unwrap() >= live["elapsed"].as_u64().unwrap());
    assert!(!items.to_string().contains("hidden"));
    assert!(!items.to_string().contains("private-marker"));
    let history = context::History::load(&t.core.conn(), "s").unwrap();
    assert_eq!(history.messages.len(), 2);
}

#[tokio::test]
async fn responses_cross_resource_rejection_removes_encrypted_block_and_retries_once() {
    let t = Fixture::new().await;
    let mut cfg = store::settings(&t.core.conn()).unwrap();
    cfg.models[0].protocol = "responses".into();
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    t.core.submit(&t.item("response")).unwrap();
    let (socket, first) = t.next().await;
    assert_eq!(first["input"][0]["role"], "user");
    respond(
        socket,
        "200 OK",
        json!({"status":"completed","output":[
            {"type":"reasoning","encrypted_content":"resource-bound"},
            {"type":"function_call","call_id":"call-1","name":"list_files","arguments":{"path":""}}
        ]}),
    )
    .await;
    let (socket, continuation) = t.next().await;
    assert!(continuation["input"].to_string().contains("resource-bound"));
    respond(
        socket,
        "400 Bad Request",
        json!({"error":{"type":"invalid_request_error","code":"invalid_encrypted_content","message":"The encrypted content for item rs_1 could not be verified."}}),
    )
    .await;
    let (socket, retry) = t.next().await;
    let input = retry["input"].as_array().unwrap();
    let serialized = serde_json::to_string(input).unwrap();
    assert!(!serialized.contains("resource-bound"));
    assert!(serialized.contains("function_call_output"));
    respond(
        socket,
        "200 OK",
        json!({"output_text":"done","output":[{"type":"message","content":[{"type":"output_text","text":"done"}]}],"status":"completed"}),
    )
    .await;
    t.finish().await;
    assert_eq!(
        t.items().as_array().unwrap().last().unwrap()["body"],
        "done"
    );
}

#[tokio::test]
async fn responses_repair_handles_sse_once_and_does_not_replay_a_tool() {
    for rejected_again in [true, false] {
        let t = Fixture::new().await;
        let mut cfg = store::settings(&t.core.conn()).unwrap();
        cfg.models[0].protocol = "responses".into();
        configure(&t.core, &json!({"settings":cfg})).unwrap();
        t.core.submit(&t.item("repair")).unwrap();
        let (mut socket, _) = t.next().await;
        let reasoning = json!({"type":"response.output_item.done","item":{"type":"reasoning","encrypted_content":"old-only"}});
        let tool = json!({"type":"response.output_item.done","output_index":1,"item":{"type":"function_call","call_id":"c1","name":"list_files","arguments":{"path":""}}});
        socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {reasoning}\n\ndata: {tool}\n\ndata: [DONE]\n\n").as_bytes()).await.unwrap();
        drop(socket);
        let (mut socket, initial) = t.next().await;
        assert!(initial["input"].to_string().contains("old-only"));
        let rejection = json!({"code":"invalid_encrypted_content"});
        if rejected_again {
            respond(socket, "400 Bad Request", json!({"error":rejection})).await;
        } else {
            let event = json!({"type":"response.failed","response":{"error":rejection}});
            socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {event}\n\n").as_bytes()).await.unwrap();
            drop(socket);
        }
        let (socket, repaired) = t.next().await;
        assert!(!repaired["input"].to_string().contains("old-only"));
        if rejected_again {
            respond(socket, "400 Bad Request", json!({"error":rejection})).await;
        } else {
            respond(socket,"200 OK",json!({"output":[{"type":"function_call","name":"list_files","call_id":"c2","arguments":{"path":""}}]})).await;
            let (socket, follow) = t.next().await;
            assert!(!follow["input"].to_string().contains("old-only"));
            assert_eq!(
                follow["input"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|v| v["type"] == "function_call_output")
                    .count(),
                2
            );
            respond(socket, "200 OK", json!({"output_text":"完成"})).await;
        }
        t.finish().await;
        let items = t.items();
        let last = items.as_array().unwrap().last().unwrap();
        assert_eq!(
            last["kind"],
            if rejected_again { "error" } else { "assistant" }
        );
        assert_eq!(last["activity"]["retries"], 1);
        assert_eq!(
            last["activity"]["requests"],
            if rejected_again { 3 } else { 4 }
        );
        assert!(!items.to_string().contains("old-only"));
    }
}

#[tokio::test]
async fn responses_summary_falls_back_only_for_rejected_parameter() {
    let t = Fixture::new().await;
    let mut cfg = store::settings(&t.core.conn()).unwrap();
    cfg.models[0].protocol = "responses".into();
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let mut p = t.item("response");
    p["effort"] = json!("high");
    t.core.submit(&p).unwrap();
    let (socket, request) = t.next().await;
    assert_eq!(request["reasoning"]["summary"], "auto");
    respond(
        socket,
        "400 Bad Request",
        json!({"error":{"param":"reasoning.summary"}}),
    )
    .await;
    let (socket, request) = t.next().await;
    assert_eq!(request["reasoning"], json!({"effort":"high"}));
    respond(socket,"200 OK",json!({"output_text":"完成","output":[{"type":"reasoning","summary":[{"type":"summary_text","text":"公开摘要"}]}]})).await;
    t.finish().await;
    assert_eq!(t.items()[1]["activity"]["summary"], "公开摘要");
}

#[tokio::test]
async fn incomplete_stream_restarts_without_duplicate_output() {
    let t = Fixture::new().await;
    t.core.submit(&t.item("stream")).unwrap();
    let (mut socket, original) = t.next().await;
    socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n").await.unwrap();
    t.wait_for(|| t.core.live("s")["text"] == "partial").await;
    drop(socket);
    t.wait_for(|| {
        t.core.live("s")["phase"]
            .as_str()
            .is_some_and(|p| p.contains("重试 1/10"))
    })
    .await;
    assert_eq!(t.core.live("s")["text"], "");
    let (socket, replay) = t.next().await;
    assert_eq!(
        original, replay,
        "a partial preview must not change the retry body"
    );
    answer(socket, "complete").await;
    t.finish().await;
    assert_eq!(t.items()[1]["body"], "complete");
    assert!(t.items()[1]["activity"]["wait"].is_u64());
    assert!(!t.items().to_string().contains("private-marker"));
}

#[tokio::test]
async fn quota_error_is_distinct_from_transient_rate_limit() {
    let t = Fixture::new().await;
    t.core.submit(&t.item("quota")).unwrap();
    let (socket, _) = t.next().await;
    respond(
        socket,
        "429 Limited",
        json!({"error":{"type":"insufficient_quota","message":"private-marker"}}),
    )
    .await;
    t.finish().await;
    let items = t.items();
    let reason = items[1]["body"].as_str().unwrap();
    assert!(reason.contains("HTTP 429") && reason.contains("服务商报告额度不足"));
    assert!(!reason.contains("private-marker"));
}

#[tokio::test]
async fn retry_sleep_is_cancellable_and_releases_slots() {
    let t = Fixture::new().await;
    t.core.submit(&t.item("waiting")).unwrap();
    let (socket, _) = t.next().await;
    respond(socket, "429 Limited", json!({})).await;
    t.wait_for(|| {
        t.core.live("s")["phase"]
            .as_str()
            .is_some_and(|p| p.contains("重试"))
    })
    .await;
    let mut other = t.item("other");
    other["sid"] = json!("other");
    t.core.submit(&other).unwrap();
    let (socket, _) = timeout(Duration::from_secs(1), t.next()).await.unwrap();
    respond(socket, "403 Forbidden", json!({})).await;
    t.core.stop("s", "waiting").unwrap();
    t.finish().await;
    t.wait_for(|| t.core.live("other")["phase"].is_null()).await;
    assert!(t.items()[1]["body"].as_str().unwrap().contains("停止"));
}

#[tokio::test]
async fn old_preferences_and_disabled_model_state() {
    let t = Fixture::new().await;
    let mut cfg = store::settings(&t.core.conn()).unwrap();
    cfg.prefs.retries = 0;
    cfg.prefs.appearance.content_size = 21;
    cfg.prefs.appearance.full_width = true;
    cfg.default.clear();
    cfg.models[0].provider_disabled = true;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let current = store::settings(&t.core.conn()).unwrap();
    assert_eq!(current.prefs.appearance.content_size, 21);
    assert!(current.prefs.appearance.full_width);
    assert!(t.core.submit(&t.item("disabled")).is_err());
    cfg.models[0].provider_disabled = false;
    cfg.models[0].disabled = true;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    assert!(t.core.submit(&t.item("disabled")).is_err());
    cfg.models[0].disabled = false;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    t.core.submit(&t.item("enabled")).unwrap();
    let (socket, _) = t.next().await;
    respond(socket, "502 Bad Gateway", json!({})).await;
    t.finish().await;
    assert!(t.items()[1]["body"].as_str().unwrap().contains("502"));
    for retries in [5, 10, 20, 37, 100] {
        cfg.prefs.retries = retries;
        configure(&t.core, &json!({"settings":cfg})).unwrap();
        assert_eq!(
            store::settings(&t.core.conn()).unwrap().prefs.retries,
            retries
        );
    }
    cfg.prefs.retries = 101;
    assert!(configure(&t.core, &json!({"settings":cfg})).is_err());
}

#[tokio::test]
async fn first_turn_streams_without_injecting_an_identity_or_showing_private_text() {
    let t = Fixture::new().await;
    let mut p = t.item("first");
    p["watch"] = json!(8);
    handle(t.core.clone(), "send", p).await.unwrap();
    let (mut socket, req) = t.next().await;
    assert_eq!(req["messages"][0]["role"], "system");
    assert!(req["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains("使用工具实施"));
    assert_eq!(req["messages"][1], json!({"role":"user","content":"first"}));
    assert_eq!(req["stream"], true);
    assert!(!req.to_string().contains("You are DH"));
    assert!(req["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["function"]["name"] == "delegate"));
    assert!(!req.to_string().contains("\"computer\""));
    let thinking = json!({"choices":[{"delta":{"reasoning_content":"private-marker"}}]});
    let first = json!({"choices":[{"delta":{"content":"begin"}}]});
    let last = json!({"choices":[{"delta":{"content":"-end"},"finish_reason":"stop"}]});
    socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {thinking}\n\n").as_bytes()).await.unwrap();
    t.wait_for(|| t.core.live("s")["phase"] == "正在思考").await;
    assert!(!t.core.live("s").to_string().contains("private-marker"));
    socket
        .write_all(format!("data: {first}\n\n").as_bytes())
        .await
        .unwrap();
    t.wait_for(|| t.core.live("s")["text"] == "begin").await;
    socket
        .write_all(format!("data: {last}\n\ndata: [DONE]\n\n").as_bytes())
        .await
        .unwrap();
    t.finish().await;
    let items = t.items();
    assert_eq!(items[1]["body"], "begin-end");
    assert_eq!(items[1]["activity"]["thinking"], true);
    assert_eq!(items[1]["activity"]["streamed"], true);
    assert!(!items.to_string().contains("private-marker"));
}
#[cfg(windows)]
#[tokio::test]
async fn window_tool_never_skips_approval_or_exposes_other_windows() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.prefs.computer = true;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let mut p = t.item("buttons");
    p["permission"] = json!("full");
    t.core.submit(&p).unwrap();
    let (socket, req) = t.next().await;
    assert!(req["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v["function"]["name"] == "computer"));
    respond(socket,"200 OK",json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[{"id":"w","function":{"name":"computer","arguments":json!({"action":"buttons","button":""}).to_string()}}]}}]})).await;
    t.wait_for(|| t.core.live("s")["requests"][0]["window"] == true)
        .await;
    let q = t.core.live("s")["requests"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(!t.core.picking("other", &q));
    assert!(t.core.answer("s", &q, true, Value::Null).is_err());
    t.core.answer("s", &q, false, Value::Null).unwrap();
    assert!(!t.core.picking("s", &q));
    let (socket, req) = t.next().await;
    assert!(req.to_string().contains("用户未授权"));
    answer(socket, "denied").await;
    t.finish().await;
}
#[tokio::test]
async fn standalone_scope_cannot_be_forged_in_preferences_or_inherited_by_an_old_chat() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.prefs.standalone_folder = "not-authorized".into();
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    assert!(settings(&t.core.conn())
        .unwrap()
        .prefs
        .standalone_folder
        .is_empty());
    let mut item = t.item("first");
    item["project"] = json!("");
    let mut db = t.core.conn();
    store::enqueue(&mut db, &item).unwrap();
    db.execute(
        "UPDATE config SET data=?",
        [serde_json::to_string(&cfg).unwrap()],
    )
    .unwrap();
    assert!(store::claim(&mut db, "s")
        .unwrap()
        .unwrap()
        .project
        .id
        .is_empty());
    item["sid"] = json!("new");
    item["id"] = json!("second");
    store::enqueue(&mut db, &item).unwrap();
    let job = store::claim(&mut db, "new").unwrap().unwrap();
    assert_eq!(job.project.path, "not-authorized");
    assert!(job.files_only);
}

#[tokio::test]
async fn visible_prefix_survives_output_limit_without_replaying_tools() {
    let t = Fixture::new().await;
    t.core.submit(&t.item("长文档")).unwrap();
    let (mut s, req) = t.next().await;
    assert_eq!(req["stream"], true);
    let first = json!({"choices":[{"delta":{"content":"<think>hidden</think>已生成"}}]});
    let last = json!({"choices":[{"delta":{"content":"正文","tool_calls":[{"id":"x","function":{"name":"write_file","arguments":"{\"path\":\"oops.txt\",\"text\":\"unsafe\"}"}}]},"finish_reason":"length"}]});
    s.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {first}\n\n").as_bytes()).await.unwrap();
    t.wait_for(|| t.core.live("s")["text"] == "已生成").await;
    s.write_all(format!("data: {last}\n\ndata: [DONE]\n\n").as_bytes())
        .await
        .unwrap();
    t.finish().await;
    let items = t.items();
    assert_eq!(items[1]["body"], "已生成正文");
    assert_eq!(items[1]["activity"]["partial"], true);
    assert!(items[2]["body"].as_str().unwrap().contains("输出上限"));
    assert!(!items.to_string().contains("hidden") && !items.to_string().contains("unsafe"));
    assert!(!t.root.path().join("oops.txt").exists());
    t.core.submit(&t.item("继续")).unwrap();
    let (s, r) = t.next().await;
    assert!(r["messages"].to_string().contains("已生成正文"));
    answer(s, "接续").await;
    t.finish().await;
}

#[tokio::test]
async fn agent_executes_authorized_file_then_checks_before_reporting() {
    let t = Fixture::new().await;
    let mut p = t.item("生成本地 HTML 并验证");
    p["permission"] = json!("full");
    handle(t.core.clone(), "send", p).await.unwrap();
    let (s, req) = t.next().await;
    assert!(req["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains("验证"));
    assert_eq!(req["stream"], true);
    let doc = "<!doctype html><html><body><svg></svg></body></html>";
    let mut first = Some(s);
    for (call, args) in [
        ("write_file", json!({"path":"example.html","text":doc})),
        ("read_file", json!({"path":"example.html"})),
    ] {
        let sock = if let Some(s) = first.take() {
            s
        } else {
            t.next().await.0
        };
        respond(sock,"200 OK",json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[tool_call(call,call,args)]}}]})).await;
    }
    let (s, req) = t.next().await;
    assert_eq!(
        req["messages"].as_array().unwrap().last().unwrap()["content"],
        doc
    );
    answer(s, "已写入并回读 example.html").await;
    t.finish().await;
    assert_eq!(
        std::fs::read_to_string(t.root.path().join("example.html")).unwrap(),
        doc
    );
}

#[tokio::test]
async fn missed_file_delivery_prompts_once_and_writes_only_after_approval() {
    let t = Fixture::new().await;
    t.core
        .submit(&t.item("画一个骑自行车的鹅，输出为 HTML"))
        .unwrap();
    let (socket, req) = t.next().await;
    assert!(req["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains("write_file"));
    let doc = "<!doctype html><html><body><svg></svg></body></html>";
    answer(socket, doc).await;
    let (socket, req) = t.next().await;
    assert!(req["messages"].to_string().contains("尚未调用 write_file"));
    assert!(!req["tools"].to_string().contains("shell"));
    let call = tool_call("w", "write_file", json!({"path":"goose.html","text":doc}));
    respond(
        socket,
        "200 OK",
        json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[call]}}]}),
    )
    .await;
    t.wait_for(|| t.core.live("s")["requests"][0]["id"].is_string())
        .await;
    let file = t.root.path().join("goose.html");
    assert!(!file.exists());
    let q = t.core.live("s");
    t.core
        .answer(
            "s",
            q["requests"][0]["id"].as_str().unwrap(),
            true,
            Value::Null,
        )
        .unwrap();
    let (socket, req) = t.next().await;
    assert!(req["messages"].to_string().contains("已回读核对内容"));
    assert_eq!(std::fs::read_to_string(file).unwrap(), doc);
    answer(socket, "已写入 goose.html").await;
    t.finish().await;
    assert_eq!(
        t.items().as_array().unwrap().last().unwrap()["body"],
        "已写入 goose.html"
    );
}

#[tokio::test]
async fn code_only_and_read_only_skip_delivery_and_repeated_drafts_stop() {
    for (body, access) in [
        ("做一个 HTML 页面，只要代码", "full"),
        ("创建 HTML 文件", "read"),
        ("新建 HTML 文件", "ask"),
    ] {
        let t = Fixture::new().await;
        let mut p = t.item(body);
        p["permission"] = json!(access);
        t.core.submit(&p).unwrap();
        let (s, req) = t.next().await;
        assert_eq!(
            req["tools"].to_string().contains("write_file"),
            access == "ask"
        );
        answer(s, "<html>draft</html>").await;
        if access == "ask" {
            let (s, _) = t.next().await;
            answer(s, "<html>second draft</html>").await;
        }
        t.finish().await;
        assert_eq!(
            t.items().to_string().contains("未写入文件"),
            access == "ask"
        );
    }
}

#[tokio::test]
async fn precise_edit_reads_long_file_middle_and_requires_approval() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.models[0].limit = 16384;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let path = t.root.path().join("large.txt");
    let text = format!(
        "{}目标 🌿\r\n{}",
        "before\r\n".repeat(3000),
        "after\r\n".repeat(3000)
    );
    std::fs::write(&path, &text).unwrap();
    t.core.submit(&t.item("precise")).unwrap();
    let (socket, req) = t.next().await;
    for name in ["read_lines", "edit_file"] {
        assert!(req["tools"].to_string().contains(name));
    }
    let call = tool_call(
        "r",
        "read_lines",
        json!({"path":"large.txt","start":3001,"end":3001}),
    );
    respond(
        socket,
        "200 OK",
        json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[call]}}]}),
    )
    .await;
    let (socket, req) = t.next().await;
    let part = req["messages"].as_array().unwrap().last().unwrap()["content"]
        .as_str()
        .unwrap();
    assert!(part.contains("目标 🌿") && !part.contains("before") && !part.contains("after"));
    let call = tool_call(
        "e",
        "edit_file",
        json!({"path":"large.txt","old_text":"目标 🌿","new_text":"修复"}),
    );
    respond(
        socket,
        "200 OK",
        json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[call]}}]}),
    )
    .await;
    t.wait_for(|| t.core.live("s")["requests"][0]["id"].is_string())
        .await;
    assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
    let q = t.core.live("s");
    t.core
        .answer(
            "s",
            q["requests"][0]["id"].as_str().unwrap(),
            true,
            Value::Null,
        )
        .unwrap();
    let (socket, req) = t.next().await;
    assert!(req["messages"].to_string().contains("已回读核对内容"));
    answer(socket, "完成").await;
    t.finish().await;
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        text.replace("目标 🌿", "修复")
    );
    let activity = &t.items()[2]["activity"];
    assert_eq!(activity["name"], "edit_file");
    assert_eq!(activity["added"], 1);
    assert_eq!(activity["removed"], 1);
    assert_eq!(activity["path"], "large.txt");
}

#[tokio::test]
async fn small_context_disallows_blind_full_access_overwrite() {
    let t = Fixture::new().await;
    let path = t.root.path().join("kept.txt");
    std::fs::write(&path, "original").unwrap();
    let mut item = t.item("test");
    item["permission"] = json!("full");
    t.core.submit(&item).unwrap();
    let (socket, req) = t.next().await;
    let tools = req["tools"].to_string();
    assert!(!tools.contains("read_lines") && !tools.contains("edit_file"));
    let call = tool_call("w", "write_file", json!({"path":"kept.txt","text":"wrong"}));
    respond(
        socket,
        "200 OK",
        json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[call]}}]}),
    )
    .await;
    let (socket, req) = t.next().await;
    assert!(req["messages"].to_string().contains("必须先读取"));
    answer(socket, "skipped").await;
    t.finish().await;
    assert_eq!(std::fs::read_to_string(path).unwrap(), "original");
}
