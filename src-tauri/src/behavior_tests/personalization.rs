use super::*;

#[tokio::test]
async fn instructions_are_explicit_private_bounded_and_conflict_checked() {
    let t = Fixture::new().await;
    let profile = |p| handle(t.core.clone(), "personalization", p);
    let file = t.root.path().join("AGENTS.md");
    assert!(profile(json!({})).await.unwrap()["text"].is_null());
    assert!(!file.exists());
    let text = "用简体中文，先写结论";
    profile(json!({"old":null,"text":text})).await.unwrap();
    assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
    assert!(profile(json!({"old":null,"text":"stale"})).await.is_err());
    assert!(profile(json!({"old":text,"text":"汉".repeat(35000)}))
        .await
        .is_err());
    assert_eq!(profile(json!({})).await.unwrap()["text"], text);
    assert!(!settings(&t.core.conn()).unwrap().prefs.files_only);
    t.core.submit(&t.item("turn")).unwrap();
    let (socket, body) = t.next().await;
    assert!(body["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains(text));
    assert_eq!(body["messages"][1]["content"], "turn");
    profile(json!({"old":text,"text":""})).await.unwrap();
    answer(socket, "ok").await;
    t.finish().await;
    t.core.submit(&t.item("next")).unwrap();
    let (socket, body) = t.next().await;
    assert!(!body.to_string().contains(text));
    answer(socket, "second").await;
    t.finish().await;
    let snapshot = handle(t.core.clone(), "history_export", json!({"sid":"s"}))
        .await
        .unwrap();
    assert!(!snapshot.to_string().contains(text));
    assert!(!snapshot.to_string().contains("private-marker"));
}

#[tokio::test]
async fn memory_is_scoped_stable_and_removed_only_after_successful_unpin() {
    let t = Fixture::new().await;
    let edit = |p| handle(t.core.clone(), "memory", p);
    let unpin = || handle(t.core.clone(), "unpin", json!({"project":"p"}));
    let file = t.root.path().join("memory/project-p.md");
    assert!(edit(json!({"scope":"project","project":"../a"}))
        .await
        .is_err());
    assert!(edit(json!({"scope":"project","project":""})).await.is_err());
    edit(json!({"scope":"global","old":null,"text":"Global-🌐"}))
        .await
        .unwrap();
    let note =
        |old: Value, text: &str| json!({"scope":"project","project":"p","old":old,"text":text});
    edit(note(Value::Null, "First-项目")).await.unwrap();
    assert!(edit(note(Value::Null, "conflict")).await.is_err());
    assert!(edit(note(json!("First-项目"), &"汉".repeat(6000)))
        .await
        .is_err());
    t.core.submit(&t.item("begin")).unwrap();
    let (socket, first) = t.next().await;
    let system = first["messages"][0]["content"].as_str().unwrap();
    assert!(system.contains("Global-🌐") && system.contains("First-项目"));
    assert!(unpin().await.is_err() && file.exists());
    edit(note(json!("First-项目"), "Second-项目"))
        .await
        .unwrap();
    respond(socket, "200 OK", json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[{"id":"a","function":{"name":"list_files","arguments":"{\"path\":\"\"}"}}]}}]})).await;
    let (socket, second) = t.next().await;
    assert_eq!(first["messages"][0], second["messages"][0]);
    assert_eq!(first["tools"], second["tools"]);
    answer(socket, "done").await;
    t.finish().await;
    t.core.submit(&t.item("again")).unwrap();
    let (socket, next) = t.next().await;
    assert!(next.to_string().contains("Second-项目"));
    answer(socket, "done").await;
    t.finish().await;
    assert!(
        !handle(t.core.clone(), "history_export", json!({"sid":"s"}))
            .await
            .unwrap()
            .to_string()
            .contains("Second-项目")
    );
    // Matching display names must not make two projects share a memory file.
    t.core
        .conn()
        .execute(
            "INSERT INTO projects VALUES ('sibling','temp','',?)",
            [t.root.path().join("other").to_str().unwrap()],
        )
        .unwrap();
    edit(json!({"scope":"project","project":"sibling","old":null,"text":"保留同名项目"}))
        .await
        .unwrap();
    unpin().await.unwrap();
    assert!(!file.exists());
    assert_eq!(
        std::fs::read_to_string(t.root.path().join("memory/project-sibling.md")).unwrap(),
        "保留同名项目"
    );
    assert_eq!(
        std::fs::read_to_string(t.root.path().join("memory/global.md")).unwrap(),
        "Global-🌐"
    );
    assert!(edit(note(Value::Null, "stale")).await.is_err());
    let mut standalone = t.item("other");
    standalone["project"] = json!("");
    t.core.submit(&standalone).unwrap();
    let (socket, other) = t.next().await;
    assert!(other.to_string().contains("Global-🌐") && !other.to_string().contains("Second-项目"));
    answer(socket, "done").await;
    t.finish().await;
    edit(json!({"scope":"global","old":"Global-🌐","text":" "}))
        .await
        .unwrap();
    assert!(!t.root.path().join("memory/global.md").exists());
}

#[tokio::test]
async fn exported_history_is_scoped_redacted_and_not_a_command() {
    let t = Fixture::new().await;
    t.seed(1);
    let export = |p| handle(t.core.clone(), "history_export", p);
    {
        let db = t.core.conn();
        db.execute(
            "UPDATE sessions SET summary='summary-marker' WHERE id='s'",
            [],
        )
        .unwrap();
        store::insert(&db,"s","job2","tool","read_file","/workflow []\n/secret demo\nAuthorization: Bearer fake-marker\napi_key=fictional-marker").unwrap();
        store::insert(&db, "s", "job2", "error", "failed", "terminal failure").unwrap();
    }
    let full = export(json!({"lookup":"s"})).await.unwrap();
    assert_eq!(full["count"], 6);
    let task = export(json!({"lookup":"job2"})).await.unwrap();
    assert_eq!(
        task,
        export(json!({"sid":"s","latest":true})).await.unwrap()
    );
    let log = task["text"].as_str().unwrap();
    assert!(log.contains("terminal failure") && log.contains("read_file"));
    assert!(log.lines().all(|s| s.starts_with("> ")));
    assert!(!log.contains("旧任务") && !full.to_string().contains("-marker"));
    assert!(export(json!({"sid":"no","job":"job2"})).await.is_err());
    assert!(export(json!({"lookup":"job"})).await.is_err());
    let fork = handle(t.core.clone(), "session", json!({"sid":"s","op":"fork"}))
        .await
        .unwrap();
    assert!(export(json!({"lookup":"job2"})).await.is_err());
    assert_eq!(
        export(json!({"sid":fork,"job":"job2"})).await.unwrap()["count"],
        2
    );
    handle(t.core.clone(), "session", json!({"sid":"s","op":"delete"}))
        .await
        .unwrap();
    assert!(export(json!({"sid":"s"})).await.is_err());
}

#[tokio::test]
async fn long_history_pages_do_not_drop_rows_or_split_utf8() {
    let t = Fixture::new().await;
    t.seed(1);
    store::insert(
        &t.core.conn(),
        "s",
        "huge",
        "user",
        "",
        &"汉字".repeat(60000),
    )
    .unwrap();
    let export = |p| handle(t.core.clone(), "history_export", p);
    let first = export(json!({"sid":"s"})).await.unwrap();
    assert_eq!(first["clipped"], true);
    assert_eq!(first["count"], 1);
    let rest = export(json!({"sid":"s", "before":first["before"]}))
        .await
        .unwrap();
    assert_eq!(rest["count"], 4);
    assert!(rest["before"].is_null());
}
