use super::*;

#[test]
fn templates_follow_protocol_and_reject_sensitive_or_malformed_headers() {
    let mut cfg = templates::Templates {
        default: "auto".to_owned(),
        ..Default::default()
    };
    let mut model = Model::default();
    for (api, token) in [
        ("responses", "Codex-CLI-compatible/0.180.0"),
        ("chat", "DH/"),
        ("anthropic", "Claude-Code-compatible/2.1.358"),
        ("gemini", "Antigravity-CLI-compatible/1.6.4"),
    ] {
        model.protocol = api.into();
        let headers = cfg.resolve(&model, false).unwrap().headers;
        assert!(headers["user-agent"].to_str().unwrap().contains(token));
    }
    let mut t = templates::Profile {
        id: id(),
        name: "local".into(),
        ua: "LocalApp/1.0".into(),
        ..Default::default()
    };
    for field in [
        "Authorization",
        "x-Api-Key",
        "Cookie",
        "x-Goog-api-key",
        "X-Session-Token",
        "Host",
        "Content-Type",
        "X-Forwarded-For",
        "x-client-request-id",
        "User-Agent",
        "invalid name",
    ] {
        t.headers = [(field.into(), "test".into())].into();
        cfg.custom = vec![t.clone()];
        assert!(cfg.validate().is_err(), "{field}");
    }
    t.headers.clear();
    t.ua = "Client\r\nX-Test: value".into();
    cfg.custom = vec![t];
    assert!(cfg.validate().is_err());
}

#[tokio::test]
async fn bounded_histories_across_concurrent_chats() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.models[0].parallel = 8;
    cfg.models[0].limit = 400_000;
    cfg.prefs.retries = 0;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let submit = |i: usize| {
        let mut p = t.item(&format!("batch-{i}"));
        p["sid"] = json!(format!("session-{i}"));
        t.core.submit(&p).unwrap();
    };
    for i in 0..24 {
        let sid = format!("session-{i}");
        let db = t.core.conn();
        db.execute(
            "INSERT INTO sessions(id,model,title,project,updated) VALUES(?,?,'History','p',0)",
            params![sid, t.model],
        )
        .unwrap();
        store::insert(&db, &sid, "old", "user", "", &"sample text ".repeat(21000)).unwrap();
        store::insert(&db, &sid, "old", "assistant", "", "old result").unwrap();
    }
    println!("Load fixture ready: 24 histories x 252000 bytes");
    for i in 0..24 {
        submit(i)
    }
    let mut seen = std::collections::HashSet::new();
    for round in 0..3 {
        let mut pending = vec![];
        for _ in 0..8 {
            let (socket, body) = t.next().await;
            let prompt = body["messages"].as_array().unwrap().last().unwrap()["content"]
                .as_str()
                .unwrap();
            assert!(seen.insert(prompt.to_owned()));
            pending.push((socket, prompt.to_owned()));
        }
        assert!(timeout(Duration::from_millis(120), t.server.accept())
            .await
            .is_err());
        let waiting = (0..24)
            .filter(|i| t.core.live(&format!("session-{i}"))["phase"] == "等待会话执行名额")
            .count();
        assert_eq!(waiting, 16 - round * 8);
        println!(
            "Batch {}: 8 active, {waiting} awaiting history admission",
            round + 1
        );
        for (socket, prompt) in pending {
            answer(socket, &format!("{prompt} ✓")).await;
        }
    }
    t.wait_for(|| (0..24).all(|i| t.core.live(&format!("session-{i}"))["phase"].is_null()))
        .await;
    for i in 0..24 {
        let result: String = t
            .core
            .conn()
            .query_row(
                "SELECT body FROM messages WHERE sid=? ORDER BY id DESC LIMIT 1",
                [format!("session-{i}")],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(result, format!("batch-{i} ✓"));
    }
}

