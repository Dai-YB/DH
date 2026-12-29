use super::*;

#[tokio::test]
async fn oversized_first_answer_can_be_compacted_without_losing_original() {
    let t = Fixture::new().await;
    t.seed(1);
    let original = format!("START{}END", "源码🌿".repeat(500_000));
    t.core
        .conn()
        .execute(
            "UPDATE messages SET body=? WHERE body='原始结果'",
            [&original],
        )
        .unwrap();
    t.core.submit(&t.item("new-input")).unwrap();
    let (socket, summary) = t.next().await;
    let text = summary["messages"].to_string();
    assert!(text.contains("START") && text.contains("END") && text.contains("省略中段"));
    assert!(!text.contains("new-input") && text.len() < 20000);
    answer(socket, "old result checkpoint").await;
    let (socket, req) = t.next().await;
    let text = req["messages"].to_string();
    assert!(
        text.contains("old result checkpoint")
            && text.contains("最近回复")
            && text.contains("new-input")
    );
    answer(socket, "new-result").await;
    t.finish().await;
    let saved: String = t
        .core
        .conn()
        .query_row(
            "SELECT body FROM messages WHERE kind='assistant' ORDER BY id LIMIT 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(saved, original);
    assert_eq!(
        t.items().as_array().unwrap().last().unwrap()["body"],
        "new-result"
    );
}

#[tokio::test]
async fn turn_preview_and_bookmarks_are_scoped_bounded_and_persistent() {
    let t = Fixture::new().await;
    t.seed(1);
    let rows = t.items();
    let first = rows[0]["id"].as_i64().unwrap();
    let reply = rows[1]["id"].as_i64().unwrap();
    let cmd = |name, sid: &str, id, saved| {
        handle(
            t.core.clone(),
            name,
            json!({"sid":sid,"id":id,"saved":saved}),
        )
    };
    assert!(cmd("turn_preview", "other", first, false).await.is_err());
    assert!(cmd("turn_bookmark", "s", reply, true).await.is_err());
    assert!(cmd("turn_bookmark", "other", first, true).await.is_err());
    assert_eq!(
        cmd("turn_preview", "s", first, false).await.unwrap()["reply"],
        "原始结果"
    );
    t.core
        .conn()
        .execute(
            "UPDATE messages SET kind='tool',body='not a reply' WHERE id=?",
            [reply],
        )
        .unwrap();
    assert!(cmd("turn_preview", "s", first, false).await.unwrap()["reply"].is_null());
    t.core
        .conn()
        .execute(
            "UPDATE messages SET kind='assistant',body=? WHERE id=?",
            params!["🌿".repeat(100_000), reply],
        )
        .unwrap();
    assert_eq!(
        cmd("turn_preview", "s", first, false).await.unwrap()["reply"]
            .as_str()
            .unwrap()
            .chars()
            .count(),
        440
    );
    for _ in 0..2 {
        assert_eq!(cmd("turn_bookmark", "s", first, true).await.unwrap(), true);
    }
    let db = store::open(&t.root.path().join("dh.sqlite")).unwrap();
    db.execute(
        "UPDATE messages SET body='token=example-value' WHERE id=?",
        [first],
    )
    .unwrap();
    let turns = history_export::turns(&db, "s", i64::MAX).unwrap();
    assert_eq!(turns[0]["saved"], true);
    assert_eq!(turns[0]["label"], "[敏感字段已隐藏]");
    assert_eq!(
        history_export::turn_preview(&db, "s", first).unwrap()["prompt"],
        turns[0]["label"]
    );
    assert_eq!(
        history_export::bookmarks(&db, "s").unwrap()[0]["label"],
        turns[0]["label"]
    );
    assert_eq!(
        history_export::bookmarks(&db, "s")
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        cmd("turn_bookmark", "s", first, false).await.unwrap(),
        false
    );
    assert_eq!(history_export::bookmarks(&db, "s").unwrap(), json!([]));
    cmd("turn_bookmark", "s", first, true).await.unwrap();
    db.execute("DELETE FROM sessions WHERE id='s'", []).unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM turn_bookmarks", [], |r| r
            .get::<_, usize>(0))
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn rail_window_keeps_absolute_turn_numbers_for_long_histories() {
    let t = Fixture::new().await;
    t.seed(1);
    let db = t.core.conn();
    db.execute("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000) INSERT INTO messages(sid,kind,body,label) SELECT 's','user','prompt '||i,'' FROM n",[]).unwrap();
    let recent = history_export::turns(&db, "s", i64::MAX).unwrap();
    assert_eq!(recent.as_array().unwrap().len(), 256);
    assert_eq!(recent[255]["number"], 10002);
    let past = history_export::turns(&db, "s", 5000).unwrap();
    assert_eq!(past[127]["id"], 5000);
    assert_eq!(past[127]["number"], 4998);
    assert_eq!(past[127]["label"], "prompt 4996");
}

#[test]
fn dense_generics_and_multibyte_comparisons_keep_exact_text() {
    let source = "Vec<Vec<T>> < 9 && 值 < 10🌿\n".repeat(90000);
    assert_eq!(provider::visible_text(&source), source);
    assert_eq!(
        provider::visible_text("显示<think>隐私</think>正文"),
        "显示正文"
    );
    assert!(context::check_size(&"\n".repeat(512), 1024).is_err());
    context::check_size(&"\n".repeat(511), 1024).unwrap();
}

async fn raw(protocol: &str, mime: &str, body: &str) -> Value {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.models[0].protocol = protocol.into();
    cfg.prefs.retries = 0;
    // Gemini requires a key even for loopback. Supply a dummy value directly to
    // the request so protocol tests never need to store credentials.
    let direct = if protocol == "gemini" {
        let core = t.core.clone();
        let m = cfg.models.remove(0);
        Some(tokio::spawn(async move {
            provider::request(
                &core.http,
                &m,
                "loopback-fixture",
                "",
                &mut Vec::new(),
                &[],
                |_| {},
            )
            .await
            .unwrap()
            .text
        }))
    } else {
        configure(&t.core, &json!({"settings":cfg})).unwrap();
        t.core.submit(&t.item("format")).unwrap();
        None
    };
    let (mut socket, _) = t.next().await;
    socket
        .write_all(
            format!("HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nConnection: close\r\n\r\n")
                .as_bytes(),
        )
        .await
        .unwrap();
    socket.write_all(body.as_bytes()).await.unwrap();
    drop(socket);
    if let Some(direct) = direct {
        return json!({"body":direct.await.unwrap()});
    }
    t.finish().await;
    t.items()[1].clone()
}

#[tokio::test]
async fn text_blocks_named_events_ndjson_and_mislabeled_json() {
    let chat = json!({"choices":[{"finish_reason":"stop","message":{"content":["开头",{"type":"text","text":{"value":"中"}},{"type":"reasoning","text":"secret"},{"type":"output_json","json":{"k":1}},{"type":"refusal","refusal":"结束"}]}}]});
    let r = raw("chat", "text/event-stream", &format!("\u{feff}  {chat}")).await;
    assert_eq!(r["body"], "开头中{\"k\":1}结束");
    let r=raw("chat","application/x-ndjson","{\"choices\":[{\"delta\":{\"content\":\"开始\"}}]}\r\n{\"choices\":[{\"message\":{\"content\":\"开始🌿\"},\"finish_reason\":\"stop\"}]}").await;
    assert_eq!(r["body"], "开始🌿");
    let r=raw("responses","application/json",": ping\r\n\r\nevent: response.content_part.done\r\ndata: {\"part\":{\"type\":\"output_text\",\"text\":\"正文\"}}\r\n\r\nevent: response.completed\r\ndata: {\"response\":{\"status\":\"completed\"}}").await;
    assert_eq!(r["body"], "正文");
    let r=raw("anthropic","text/event-stream","event: content_block_delta\ndata: {\"delta\":\ndata: {\"type\":\"text_delta\",\"text\":\"ABC\"}}\n\nevent: message_stop\ndata: {}\n\n").await;
    assert_eq!(r["body"], "ABC");
    let r=raw("gemini","application/json", &json!([{"candidates":[{"content":{"parts":[{"thought":true,"text":"secret"},{"executableCode":{"language":"PYTHON","code":"print(7)"}}]}}]},{"candidates":[{"content":{"parts":[{"codeExecutionResult":{"output":"7"}}]},"finishReason":"STOP"}]}]).to_string()).await;
    assert_eq!(
        r["body"],
        "\n\n```python\nprint(7)\n```\n\n```text\n7\n```\n"
    );
}

#[tokio::test]
async fn expanded_json_and_truncated_tools_are_rejected() {
    for input in [
        format!("{}0{}", "[".repeat(60), "]".repeat(60)),
        format!("[{}0]", "0,".repeat(110000)),
    ] {
        let r = raw("chat", "application/json", &input).await;
        assert_eq!(r["kind"], "error");
        assert!(r["body"].as_str().unwrap().contains("嵌套过深"));
    }
    let r=raw("chat","application/json", &json!({"choices":[{"message":{"tool_calls":[{"id":"a","function":{"name":"list_files","arguments":"{}"}}]},"finish_reason":"length"}]}).to_string()).await;
    assert_eq!(r["kind"], "error");
}

#[tokio::test]
async fn oversized_filtered_response_releases_slot_and_next_turn_succeeds() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.models[0].protocol = "responses".into();
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    t.core.submit(&t.item("large")).unwrap();
    let (mut socket, _) = t.next().await;
    socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"<think>private-fixture\"}\n\n").await.unwrap();
    let frame = format!(
        "data: {}\n\n",
        json!({"type":"response.output_text.delta","delta":"x".repeat(1024 * 1024)})
    );
    for _ in 0..8 {
        socket.write_all(frame.as_bytes()).await.unwrap();
    }
    // No [DONE] and the connection is still open: the size guard must end the turn.
    t.finish().await;
    let items = t.items();
    assert_eq!(items[1]["kind"], "error");
    assert!(items[1]["body"].as_str().unwrap().contains("8 MiB"));
    assert!(!items.to_string().contains("private-fixture"));
    t.core.submit(&t.item("recover")).unwrap();
    let (next, body) = t.next().await;
    assert!(!body.to_string().contains("private-fixture"));
    respond(
        next,
        "200 OK",
        json!({"status":"completed","output_text":"已恢复🌿"}),
    )
    .await;
    t.finish().await;
    assert_eq!(t.items()[3]["body"], "已恢复🌿");
}

#[tokio::test]
async fn long_sse_wire_overhead_does_not_truncate_small_answer() {
    let line = format!(
        "data: {}\n\n",
        json!({"id":"x".repeat(900),"choices":[{"delta":{"content":"中"}}]})
    );
    let wire = line.repeat(10000) + "data: [DONE]\n\n";
    assert!(wire.len() > 8 * 1024 * 1024);
    let result = raw("chat", "text/event-stream", &wire).await;
    assert_eq!(result["body"], "中".repeat(10000));
}
