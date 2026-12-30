use super::*;
#[tokio::test]
async fn desktop_no_longer_exposes_interactive_terminal_ipc() {
    let t = Fixture::new().await;
    for cmd in [
        "terminal_open",
        "agent_open",
        "terminal_write",
        "agent_frame",
    ] {
        assert!(handle(
            t.core.clone(),
            cmd,
            json!({"project":"p","cols":100,"rows":28})
        )
        .await
        .is_err());
    }
}
#[tokio::test]
async fn session_delete_handles_live_archived_and_queued_chats() {
    let t = Fixture::new().await;
    let action = |op: &str| handle(t.core.clone(), "session", json!({"sid":"s","op":op}));
    t.core.submit(&t.item("first")).unwrap();
    let (socket, _) = t.next().await;
    assert!(action("archive").await.is_err());
    assert!(action("delete").await.is_err());
    t.core.submit(&t.item("second")).unwrap();
    t.core
        .queue(&json!({"sid":"s","id":"","op":"pause"}))
        .unwrap();
    answer(socket, "first reply").await;
    t.finish().await;
    assert!(action("delete").await.is_err());
    t.core
        .queue(&json!({"sid":"s","id":"second","op":"remove"}))
        .unwrap();
    assert_eq!(
        store::index(&t.core.conn()).unwrap()["sessions"][0]["paused"],
        false
    );
    action("archive").await.unwrap();
    let idx = store::index(&t.core.conn()).unwrap();
    assert_eq!(idx["sessions"][0]["project"], "p");
    assert_eq!(idx["sessions"][0]["archived"], true);
    action("restore").await.unwrap();
    action("delete").await.unwrap();
    assert!(action("delete").await.is_err());
    assert_eq!(t.items(), json!([]));
    t.seed(1);
    action("archive").await.unwrap();
    action("delete").await.unwrap();
    assert_eq!(t.items(), json!([]));
    assert!(store::project(&t.core.conn(), "p").is_ok());
}

#[tokio::test]
async fn saved_artifacts_are_versioned_and_read_only_through_the_owning_turn() {
    let t = Fixture::new().await;
    let data = &t.core.data;
    for sid in ["s", "other"] {
        t.core
            .conn()
            .execute(
                "INSERT INTO sessions(id,title,updated) VALUES (?,'files',1)",
                [sid],
            )
            .unwrap();
    }
    for name in ["../a.html", "foo\\a.svg", "a.cmd", "a\u{202e}.html"] {
        assert!(artifacts::save(data, "s", name, "test").await.is_err());
    }
    assert!(artifacts::save(data, "../s", "a.html", "x").await.is_err());
    let mut messages = Vec::new();
    for body in ["<h1>one</h1>", "<svg>two</svg>"] {
        let receipt = artifacts::save(data, "s", "我的 页面.html", body)
            .await
            .unwrap();
        let mut activity = json!({"name":"save_artifact","ok":true});
        let reply = artifacts::record(&mut activity, &receipt).unwrap();
        assert!(!reply.contains(activity["artifact"].as_str().unwrap()));
        let message = store::insert_record(
            &t.core.conn(),
            "s",
            "job",
            "tool",
            "save_artifact",
            &reply,
            Some(activity.clone()),
        )
        .unwrap();
        let file = data
            .join("artifacts")
            .join("s")
            .join(activity["artifact"].as_str().unwrap())
            .join("我的 页面.html");
        messages.push((message, body, file));
        assert!(handle(
            t.core.clone(),
            "artifact_read",
            json!({"sid":"other","message":message})
        )
        .await
        .is_err());
        let content = handle(
            t.core.clone(),
            "artifact_read",
            json!({"sid":"s","message":message,"path":"dh.sqlite"}),
        )
        .await
        .unwrap();
        assert_eq!(content, body);
    }
    {
        let mut db = t.core.conn();
        let tx = db.transaction().unwrap();
        store::fork(&tx, "s", "branched", store::Boundary::All).unwrap();
        tx.commit().unwrap();
    }
    let copy: i64 = t
        .core
        .conn()
        .query_row(
            "SELECT min(id) FROM messages WHERE sid='branched'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    t.core.manage_session("s", "delete").unwrap();
    assert_eq!(
        artifacts::open(&t.core, "branched", copy, false)
            .await
            .unwrap(),
        messages[0].1
    );
    t.core.manage_session("branched", "archive").unwrap();
    assert!(t
        .core
        .delete_archived(&[json!("branched"), json!("other")], None)
        .is_err());
    assert!(messages[0].2.exists());
    let unknown = messages[0].2.with_file_name("keep.txt");
    std::fs::write(&unknown, "not generated").unwrap();
    std::fs::write(&messages[1].2, "edited outside DH").unwrap();
    t.core.delete_archived(&[json!("branched")], None).unwrap();
    assert!(!messages[0].2.exists());
    assert!(messages[1].2.exists() && unknown.exists());
}

#[tokio::test]
async fn archive_delete_is_scoped_atomic_and_preserves_projects() {
    let t = Fixture::new().await;
    t.seed(1);
    t.core.manage_session("s", "archive").unwrap();
    t.core.conn().execute_batch(
        "INSERT INTO sessions(id,title,archived) VALUES ('other','standalone',1),('current','live',0);",
    ).unwrap();
    let remove = |ids: Value, project: Value| {
        handle(
            t.core.clone(),
            "delete_archived",
            json!({"ids":ids,"project":project}),
        )
    };
    for (ids, project) in [
        (json!(["s", "current"]), Value::Null),
        (json!(["s", "other"]), json!("p")),
        (json!(["s", "s"]), Value::Null),
        (json!(["s", "missing"]), Value::Null),
    ] {
        assert!(remove(ids, project).await.is_err());
        assert_eq!(t.items().as_array().unwrap().len(), 4);
    }
    t.core.manage_session("s", "restore").unwrap();
    assert!(remove(json!(["s"]), json!("p")).await.is_err());
    t.core.manage_session("s", "archive").unwrap();
    remove(json!(["s"]), json!("p")).await.unwrap();
    assert_eq!(t.items(), json!([]));
    assert!(store::project(&t.core.conn(), "p").is_ok());
    remove(json!(["other"]), Value::Null).await.unwrap();
    let remaining: i64 = t
        .core
        .conn()
        .query_row(
            "SELECT count(*) FROM sessions WHERE id='current'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(remaining, 1);
}