#[tokio::test]
async fn folded_tool_previews_load_only_on_demand_in_both_directions() {
    let t = Fixture::new().await;
    t.seed(1);
    let db = t.core.conn();
    let text = "一🌿".repeat(1400);
    let add = |name: &str, ok: bool, body: &str| {
        store::insert_record(
            &db,
            "s",
            "j",
            "tool",
            name,
            body,
            Some(json!({"name":name,"ok":ok})),
        )
        .unwrap()
    };
    let id = add("read_file", true, &text);
    let search = r#"{"results":[{"title":"标题","url":"https://example.org/","snippet":"说明","source":"ignored"},{"url":42}]}"#;
    let hit = add("web_search", true, search);
    let invalid = add("web_search", true, "legacy output");
    add("read_file", false, &text);
    add("git", true, &text);
    add("shell", true, &text);
    add("list_files", true, "[]");
    let page = store::window(&db, "s", id, true).unwrap();
    let rows = page["items"].as_array().unwrap();
    let backwards = store::window(&db, "s", i64::MAX, false).unwrap();
    assert_eq!(
        rows.as_slice(),
        &backwards["items"].as_array().unwrap()[4..]
    );
    for row in &rows[..3] {
        assert_eq!(row["body"], "");
        assert_eq!(row["deferred"], true);
    }
    assert_eq!(rows[0]["activity"]["more"], true);
    let prefix = "一🌿".repeat(1300);
    for row in &rows[3..6] {
        assert_eq!(row["body"], prefix);
    }
    assert_eq!(rows[6]["body"], "[]");
    assert_eq!(
        store::tool_output(&db, "s", id, Some("preview")).unwrap(),
        prefix
    );
    assert_eq!(
        store::tool_output(&db, "s", id, Some("full")).unwrap(),
        text
    );
    assert_eq!(
        store::tool_output(&db, "s", hit, Some("full")).unwrap(),
        json!([{"title":"标题","url":"https://example.org/","snippet":"说明"}])
    );
    assert_eq!(store::tool_output(&db, "s", hit, None).unwrap(), search);
    assert_eq!(
        store::tool_output(&db, "s", invalid, Some("full")).unwrap(),
        "legacy output"
    );
    assert!(store::tool_output(&db, "other", id, Some("preview")).is_err());
    assert!(store::tool_output(&db, "s", id - 1, Some("full")).is_err());
}

#[tokio::test]
async fn unchanged_history_refresh_only_transfers_queue_and_todos() {
    let t = Fixture::new().await;
    t.seed(3000);
    let last = t.items()[3]["id"].clone();
    t.core
        .conn()
        .execute("UPDATE sessions SET paused=1 WHERE id='s'", [])
        .unwrap();
    t.core.submit(&t.item("pending")).unwrap();
    let request = json!({"sid":"s","last":last});
    let status = handle(t.core.clone(), "page", request.clone())
        .await
        .unwrap();
    assert_eq!(status["unchanged"], true);
    assert!(status.get("items").is_none());
    assert_eq!(status["queue"][0]["id"], "pending");
    assert_eq!(status["todos"], json!([]));
    store::insert(&t.core.conn(), "s", "new", "assistant", "", "最新回答").unwrap();
    let incremental = handle(
        t.core.clone(),
        "page",
        json!({"sid":"s","last":last,"append":true}),
    )
    .await
    .unwrap();
    assert_eq!(incremental["append"], last);
    assert_eq!(incremental["items"].as_array().unwrap().len(), 1);
    assert_eq!(incremental["items"][0]["body"], "最新回答");
    let changed = handle(t.core.clone(), "page", request).await.unwrap();
    assert_eq!(changed["items"][4]["body"], "最新回答");
    let earlier = handle(
        t.core.clone(),
        "page",
        json!({"sid":"s","before":last,"last":last}),
    )
    .await
    .unwrap();
    assert_eq!(earlier["items"].as_array().unwrap().len(), 3);
}

#[tokio::test]
async fn incremental_page_falls_back_to_latest_window_without_a_gap() {
    let t = Fixture::new().await;
    t.seed(2);
    let last = t.items().as_array().unwrap().last().unwrap()["id"]
        .as_i64()
        .unwrap();
    let text = "abcdefghijklmnop".repeat(1024);
    let db = t.core.conn();
    for i in 0..12 {
        store::insert(&db, "s", "a", "assistant", "", &format!("{i}.{text}")).unwrap();
    }
    let page = store::append_page(&db, "s", last).unwrap();
    assert!(page.get("append").is_none());
    assert_eq!(page["more"], true);
    let rows = page["items"].as_array().unwrap();
    assert_eq!(rows.len(), 4);
    assert!(rows.last().unwrap()["body"]
        .as_str()
        .unwrap()
        .starts_with("11."));
    assert_eq!(store::append_page(&db, "s", i64::MAX).unwrap(), page);
    let ahead = rows.last().unwrap()["id"].as_i64().unwrap();
    assert_eq!(
        store::append_page(&db, "s", ahead).unwrap()["unchanged"],
        true
    );
}

