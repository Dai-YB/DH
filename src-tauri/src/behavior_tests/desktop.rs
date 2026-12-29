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
