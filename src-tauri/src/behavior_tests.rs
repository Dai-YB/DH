mod client;
#[cfg(desktop)]
mod desktop;
mod interaction;
mod long_context;
mod model_connections;
mod personalization;
mod scheduler;
use super::*;
use std::time::Duration;
use tempfile::TempDir;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::{sleep, timeout},
};

// A loopback provider lets tests inspect real requests, hold one open and force a retry.
struct Fixture {
    root: TempDir,
    core: Arc<Core>,
    server: TcpListener,
    model: String,
}
impl Fixture {
    async fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let core = Core::new(None, root.path().into()).unwrap();
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let model = id();
        let url = format!("http://{}/v1", server.local_addr().unwrap());
        configure(&core,&json!({"settings":{"models":[{"id":model,"name":"Test","model":"sample","protocol":"chat","limit":4096,"output":512,"parallel":1,"tools":true,"url":url}],"default":model,"delegates":true,"theme":"system"}})).unwrap();
        core.conn()
            .execute(
                "INSERT INTO projects VALUES ('p','temp','',?)",
                [root.path().canonicalize().unwrap().to_str().unwrap()],
            )
            .unwrap();
        Self {
            root,
            core,
            server,
            model,
        }
    }
    fn item(&self, name: &str) -> Value {
        json!({"sid":"s","id":name,"body":name,"permission":"ask","model":self.model,"role":"","project":"p"})
    }
    fn seed(&self, amount: usize) {
        let db = self.core.conn();
        db.execute(
            "INSERT INTO sessions(id,model,title,project,updated) VALUES('s',?,'Test','p',0)",
            [&self.model],
        )
        .unwrap();
        for (role, text) in [
            ("user", "旧任务".repeat(amount)),
            ("assistant", "原始结果".into()),
            ("user", "最近输入".into()),
            ("assistant", "最近回复".into()),
        ] {
            store::insert(&db, "s", "seed", role, "", &text).unwrap();
        }
    }
    async fn next(&self) -> (TcpStream, Value) {
        timeout(Duration::from_secs(5), async {
            let (mut stream, _) = self.server.accept().await.unwrap();
            let mut data = vec![];
            loop {
                let n = stream.read_buf(&mut data).await.unwrap();
                assert!(n > 0);
                if let Some(pos) = data.windows(4).position(|x| x == b"\r\n\r\n") {
                    if let Ok(body) = serde_json::from_slice(&data[pos + 4..]) {
                        return (stream, body);
                    }
                }
            }
        })
        .await
        .unwrap()
    }
    async fn wait_for(&self, condition: impl Fn() -> bool) {
        timeout(Duration::from_secs(5), async {
            while !condition() {
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
    }
    async fn finish(&self) {
        self.wait_for(|| self.core.live("s")["phase"].is_null())
            .await
    }
    fn items(&self) -> Value {
        store::page(&self.core.conn(), "s", i64::MAX).unwrap()["items"].clone()
    }
}
async fn respond(mut socket: TcpStream, status: &str, value: Value) {
    let raw = value.to_string();
    socket.write_all(format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{raw}",raw.len()).as_bytes()).await.unwrap();
}
async fn answer(socket: TcpStream, text: &str) {
    respond(socket,"200 OK",json!({"choices":[{"finish_reason":"stop","message":{"content":text,"reasoning_content":"private-marker"}}]})).await;
}
#[cfg(windows)]
#[tokio::test]
async fn desktop_exit_protects_active_jobs_but_allows_paused_work() {
    let t = Fixture::new().await;
    store::enqueue(&mut t.core.conn(), &t.item("still active")).unwrap();
    t.core.kick("s".into()).unwrap();
    let (socket, _) = t.next().await;
    let error = handle(t.core.clone(), "exit_app", json!({}))
        .await
        .unwrap_err();
    assert!(error.to_string().contains("任务运行中"));
    assert!(!*t.core.exiting.try_read().unwrap());
    answer(socket, "finished after close attempt").await;
    t.finish().await;
    store::enqueue(&mut t.core.conn(), &t.item("saved")).unwrap();
    t.core
        .conn()
        .execute("UPDATE sessions SET paused=1 WHERE id='s'", [])
        .unwrap();
    t.core.ensure_no_active_tasks().unwrap();
    assert!(t.core.ensure_idle().is_err());
    *t.core.exiting.write().await = true;
    assert!(handle(t.core.clone(), "exit_app", json!({})).await.is_ok());
    assert!(handle(t.core.clone(), "platform", json!({})).await.is_err());
}

#[cfg(windows)]
#[tokio::test]
async fn release_guard_and_queued_files_only_policy() {
    let t = Fixture::new().await;
    t.core.ensure_idle().unwrap();
    assert!(handle(t.core.clone(), "update_check", json!({}))
        .await
        .is_err());
    assert!(handle(
        t.core.clone(),
        "project",
        json!({"item":{"path":t.root.path()}})
    )
    .await
    .is_err());
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.prefs.files_only = true;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let mut p = t.item("restricted");
    p["permission"] = json!("full");
    store::enqueue(&mut t.core.conn(), &p).unwrap();
    assert!(t.core.ensure_idle().is_err());
    cfg.prefs.files_only = false;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    t.core.kick("s".into()).unwrap();
    let (socket, req) = t.next().await;
    let tools = req["tools"].to_string();
    assert!(tools.contains("write_file") && tools.contains("read_file"));
    assert!(!tools.contains("shell") && !tools.contains("git") && !tools.contains("mcp"));
    assert!(t.core.ensure_idle().is_err());
    answer(socket, "done").await;
    t.finish().await;
    t.core.ensure_idle().unwrap();
}

#[tokio::test]
async fn independent_projects_do_not_block_each_other() {
    let t = Fixture::new().await;
    let remote = t.core.lock_project("ssh").await;
    let local = timeout(Duration::from_secs(1), t.core.lock_project("local"))
        .await
        .unwrap();
    assert!(
        timeout(Duration::from_millis(40), t.core.lock_project("ssh"))
            .await
            .is_err()
    );
    drop((remote, local));
    let _again = timeout(Duration::from_secs(1), t.core.lock_project("ssh"))
        .await
        .unwrap();
}

#[tokio::test]
async fn settings_save_keeps_active_endpoint_limit() {
    let t = Fixture::new().await;
    t.core.submit(&t.item("one")).unwrap();
    let (first, _) = t.next().await;
    let cfg = settings(&t.core.conn()).unwrap();
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let mut other = t.item("two");
    other["sid"] = json!("other");
    t.core.submit(&other).unwrap();
    assert!(timeout(Duration::from_millis(150), t.server.accept())
        .await
        .is_err());
    answer(first, "first ok").await;
    let (second, _) = t.next().await;
    answer(second, "second ok").await;
    t.wait_for(|| t.core.live("other")["phase"].is_null()).await;
    t.finish().await;
}

#[tokio::test]
async fn parallel_delegations_refill_slots_and_pair_results_by_call_id() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.child_limit = 2;
    cfg.models[0].parallel = 4;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    t.core.submit(&t.item("delegate three")).unwrap();
    let (socket, _) = t.next().await;
    let calls:Vec<_>=(1..=3).map(|n|json!({"id":format!("c{n}"),"function":{"name":"delegate","arguments":json!({"role":"general","prompt":format!("work-{n}")}).to_string()}})).collect();
    respond(
        socket,
        "200 OK",
        json!({"choices":[{"message":{"tool_calls":calls},"finish_reason":"tool_calls"}]}),
    )
    .await;
    let (one, req) = t.next().await;
    let (two, _) = t.next().await;
    let (slow, fast) = if req["messages"].to_string().contains("work-1") {
        (one, two)
    } else {
        (two, one)
    };
    assert!(timeout(Duration::from_millis(150), t.server.accept())
        .await
        .is_err());
    answer(fast, "result-2").await;
    let (third, req) = t.next().await;
    assert!(req["messages"].to_string().contains("work-3"));
    assert!(!req["tools"].to_string().contains("delegate"));
    answer(third, "result-3").await;
    answer(slow, "result-1").await;
    let (parent, req) = t.next().await;
    let results: Vec<_> = req["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["role"] == "tool")
        .collect();
    assert_eq!(results.len(), 3);
    for (n, item) in (1..=3).zip(results) {
        assert_eq!(item["tool_call_id"], format!("c{n}"));
        assert_eq!(item["content"], format!("result-{n}"));
    }
    answer(parent, "three done").await;
    t.finish().await;
}

#[tokio::test]
async fn stopping_workflow_releases_child_slots_and_skips_dependents() {
    let t = Fixture::new().await;
    let mut p = t.item("stop-flow");
    p["body"] = json!(format!(
        "/workflow {}",
        json!([{"role":"general","prompt":"hold"},{"role":"reviewer","prompt":"must not run","after":[0]}])
    ));
    t.core.submit(&p).unwrap();
    let (_socket, _) = t.next().await;
    assert_eq!(t.core.index().unwrap()["sessions"][0]["job"], "stop-flow");
    assert!(t.core.stop("s", "previous-turn").is_err());
    t.core.stop("s", "stop-flow").unwrap();
    t.finish().await;
    assert!(t.core.live("s")["requests"].as_array().unwrap().is_empty());
    let mut next = t.item("replacement");
    next["role"] = json!("general");
    t.core.submit(&next).unwrap();
    let (socket, req) = t.next().await;
    assert!(req["messages"].to_string().contains("replacement"));
    answer(socket, "ok").await;
    t.finish().await;
}

#[tokio::test]
async fn workflow_fills_idle_slots_before_slow_sibling_finishes() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.child_limit = 2;
    cfg.models[0].parallel = 3;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let mut p = t.item("workflow");
    let tasks = json!([{"role":"explore","prompt":"slow-1"},{"role":"reviewer","prompt":"fast-2"},{"role":"coder","prompt":"dependent-3","after":[1]}]);
    p["body"] = json!(format!("/workflow {tasks}"));
    t.core.submit(&p).unwrap();
    let (a, req) = t.next().await;
    let (b, _) = t.next().await;
    let (slow, fast) = if req["messages"].to_string().contains("slow-1") {
        (a, b)
    } else {
        (b, a)
    };
    answer(fast, "step-two-result").await;
    let (next, req) = t.next().await;
    assert!(req["messages"].to_string().contains("step-two-result"));
    answer(next, "step-three-result").await;
    answer(slow, "step-one-result").await;
    t.finish().await;
    let items = t.items();
    let text = items.as_array().unwrap().last().unwrap()["body"]
        .as_str()
        .unwrap();
    assert!(text.find("step-one-result").unwrap() < text.find("step-three-result").unwrap());
}

#[tokio::test]
async fn stale_queue_jump_does_not_stop_a_different_turn() {
    let t = Fixture::new().await;
    t.core.submit(&t.item("in-progress")).unwrap();
    let (first, _) = t.next().await;
    t.core.submit(&t.item("queued")).unwrap();
    let p = json!({"sid":"s","op":"now","running":"old","id":"queued"});
    assert!(t.core.queue(&p).is_err());
    assert_eq!(t.core.live("s")["running"], "in-progress");
    let rev = t.core.live("s")["revision"].as_u64().unwrap();
    answer(first, "ok").await;
    let (second, _) = t.next().await;
    assert_ne!(t.core.live("s")["revision"], rev);
    answer(second, "ok").await;
    t.finish().await;
}

#[tokio::test]
async fn preferences_round_trip_and_validate() {
    let t = Fixture::new().await;
    let initial = settings(&t.core.conn()).unwrap().prefs;
    assert_eq!(initial.permission, "ask");
    assert_eq!(initial.delivery, "queue");
    assert!(initial.auto_compact);
    let mut patch = json!({"theme":"dark","shortcut":"ctrl","prefs":{"threshold":70,"ui_size":18,"delivery":"now","permission":"read","auto_compact":false,"appearance":{"terminal_size":15}}});
    handle(t.core.clone(), "preferences", patch.clone())
        .await
        .unwrap();
    patch["prefs"]["threshold"] = json!(101);
    assert!(handle(t.core.clone(), "preferences", patch).await.is_err());
    let db = rusqlite::Connection::open(t.root.path().join("dh.sqlite")).unwrap();
    let saved = settings(&db).unwrap();
    assert_eq!(
        (
            saved.prefs.threshold,
            saved.prefs.ui_size,
            saved.prefs.code_size
        ),
        (70, 18, 13)
    );
    assert!(!saved.prefs.auto_compact);
    assert!(json!(saved.prefs.appearance).get("terminal_size").is_none());
    assert_eq!(saved.prefs.delivery, "now");
    assert_eq!(saved.models[0].id, t.model);
    assert_eq!(saved.shortcut, "ctrl");
}
#[tokio::test]
async fn direct_delivery_cancels_only_current_turn_and_preserves_queue() {
    let t = Fixture::new().await;
    t.core.submit(&t.item("first")).unwrap();
    let (_pending, _) = t.next().await;
    t.core.submit(&t.item("later")).unwrap();
    let mut p = t.item("urgent");
    p["delivery"] = json!("now");
    p["running"] = json!("first");
    t.core.submit(&p).unwrap();
    let (socket, request) = t.next().await;
    assert_eq!(
        request["messages"].as_array().unwrap().last().unwrap()["content"],
        "urgent"
    );
    answer(socket, "immediate ok").await;
    let (socket, request) = t.next().await;
    assert_eq!(
        request["messages"].as_array().unwrap().last().unwrap()["content"],
        "later"
    );
    answer(socket, "queue ok").await;
    t.finish().await;
    assert_eq!(t.items()[1]["kind"], "interrupted");
    assert_eq!(t.items()[5]["body"], "queue ok");
}
#[tokio::test]
async fn stale_or_paused_delivery_never_interrupts() {
    let t = Fixture::new().await;
    let mut db = t.core.conn();
    store::enqueue(&mut db, &t.item("active")).unwrap();
    store::claim(&mut db, "s").unwrap().unwrap();
    let mut msg = t.item("stale");
    msg["delivery"] = json!("now");
    msg["running"] = json!("different");
    assert!(!store::enqueue(&mut db, &msg).unwrap().1);
    store::edit_queue(&mut db, &json!({"sid":"s","id":"","op":"pause"})).unwrap();
    msg["id"] = json!("paused");
    msg["running"] = json!("active");
    assert!(!store::enqueue(&mut db, &msg).unwrap().1);
    msg["permission"] = json!("unknown");
    msg["id"] = json!("bad");
    assert!(store::enqueue(&mut db, &msg).is_err());
    assert_eq!(store::index(&db).unwrap()["sessions"][0]["paused"], true);
}
#[tokio::test]
async fn access_modes_control_real_file_writes_and_read_only_roles() {
    let t = Fixture::new().await;
    for (access, role) in [
        ("read", ""),
        ("full", "explore"),
        ("full", "reviewer"),
        ("ask", ""),
        ("full", ""),
    ] {
        let mut p = t.item(&format!("{access}-{role}"));
        p["permission"] = json!(access);
        p["role"] = json!(role);
        t.core.submit(&p).unwrap();
        let (socket, req) = t.next().await;
        let tools = req["tools"].to_string();
        let write = role.is_empty() && access != "read";
        assert_eq!(tools.contains("write_file"), write);
        assert_eq!(tools.contains("shell"), cfg!(desktop) && write);
        if !write {
            answer(socket, "read only").await;
        } else {
            let args = json!({"path":"note.txt","text":"saved"}).to_string();
            respond(socket,"200 OK",json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[{"id":"w","function":{"name":"write_file","arguments":args}}]}}]})).await;
            if access == "ask" {
                t.wait_for(|| t.core.live("s")["requests"][0]["id"].is_string())
                    .await;
                let q = t.core.live("s");
                t.core
                    .answer(
                        "s",
                        q["requests"][0]["id"].as_str().unwrap(),
                        false,
                        Value::Null,
                    )
                    .unwrap();
            }
            let (socket, req) = t.next().await;
            assert_eq!(
                req["messages"].as_array().unwrap().last().unwrap()["content"]
                    .as_str()
                    .unwrap()
                    .contains("写入成功"),
                access == "full"
            );
            answer(socket, "done").await;
        }
        t.finish().await;
        assert_eq!(
            t.root.path().join("note.txt").exists(),
            write && access == "full"
        );
    }
}
#[tokio::test]
async fn automatic_checkpoint_keeps_tail_and_never_replays_hidden_text() {
    let t = Fixture::new().await;
    t.seed(1000);
    t.core.submit(&t.item("unanswered")).unwrap();
    let (socket, summary) = t.next().await;
    assert!(summary["tools"].is_null());
    assert!(summary.to_string().contains("旧任务"));
    assert!(!summary.to_string().contains("unanswered"));
    assert!(!summary.to_string().contains("最近输入"));
    answer(socket, "<think>not-public</think>checkpoint").await;
    let (socket, request) = t.next().await;
    let data = request["messages"].to_string();
    for s in ["checkpoint", "最近输入", "最近回复", "unanswered"] {
        assert!(data.contains(s), "{data}")
    }
    for s in ["旧任务", "private-marker", "not-public"] {
        assert!(!data.contains(s))
    }
    answer(socket, "final").await;
    t.finish().await;
    let items = t.items();
    assert!(items[0]["body"].as_str().unwrap().contains("旧任务"));
    assert_eq!(items.as_array().unwrap().last().unwrap()["body"], "final");
    let reloaded = context::History::load(&t.core.conn(), "s").unwrap();
    assert!(reloaded.messages[0]["content"]
        .as_str()
        .unwrap()
        .contains("checkpoint"));
}
#[tokio::test]
async fn explicit_overflow_retries_once_with_smaller_context() {
    let t = Fixture::new().await;
    t.seed(60);
    t.core.submit(&t.item("latest")).unwrap();
    let (socket, original) = t.next().await;
    respond(
        socket,
        "400 Bad Request",
        json!({"error":{"code":"context_length_exceeded"}}),
    )
    .await;
    let (socket, summary) = t.next().await;
    assert!(!summary.to_string().contains("latest"));
    answer(socket, "short summary").await;
    let (socket, retry) = t.next().await;
    assert!(retry.to_string().len() < original.to_string().len());
    assert!(retry.to_string().contains("latest"));
    respond(
        socket,
        "400 Bad Request",
        json!({"error":{"code":"context_length_exceeded"}}),
    )
    .await;
    t.finish().await;
    assert!(t.items().to_string().contains("上下文已满"));
}
#[tokio::test]
async fn manual_compaction_is_exclusive_and_non_destructive_on_failure() {
    let t = Fixture::new().await;
    t.seed(80);
    let initial = t.items();
    let core = t.core.clone();
    let run = tokio::spawn(async move { core.compact("s").await });
    let (socket, _) = t.next().await;
    assert!(t.core.compact("s").await.is_err());
    answer(socket, &"oversized".repeat(600)).await;
    assert!(run.await.unwrap().is_err());
    assert_eq!(initial, t.items());
    assert_eq!(
        store::index(&t.core.conn()).unwrap()["sessions"][0]["cutoff"],
        0
    );
    let core = t.core.clone();
    let run =
        tokio::spawn(
            async move { handle(core, "session", json!({"sid":"s","op":"compact"})).await },
        );
    let (socket, _) = t.next().await;
    answer(socket, "saved summary").await;
    assert!(run
        .await
        .unwrap()
        .unwrap()
        .as_str()
        .unwrap()
        .contains("节省"));
    assert_eq!(
        store::index(&t.core.conn()).unwrap()["sessions"][0]["cutoff"],
        2
    );
}
#[tokio::test]
async fn disabled_automatic_mode_allows_manual_cancel_without_losing_history() {
    let t = Fixture::new().await;
    t.seed(730);
    let patch =
        json!({"theme":"system","shortcut":"","prefs":{"threshold":60,"auto_compact":false}});
    handle(t.core.clone(), "preferences", patch).await.unwrap();
    t.core.submit(&t.item("current")).unwrap();
    let (socket, req) = t.next().await;
    assert!(req["tools"].is_array());
    assert!(req.to_string().contains("旧任务"));
    answer(socket, "response").await;
    t.finish().await;
    let before = t.items();
    let core = t.core.clone();
    let run = tokio::spawn(async move { core.compact("s").await });
    let (_pending, req) = t.next().await;
    assert!(req["tools"].is_null());
    assert_eq!(t.core.index().unwrap()["sessions"][0]["running"], true);
    assert!(t.core.manage_session("s", "delete").is_err());
    assert!(t.core.live("s")["running"].is_null());
    assert!(t.core.stop("s", "").is_err());
    let index = t.core.index().unwrap();
    let job = field(&index["sessions"][0], "job").unwrap();
    t.core.stop("s", job).unwrap();
    assert!(run.await.unwrap().is_err());
    assert_eq!(t.items(), before);
    assert!(t.core.live("s")["phase"].is_null());
}
#[tokio::test]
async fn oversized_pending_prompt_does_not_consume_a_summary_request() {
    let t = Fixture::new().await;
    t.seed(80);
    let mut item = t.item("large");
    item["body"] = json!("消息".repeat(3000));
    t.core.submit(&item).unwrap();
    t.finish().await;
    assert!(t.items().to_string().contains("输入预算"));
    assert_eq!(
        store::index(&t.core.conn()).unwrap()["sessions"][0]["cutoff"],
        0
    );
}
#[test]
fn four_tool_formats_keep_ids_and_both_ends() {
    let long = format!("first{}last", "测".repeat(10000));
    let mut h = context::History::child(&long);
    h.messages.extend([
        json!({"role":"tool","tool_call_id":"a","content":long}),
        json!({"type":"function_call_output","call_id":"b","output":long}),
        json!({"role":"user","content":[{"type":"tool_result","tool_use_id":"c","content":long}]}),
        json!({"role":"user","parts":[{"functionResponse":{"name":"d","response":{"result":long}}}]}),
    ]);
    h.prune_tools(true);
    assert_eq!(h.messages[0]["content"], long);
    for msg in &h.messages[1..] {
        let s = msg.to_string();
        assert!(s.contains("first") && s.contains("last") && s.contains("省略") && s.len() < 7000);
    }
    assert_eq!(h.messages[1]["tool_call_id"], "a");
    assert_eq!(h.messages[2]["call_id"], "b");
    assert_eq!(h.messages[3]["content"][0]["tool_use_id"], "c");
    assert_eq!(h.messages[4]["parts"][0]["functionResponse"]["name"], "d");
}