#[tokio::test]
async fn search_reads_only_committed_visible_conversations() {
    let t = Fixture::new().await;
    t.seed(1);
    store::insert(&t.core.conn(), "s", "new", "tool", "", "not-a-reply").unwrap();
    let search = |term: &str| handle(t.core.clone(), "search", json!({"term":term}));
    assert_eq!(search("  最近回复 ").await.unwrap(), json!(["s"]));
    assert_eq!(search("not-a-reply").await.unwrap(), json!([]));
    assert_eq!(search("TEST").await.unwrap(), json!(["s"]));
    assert!(search("   ").await.is_err());
    t.core.manage_session("s", "archive").unwrap();
    assert_eq!(search("最近回复").await.unwrap(), json!([]));
}

#[tokio::test]
async fn search_keeps_older_body_hits_beyond_two_pages() {
    let t = Fixture::new().await;
    t.core.conn().execute_batch(
        "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<215)
         INSERT INTO sessions(id,title,updated) SELECT 'hit-'||x,'topic',x FROM n;
         INSERT INTO messages(sid,kind,body) SELECT id,'assistant','正文🌿 MixedCase' FROM sessions WHERE id LIKE 'hit-%';"
    ).unwrap();
    for term in ["正文🌿", "mixedCASE"] {
        let result = handle(t.core.clone(), "search", json!({"term":term}))
            .await
            .unwrap();
        assert_eq!(result.as_array().unwrap().len(), 215);
        assert_eq!(result[214], "hit-1");
    }
}

#[tokio::test]
async fn paged_sqlite_reads_keep_partial_final_emoji_and_reject_foreign_rows() {
    let t = Fixture::new().await;
    t.seed(1);
    let db = t.core.conn();
    for overlap in 1..=3 {
        let text = "a".repeat(7 * 16384 - overlap) + "🌿";
        let id = store::insert(&db, "s", "a", "assistant", "", &text).unwrap();
        let first = store::page(&db, "s", i64::MAX).unwrap();
        let row = first["items"].as_array().unwrap().last().unwrap();
        assert_eq!(row["body"].as_str().unwrap().len(), 16384);
        assert_eq!(row["parts"], 8);
        assert_eq!(store::message_part(&db, "s", id, Some(7)).unwrap(), "🌿");
        assert!(store::message_part(&db, "foreign", id, Some(0)).is_err());
        let before = store::message_part(&db, "s", id, Some(6)).unwrap();
        assert_eq!(before.as_str().unwrap().len(), 16384 - overlap);
    }
}

#[tokio::test]
async fn stream_preview_is_bounded_but_saved_unicode_answer_is_complete() {
    let t = Fixture::new().await;
    t.core.submit(&t.item("long")).unwrap();
    let (mut stream, _) = t.next().await;
    stream
        .write_all(
            b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
        )
        .await
        .unwrap();
    let chunk = "你好👋".repeat(1700);
    let frame = format!(
        "data: {}\n\n",
        json!({"choices":[{"delta":{"content":chunk}}]})
    );
    for _ in 0..15 {
        stream.write_all(frame.as_bytes()).await.unwrap();
    }
    stream
        .write_all(b"data: {\"choices\":[{\"delta\":{\"content\":\"END\"}}]}\n\n")
        .await
        .unwrap();
    t.wait_for(|| {
        t.core.live("s")["text"]
            .as_str()
            .is_some_and(|text| text.ends_with("END"))
    })
    .await;
    let preview = t.core.live("s");
    let preview = preview["text"].as_str().unwrap();
    assert!(preview.starts_with('…') && preview.len() <= 24 * 1024);
    stream.write_all(b"data: [DONE]\n\n").await.unwrap();
    t.finish().await;
    let row = &t.items()[1];
    let count = row["parts"].as_u64().unwrap() as usize;
    let id = row["id"].as_i64().unwrap();
    assert!(count > 1 && row["body"].as_str().unwrap().len() <= 32771);
    let mut combined = String::new();
    for i in 0..count {
        let part = store::message_part(&t.core.conn(), "s", id, Some(i)).unwrap();
        if i == 0 {
            assert_eq!(part, row["body"]);
        }
        combined.push_str(part.as_str().unwrap());
    }
    assert_eq!(combined, chunk.repeat(15) + "END");
    assert_eq!(
        handle(
            t.core.clone(),
            "message_part",
            json!({"sid":"s","id":id,"whole":true})
        )
        .await
        .unwrap(),
        combined
    );
    assert!(store::message_part(&t.core.conn(), "other", id, None).is_err());
    assert!(store::message_part(&t.core.conn(), "s", id, Some(count)).is_err());
}

#[cfg(windows)]
#[tokio::test]
async fn powershell_long_output_roundtrips_through_the_model() {
    let t = Fixture::new().await;
    // Leave enough context for all output. Tight-budget pruning has its own tests.
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.models[0].limit = 65536;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let mut p = t.item("shell-test");
    p["permission"] = json!("full");
    t.core.submit(&p).unwrap();
    let (s, _) = t.next().await;
    let args=json!({"command":"Write-Output ('数据' * 1500); Write-Output 'END-结果'; [Console]::Error.WriteLine('提示')"}).to_string();
    respond(s,"200 OK",json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[{"id":"ps","function":{"name":"shell","arguments":args}}]}}]})).await;
    let (s, body) = t.next().await;
    let result = body["messages"].as_array().unwrap().last().unwrap();
    assert_eq!(result["tool_call_id"], "ps");
    let text = result["content"].as_str().unwrap();
    assert!(text.contains("END-结果") && text.contains("提示"));
    let code = "```powershell\nWrite-Output 'END-结果'\n```";
    respond(s,"200 OK",json!({"choices":[{"finish_reason":"stop","message":{"content":[{"type":"text","text":"结果：\n"},{"type":"reasoning","text":"private-marker"},{"type":"text","text":code}]}}]})).await;
    t.finish().await;
    let items = t.items();
    let tool = &items[1];
    assert_eq!(tool["activity"]["more"], true);
    assert_eq!(tool["body"].as_str().unwrap().chars().count(), 2600);
    let id = tool["id"].clone();
    assert!(handle(
        t.core.clone(),
        "tool_output",
        json!({"sid":"other","id":id})
    )
    .await
    .is_err());
    assert_eq!(
        handle(t.core.clone(), "tool_output", json!({"sid":"s","id":id}))
            .await
            .unwrap(),
        text
    );
    assert_eq!(items[2]["body"], format!("结果：\n{code}"));
}

#[tokio::test]
async fn partial_file_arguments_are_progress_only_until_a_valid_completion() {
    let t = Fixture::new().await;
    let mut p = t.item("draft");
    p["permission"] = json!("full");
    t.core.submit(&p).unwrap();
    let (mut stream, _) = t.next().await;
    let first =
        json!({"choices":[{"delta":{"content":"准备页面","reasoning_summary":"正在核对"}}]});
    let call = json!({"choices":[{"delta":{"tool_calls":[{
        "index":0,"id":"draft1","type":"function","function":{
            "name":"write_file", "arguments":json!({"path":"draft.html","text":"sensitive-draft".repeat(150)}).to_string()
        }
    }]}}]});
    stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {first}\n\ndata: {call}\n\n").as_bytes()).await.unwrap();
    t.wait_for(|| {
        t.core.live("s")["phase"]
            .as_str()
            .is_some_and(|p| p.starts_with("正在生成文件"))
    })
    .await;
    let live = t.core.live("s");
    assert_eq!(live["text"], "准备页面");
    assert!(live["phase"].as_str().unwrap().contains("KiB"));
    assert!(!live.to_string().contains("sensitive-draft"));
    assert!(!t.root.path().join("draft.html").exists());
    stream.write_all(b"data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"length\"}]}\n\ndata: [DONE]\n\n").await.unwrap();
    t.finish().await;
    assert!(!t.root.path().join("draft.html").exists());
    assert!(!t.items().to_string().contains("sensitive-draft"));
}

#[tokio::test]
async fn swarm_usage_question_goes_to_one_tool_free_main_request() {
    let t = Fixture::new().await;
    let mut p = t.item("command-question");
    p["permission"] = json!("full");
    p["body"] = json!("/swarm 你是干啥的？");
    t.core.submit(&p).unwrap();
    let (socket, body) = t.next().await;
    assert!(body["tools"].as_array().is_none_or(Vec::is_empty));
    assert!(body.to_string().contains("你是干啥的"));
    answer(socket, "我可以协助分配任务。").await;
    t.finish().await;
    let items = t.items();
    assert_eq!(items.as_array().unwrap().len(), 2);
    assert_eq!(items[1]["body"], "我可以协助分配任务。");
}
