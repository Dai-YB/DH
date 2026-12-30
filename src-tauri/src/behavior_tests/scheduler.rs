use super::*;

async fn tool(socket: TcpStream, name: &str, args: Value) {
    let call = json!({"id":id(),"function":{"name":name,"arguments":args.to_string()}});
    respond(
        socket,
        "200 OK",
        json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[call]}}]}),
    )
    .await;
}

#[tokio::test]
async fn automatic_team_uses_project_modules_and_ignores_legacy_size() {
    for (modules, expected) in [(1, 2), (2, 3), (4, 4)] {
        let t = Fixture::new().await;
        let mut cfg = settings(&t.core.conn()).unwrap();
        cfg.child_limit = 1;
        let mut legacy = json!(cfg);
        legacy["prefs"]["team_size"] = json!(7);
        configure(&t.core, &json!({"settings":legacy})).unwrap();
        for dir in ["src", "backend", "tests", "docs"].iter().take(modules) {
            std::fs::create_dir(t.root.path().join(dir)).unwrap();
        }
        for dir in ["node_modules", "target", ".cache"] {
            std::fs::create_dir(t.root.path().join(dir)).unwrap();
        }
        t.core.submit(&t.item("/team auto 优化整个项目")).unwrap();
        for i in 0..expected {
            let (socket, _) = t.next().await;
            assert_eq!(states(&t).len(), expected);
            assert_eq!(states(&t)[i], "running");
            answer(socket, "done").await;
        }
        t.finish().await;
        assert_eq!(states(&t), vec!["done"; expected]);
    }
}

#[tokio::test]
async fn ordinary_fix_runs_implementation_then_review_without_a_router_call() {
    let t = Fixture::new().await;
    let goal = "修复登录超时并补充回归测试";
    t.core.submit(&t.item(goal)).unwrap();
    let (first, req) = t.next().await;
    assert_eq!(states(&t), ["running", "pending"]);
    assert!(req["tools"].to_string().contains("write_file"));
    answer(first, "test-evidence").await;
    let (review, req) = t.next().await;
    assert!(req["messages"].to_string().contains("test-evidence"));
    assert!(!req["tools"].to_string().contains("write_file"));
    answer(review, "checked").await;
    t.finish().await;
    assert_eq!(
        handle(t.core.clone(), "latest_reply", json!({"sid":"s"}))
            .await
            .unwrap(),
        "checked"
    );

    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.prefs.smart_teams = false;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let mut second = t.item("second");
    second["body"] = json!(goal);
    t.core.submit(&second).unwrap();
    let (solo, req) = t.next().await;
    let tools = req["tools"].to_string();
    assert!(!tools.contains("delegate") && !tools.contains("workflow"));
    answer(solo, "solo").await;
    t.finish().await;
}

#[tokio::test]
async fn explicit_team_hands_off_both_modules() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.child_limit = 2;
    cfg.models[0].parallel = 4;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    for dir in ["src", "src-tauri"] {
        std::fs::create_dir(t.root.path().join(dir)).unwrap();
    }
    t.core
        .submit(&t.item("请用三个智能体优化整个项目"))
        .unwrap();
    let (a, one) = t.next().await;
    let (b, two) = t.next().await;
    let prompts = format!("{} {}", one["messages"], two["messages"]);
    assert!(prompts.contains("负责模块：src。") && prompts.contains("负责模块：src-tauri。"));
    assert_eq!(states(&t), ["running", "running", "pending"]);
    for req in [one, two] {
        let names = req["tools"].to_string();
        assert!(
            names.contains("write_file")
                && !names.contains("\"shell\"")
                && !names.contains("delegate")
        );
    }
    answer(a, "client-evidence").await;
    assert!(timeout(Duration::from_millis(100), t.server.accept())
        .await
        .is_err());
    answer(b, "server-evidence").await;
    let (final_step, req) = t.next().await;
    let input = req["messages"].to_string();
    assert!(input.contains("client-evidence") && input.contains("server-evidence"));
    assert!(!req["tools"].to_string().contains("write_file"));
    answer(final_step, "finished").await;
    t.finish().await;
    assert_eq!(states(&t), ["done", "done", "done"]);
    assert_eq!(
        handle(t.core.clone(), "latest_reply", json!({"sid":"s"}))
            .await
            .unwrap(),
        "finished"
    );
    t.core
        .submit(&t.item("不用多智能体，检查整个项目"))
        .unwrap();
    let (solo, req) = t.next().await;
    assert!(!req["tools"].to_string().contains("delegate"));
    answer(solo, "solo").await;
    t.finish().await;
}

#[tokio::test]
async fn natural_roles_keep_scopes_and_member_count_above_parallel_limit() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.prefs.smart_teams = false;
    cfg.child_limit = 1;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    for dir in ["frontend", "backend"] {
        std::fs::create_dir(t.root.path().join(dir)).unwrap();
    }
    t.core
        .submit(&t.item("优化页面加载\n使用三个智能体\n分别负责前端、后端和审查"))
        .unwrap();
    let (first, req) = t.next().await;
    assert_eq!(states(&t), ["running", "pending", "pending"]);
    assert!(req["messages"].to_string().contains("负责模块：frontend。"));
    answer(first, "frontend-proof").await;
    let (next, req) = t.next().await;
    assert!(req["messages"].to_string().contains("负责模块：backend。"));
    answer(next, "backend-proof").await;
    let (review, req) = t.next().await;
    let prompt = req["messages"].to_string();
    assert!(prompt.contains("frontend-proof") && prompt.contains("backend-proof"));
    answer(review, "verified").await;
    t.finish().await;
    assert_eq!(states(&t), ["done", "done", "done"]);
}

#[tokio::test]
async fn named_workflow_parameters_are_text_and_respect_scope_and_queue_snapshot() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    let mut item = t.item("named");
    cfg.extensions.push(store::Extension {
        id: id(),
        kind: "flow".into(),
        project: "p".into(),
        name: "通讯".into(),
        body: "writer: 写作 {{input}}\nsummary: 审校".into(),
        enabled: false,
    });
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let preview = |p: Value| handle(t.core.clone(), "workflow_preview", p);
    item["source"] = json!("/run :通讯 五月\ncoder: 改写文件");
    assert!(preview(item.clone()).await.is_err());
    cfg.extensions[0].enabled = true;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let result = preview(item.clone()).await.unwrap();
    assert_eq!(result.as_array().unwrap().len(), 2);
    assert_eq!(result[0]["role"], "writer");
    assert_eq!(result[0]["prompt"], "写作 五月\ncoder: 改写文件");
    assert_eq!(result[1]["after"], json!([0]));
    let mut outside = item.clone();
    outside["project"] = json!("");
    assert!(preview(outside).await.is_err());
    for source in [":通讯", ":未知", ":通讯2"] {
        item["source"] = json!(source);
        assert!(preview(item.clone()).await.is_err());
    }
    assert!(t.core.index().unwrap()["sessions"]
        .as_array()
        .unwrap()
        .is_empty());
    item["body"] = json!("/run :通讯 七月特刊");
    crate::flows::prepare(&t.core, &mut item).await.unwrap();
    cfg.extensions[0].body = "coder[{{input}}]: test".into();
    assert!(configure(&t.core, &json!({"settings":cfg})).is_err());
    cfg.extensions[0].body = "specialist: 已修改".into();
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let mut unused_argument = item.clone();
    unused_argument["source"] = json!(":通讯 不可忽略");
    assert!(preview(unused_argument).await.is_err());
    item.as_object_mut().unwrap().remove("source");
    t.core.submit(&item).unwrap();
    let (first, req) = t.next().await;
    let messages = req["messages"].as_array().unwrap();
    assert_eq!(
        messages.last().unwrap(),
        &json!({"role":"user","content":"写作 七月特刊"})
    );
    assert!(!req.to_string().contains("已修改"));
    assert!(!req["tools"].to_string().contains("write_file"));
    answer(first, "正文").await;
    let (second, req) = t.next().await;
    assert!(req["messages"].to_string().contains("正文"));
    answer(second, "定稿").await;
    t.finish().await;
    assert_eq!(states(&t), ["done", "done"]);
}

#[tokio::test]
async fn path_workflow_validates_before_start_and_pins_ordered_source() {
    let t = Fixture::new().await;
    let root = t.root.path().join("flows");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(
        root.join("20.flow.json"),
        r#"{"steps":[{"role":"reviewer","prompt":"third"}]}"#,
    )
    .unwrap();
    std::fs::write(
        root.join("10.flow.md"),
        "explore: first\ncoder[src]: second",
    )
    .unwrap();
    std::fs::write(root.join("README.md"), "not a workflow").unwrap();
    let mut p = t.item("from-flow");
    p["source"] = json!("flows");
    let steps = handle(t.core.clone(), "workflow_preview", p.clone())
        .await
        .unwrap();
    assert_eq!(steps[0]["prompt"], "first");
    assert_eq!(steps[1]["scope"], "src");
    assert_eq!(steps[1]["after"], json!([0]));
    assert_eq!(steps[2]["after"], json!([0, 1]));
    p["source"] = json!(format!("/run {steps}"));
    assert_eq!(
        handle(t.core.clone(), "workflow_preview", p.clone())
            .await
            .unwrap(),
        steps
    );
    p.as_object_mut().unwrap().remove("source");
    for invalid in [
        "/run ../outside.json",
        "/run [{\"role\":\"coder\",\"prompt\":\"task\",\"scope\":\"../off\"}]",
        "/run explore: a\nbad-role: b",
    ] {
        p["body"] = json!(invalid);
        assert!(handle(t.core.clone(), "send", p.clone()).await.is_err());
    }
    assert!(t.core.index().unwrap()["sessions"]
        .as_array()
        .unwrap()
        .is_empty());
    p["body"] = json!("/run flows");
    handle(t.core.clone(), "send", p).await.unwrap();
    let (a, req) = t.next().await;
    assert_eq!(req["messages"][0]["content"], "first");
    std::fs::write(root.join("20.flow.json"), "changed").unwrap();
    answer(a, "first-result").await;
    let (b, req) = t.next().await;
    assert!(req["messages"].to_string().contains("first-result"));
    answer(b, "second-result").await;
    let (c, req) = t.next().await;
    let input = req["messages"].to_string();
    assert!(
        input.contains("third") && input.contains("second-result") && !input.contains("changed")
    );
    answer(c, "final").await;
    t.finish().await;
    assert_eq!(states(&t), ["done", "done", "done"]);
}

#[tokio::test]
async fn queued_edit_resolves_run_only_from_the_held_project_and_preserves_current_stream() {
    let t = Fixture::new().await;
    t.core.submit(&t.item("stream")).unwrap();
    let (stream, _) = t.next().await;
    let mut next = t.item("queued");
    next["auto_delegate"] = json!(false);
    t.core.submit(&next).unwrap();
    let mut edit =
        json!({"op":"hold","sid":"s","id":"queued","project":"unrelated","model":"other"});
    assert_eq!(
        handle(t.core.clone(), "queue", edit.clone()).await.unwrap(),
        "queued"
    );
    edit["op"] = json!("save");
    for rejected in [
        "/check audit.flow.md",
        "/team 3 review",
        "/run missing.flow.md",
    ] {
        edit["body"] = json!(rejected);
        assert!(handle(t.core.clone(), "queue", edit.clone()).await.is_err());
    }
    let path = t.root.path().join("audit.flow.md");
    std::fs::write(&path, "reviewer: original audit").unwrap();
    edit["body"] = json!("/run audit.flow.md");
    handle(t.core.clone(), "queue", edit).await.unwrap();
    std::fs::write(path, "reviewer: changed audit").unwrap();
    assert_eq!(t.core.live("s")["running"], "stream");
    answer(stream, "ok").await;
    let (audit, req) = t.next().await;
    assert_eq!(req["messages"][0]["content"], "original audit");
    answer(audit, "ok").await;
    t.finish().await;
}

#[tokio::test]
async fn scoped_writer_cannot_write_to_neighbor_or_raise_team_authority() {
    let t = Fixture::new().await;
    let mut item = t.item("scope");
    item["body"] = json!("/team 1 修改项目 | coder[src]: 处理界面");
    item["permission"] = json!("full");
    t.core.submit(&item).unwrap();
    let (a, req) = t.next().await;
    assert!(req["messages"].to_string().contains("处理界面"));
    tool(
        a,
        "write_file",
        json!({"path":"src-other.txt","text":"outside"}),
    )
    .await;
    let (b, req) = t.next().await;
    assert!(req["messages"].to_string().contains("只能写入负责模块"));
    answer(b, "failed").await;
    t.finish().await;
    assert!(!t.root.path().join("src-other.txt").exists());
    item["auto_delegate"] = json!(false);
    item["id"] = json!("off");
    assert!(t.core.submit(&item).is_err());
}

#[tokio::test]
async fn native_workflow_rejects_stale_sibling_write_and_returns_failure_to_parent() {
    let t = Fixture::new().await;
    let path = t.root.path().join("shared.txt");
    std::fs::write(&path, "original").unwrap();
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.models[0].parallel = 3;
    cfg.child_limit = 2;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let mut p = t.item("conflict");
    p["permission"] = json!("full");
    t.core.submit(&p).unwrap();
    let (s, req) = t.next().await;
    assert_eq!(req["messages"][0]["role"], "system");
    assert_eq!(
        req["messages"].as_array().unwrap()[1..],
        [json!({"role":"user","content":"conflict"})]
    );
    tool(s,"workflow",json!({"tasks":[{"role":"coder","prompt":"first","after":[]},{"role":"coder","prompt":"second","after":[]},{"role":"reviewer","prompt":"dependent","after":[0,1]}]})).await;
    let (a, _) = t.next().await;
    let (b, _) = t.next().await;
    tool(a, "read_file", json!({"path":"shared.txt"})).await;
    let (a, req) = t.next().await;
    assert!(req["messages"].to_string().contains("original"));
    tool(b, "read_file", json!({"path":"./shared.txt"})).await;
    let (b, req) = t.next().await;
    assert!(req["messages"].to_string().contains("original"));
    tool(
        a,
        "write_file",
        json!({"path":"shared.txt","text":"first saved"}),
    )
    .await;
    let (a, _) = t.next().await;
    answer(a, "ok").await;
    tool(b, "write_file", json!({"path":"shared.txt","text":"stale"})).await;
    let (b, req) = t.next().await;
    assert!(req["messages"].to_string().contains("文件在读取后已变更"));
    answer(b, "not saved").await;
    let (parent, req) = t.next().await;
    assert!(req["messages"].to_string().contains("工具失败"));
    assert!(!req["messages"].to_string().contains("已完成 2/3"));
    answer(parent, "one changed; conflict").await;
    t.finish().await;
    assert_eq!(std::fs::read_to_string(path).unwrap(), "first saved");
    let status = states(&t);
    assert_eq!(status.len(), 3);
    assert!(status.contains(&"done".to_owned()) && status.contains(&"failed".to_owned()));
    assert_eq!(status[2], "skipped");
}

#[tokio::test]
async fn team_mail_stop_and_dependencies_are_scoped_to_one_turn() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.child_limit = 2;
    cfg.models[0].parallel = 2;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let mut p = t.item("team");
    p["body"] = json!(format!(
        "/workflow {}",
        json!([{"role":"explore","prompt":"a"},{"role":"general","prompt":"b"},{"role":"reviewer","prompt":"skip","after":[0]},{"role":"summary","prompt":"keep","after":[1]},{"role":"summary","prompt":"stop pending","after":[1]}])
    ));
    t.core.submit(&p).unwrap();
    let (a, req) = t.next().await;
    let (b, _) = t.next().await;
    let (a, b) = if req["messages"][0]["content"] == "a" {
        (a, b)
    } else {
        (b, a)
    };
    let stop = |job: &str, idx: usize| {
        handle(
            t.core.clone(),
            "stop_child",
            json!({"sid":"s","job":job,"idx":idx}),
        )
    };
    assert!(stop("old", 1).await.is_err());
    stop("team", 5).await.unwrap();
    tool(a, "team", json!({"to":2,"message":"file:7","since":0})).await;
    let (_a, req) = t.next().await;
    assert!(req["messages"].to_string().contains("skip"));
    tool(b, "team", json!({"to":0,"message":"","since":0})).await;
    let (b, req) = t.next().await;
    assert!(req["messages"].to_string().contains("file:7"));
    stop("team", 1).await.unwrap();
    assert!(stop("team", 1).await.is_err());
    answer(b, "second finished").await;
    let (last, req) = t.next().await;
    assert!(req["messages"].to_string().contains("second finished"));
    answer(last, "ok").await;
    t.finish().await;
    assert_eq!(
        states(&t),
        ["cancelled", "done", "skipped", "done", "cancelled"]
    );
    assert!(stop("team", 2).await.is_err());
}

#[cfg(desktop)]
#[tokio::test]
async fn code_tools_respect_permission_and_project_scope() {
    let t = Fixture::new().await;
    std::fs::write(
        t.root.path().join("test.cpp"),
        "// sample\nint find_me = 1;\n",
    )
    .unwrap();
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.prefs.language_servers = true;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let mut p = t.item("inspect");
    p["permission"] = json!("read");
    t.core.submit(&p).unwrap();
    let (s, r) = t.next().await;
    assert!(r["tools"].to_string().contains("code_search"));
    assert!(!r["tools"].to_string().contains("code_intel"));
    tool(
        s,
        "code_search",
        json!({"path":"","query":"find_me","regex":false}),
    )
    .await;
    let (s, r) = t.next().await;
    let hit: Value = serde_json::from_str(
        r["messages"].as_array().unwrap().last().unwrap()["content"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(hit["hits"][0]["line"], 2);
    answer(s, "ok").await;
    t.finish().await;
    let result = handle(
        t.core.clone(),
        "code_search",
        json!({"project":"p","path":"","query":"find_me"}),
    )
    .await
    .unwrap();
    assert_eq!(result["hits"][0]["path"], "test.cpp");
    t.core.submit(&t.item("approve")).unwrap();
    let (s, r) = t.next().await;
    assert!(r["tools"].to_string().contains("code_intel"));
    tool(
        s,
        "code_intel",
        json!({"action":"symbols","path":"test.cpp","line":1,"column":1}),
    )
    .await;
    t.wait_for(|| t.core.live("s")["requests"][0]["title"] == "启动本地语言服务")
        .await;
    t.core.stop("s", "approve").unwrap();
    t.finish().await;
    cfg.prefs.files_only = true;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    t.core.submit(&t.item("restricted")).unwrap();
    let (s, r) = t.next().await;
    assert!(!r["tools"].to_string().contains("code_intel"));
    answer(s, "done").await;
    t.finish().await;
}

#[tokio::test]
async fn stop_child_discards_only_its_approval() {
    let t = Fixture::new().await;
    let mut p = t.item("ask");
    p["role"] = json!("coder");
    t.core.submit(&p).unwrap();
    let (a, _) = t.next().await;
    tool(a, "write_file", json!({"path":"blocked.txt","text":"no"})).await;
    t.wait_for(|| {
        t.core.live("s")["requests"]
            .as_array()
            .is_some_and(|a| !a.is_empty())
    })
    .await;
    t.core.stop_child("s", "ask", 1).unwrap();
    t.finish().await;
    assert_eq!(states(&t), ["cancelled"]);
    assert!(!t.root.path().join("blocked.txt").exists());
}

#[cfg(desktop)]
#[tokio::test]
async fn parallel_coders_share_base_but_write_distinct_checkouts() {
    let t = Fixture::new().await;
    let repo = t.root.path().join("repo");
    std::fs::create_dir(&repo).unwrap();
    let git = |args: &[&str]| {
        let out = std::process::Command::new("git")
            .current_dir(&repo)
            .args([
                "-c",
                "core.hooksPath=",
                "-c",
                "user.name=DH Test",
                "-c",
                "user.email=local@example.invalid",
                "-c",
                "commit.gpgSign=false",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success(), "{:?}", out);
    };
    git(&["init", "-q"]);
    git(&["commit", "--allow-empty", "-m", "fixture"]);
    t.core
        .conn()
        .execute(
            "UPDATE projects SET path=? WHERE id='p'",
            [repo.canonicalize().unwrap().to_str().unwrap()],
        )
        .unwrap();
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.prefs.auto_worktrees = true;
    cfg.child_limit = 2;
    cfg.models[0].parallel = 2;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let mut p = t.item("checkout");
    p["permission"] = json!("full");
    p["body"] = json!(format!(
        "/workflow {}",
        json!([{"role":"coder","prompt":"one"},{"role":"coder","prompt":"two"},{"role":"reviewer","prompt":"audit","after":[0,1]}])
    ));
    t.core.submit(&p).unwrap();
    let (a, req) = t.next().await;
    let (b, _) = t.next().await;
    let (a, b) = if req["messages"][0]["content"] == "one" {
        (a, b)
    } else {
        (b, a)
    };
    tool(
        a,
        "write_file",
        json!({"path":"shared.txt","text":"one change"}),
    )
    .await;
    tool(
        b,
        "write_file",
        json!({"path":"shared.txt","text":"two change"}),
    )
    .await;
    for _ in 0..2 {
        let (s, req) = t.next().await;
        assert!(req["messages"].to_string().contains("写入成功"));
        answer(s, "ok").await;
    }
    let (review, _) = t.next().await;
    tool(review, "team_read", json!({"task":1,"path":"shared.txt"})).await;
    let (review, r) = t.next().await;
    assert!(r["messages"].to_string().contains("one change"));
    t.core.stop_child("s", "checkout", 3).unwrap();
    drop(review);
    t.finish().await;
    assert_eq!(states(&t), ["done", "done", "cancelled"]);
    let mut retry = crate::recovery::list(&t.core.conn(), "s").unwrap()[0].clone();
    retry["sid"] = json!("s");
    t.core.resume_child(&retry).unwrap();
    let (review, r) = t.next().await;
    assert!(r["tools"].to_string().contains("team_read"));
    assert!(!r["tools"].to_string().contains("write_file"));
    tool(review, "team_read", json!({"task":2,"path":"shared.txt"})).await;
    let (review, r) = t.next().await;
    assert!(r["messages"].to_string().contains("two change"));
    answer(review, "verified").await;
    t.finish().await;
    let rows = crate::tasks::list(&t.core.conn(), "s").unwrap();
    assert_ne!(rows[0]["tree"], rows[1]["tree"]);
    for (i, expected) in ["one change", "two change"].iter().enumerate() {
        let tree = store::project(&t.core.conn(), rows[i]["tree"].as_str().unwrap()).unwrap();
        assert_eq!(
            workspace::read(&tree, "shared.txt").await.unwrap().unwrap(),
            *expected
        );
    }
    assert!(!repo.join("shared.txt").exists());
    assert_eq!(states(&t), ["done", "done", "done"]);
}

fn states(t: &Fixture) -> Vec<String> {
    crate::tasks::list(&t.core.conn(), "s")
        .unwrap()
        .into_iter()
        .map(|row| row["status"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
async fn dispatch_is_session_scoped_and_queued_messages_do_not_gain_authority() {
    let t = Fixture::new().await;
    let mut item = t.item("原样输入 / 无前缀");
    item["auto_delegate"] = json!(false);
    t.core.submit(&item).unwrap();
    let (one, req) = t.next().await;
    assert_eq!(req["messages"][0]["role"], "system");
    assert_eq!(
        req["messages"].as_array().unwrap()[1..],
        [json!({"role":"user","content":"原样输入 / 无前缀"})]
    );
    assert!(!req["tools"].to_string().contains("delegate"));
    t.core.submit(&t.item("waiting")).unwrap();
    handle(
        t.core.clone(),
        "session",
        json!({"sid":"s","op":"dispatch","value":true}),
    )
    .await
    .unwrap();
    answer(one, "ok").await;
    let (two, req) = t.next().await;
    assert!(!req["tools"].to_string().contains("delegate"));
    answer(two, "done").await;
    t.finish().await;
    let mut other = t.item("second");
    other["sid"] = json!("other");
    t.core.submit(&other).unwrap();
    let (third, req) = t.next().await;
    assert!(req["tools"].to_string().contains("delegate"));
    assert_eq!(req["messages"][0]["role"], "system");
    assert_eq!(
        req["messages"].as_array().unwrap()[1..],
        [json!({"role":"user","content":"second"})]
    );
    answer(third, "ok").await;
    t.wait_for(|| t.core.live("other")["phase"].is_null()).await;
}

#[tokio::test]
async fn workflow_progress_matches_settlement_and_preserves_long_text() {
    let t = Fixture::new().await;
    let mut item = t.item("sequence");
    item["body"] = json!(format!(
        "/workflow {}",
        json!([{"role":"coder","prompt":"edit"},{"role":"reviewer","prompt":"review","after":[0]},{"role":"summary","prompt":"sum","after":[1]}])
    ));
    t.core.submit(&item).unwrap();
    let (one, req) = t.next().await;
    assert_eq!(states(&t), ["running", "pending", "pending"]);
    assert!(req["tools"].to_string().contains("write_file"));
    assert_eq!(req["messages"], json!([{"role":"user","content":"edit"}]));
    answer(one, "edit output").await;
    let (two, req) = t.next().await;
    assert_eq!(states(&t), ["done", "running", "pending"]);
    assert!(req["messages"].to_string().contains("edit output"));
    assert!(!req["tools"].to_string().contains("write_file"));
    answer(two, "review output").await;
    let (three, req) = t.next().await;
    assert_eq!(states(&t), ["done", "done", "running"]);
    assert!(req["messages"].to_string().contains("review output"));
    assert!(!req["tools"].to_string().contains("shell"));
    let large = "摘要🌿".repeat(16000) + "TAIL";
    answer(three, &large).await;
    t.finish().await;
    assert_eq!(states(&t), ["done", "done", "done"]);
    let report = handle(t.core.clone(), "latest_reply", json!({"sid":"s"}))
        .await
        .unwrap();
    assert!(report.as_str().unwrap().ends_with(&large));
    assert!(
        handle(t.core.clone(), "latest_reply", json!({"sid":"other"}))
            .await
            .is_err()
    );
    let another = crate::tasks::list(&t.core.conn(), "other").unwrap();
    assert!(another.is_empty());
    t.core.submit(&t.item("normal")).unwrap();
    assert!(states(&t).is_empty());
    t.core.stop("s", "normal").unwrap();
    t.finish().await;
}

#[tokio::test]
async fn invalid_workflow_never_starts_or_preempts_a_running_job() {
    let t = Fixture::new().await;
    t.core.submit(&t.item("original")).unwrap();
    let (first, _) = t.next().await;
    for bad in [
        json!({"role":"invalid","prompt":"bad"}),
        json!({"role":"coder","prompt":""}),
        json!({"role":"summary","prompt":"x","after":[1]}),
        json!({"role":"coder","prompt":"x","after":[0,0]}),
    ] {
        let mut item = t.item("bad");
        item["body"] = json!(format!(
            "/workflow {}",
            json!([{"role":"general","prompt":"ok"},bad])
        ));
        item["delivery"] = json!("now");
        item["running"] = json!("original");
        assert!(t.core.submit(&item).is_err());
    }
    assert_eq!(t.core.live("s")["running"], "original");
    answer(first, "ok").await;
    t.finish().await;
}

#[tokio::test]
async fn stopped_failed_and_interrupted_steps_never_count_as_done() {
    for cancel in [true, false] {
        let t = Fixture::new().await;
        let mut p = t.item("first");
        p["body"] = json!(format!(
            "/workflow {}",
            json!([{"role":"explore","prompt":"start"},{"role":"coder","prompt":"blocked","after":[0]}])
        ));
        t.core.submit(&p).unwrap();
        let (s, _) = t.next().await;
        if cancel {
            t.core.stop("s", "first").unwrap()
        } else {
            respond(s, "403 Forbidden", json!({"error":{}})).await;
        }
        t.finish().await;
        assert_eq!(
            states(&t),
            [if cancel { "cancelled" } else { "failed" }, "skipped"]
        );
    }
    let t = Fixture::new().await;
    let mut db = t.core.conn();
    store::enqueue(&mut db, &t.item("crash")).unwrap();
    let job = store::claim(&mut db, "s").unwrap().unwrap();
    let steps=crate::tasks::parse(r#"[{"role":"general","prompt":"one"},{"role":"reviewer","prompt":"two"},{"role":"summary","prompt":"three"}]"#,&settings(&db).unwrap(),&t.model).unwrap();
    let first = crate::tasks::append(&db, &job, &settings(&db).unwrap(), &steps).unwrap();
    crate::tasks::transition(&db, &job, first, "running").unwrap();
    crate::tasks::transition(&db, &job, first, "done").unwrap();
    assert!(crate::tasks::transition(&db, &job, first, "failed").is_err());
    crate::tasks::transition(&db, &job, first + 1, "running").unwrap();
    drop(db);
    let _reopened = store::open(&t.root.path().join("dh.sqlite")).unwrap();
    assert_eq!(states(&t), ["done", "interrupted", "skipped"]);
}

#[tokio::test]
async fn resume_only_selected_child_after_restart_keeps_success_and_permissions() {
    let t = Fixture::new().await;
    let mut p = t.item("before-restart");
    p["permission"] = json!("full");
    p["body"] = json!(format!(
        "/workflow {}",
        json!([{"role":"explore","prompt":"find"},{"role":"coder","prompt":"fix","after":[0]},{"role":"reviewer","prompt":"audit","after":[1]}])
    ));
    t.core.submit(&p).unwrap();
    let (s, _) = t.next().await;
    answer(s, "location-A").await;
    let (s, _) = t.next().await;
    tool(s, "read_file", json!({"path":"missing"})).await;
    let (s, _) = t.next().await;
    t.core.stop("s", "before-restart").unwrap();
    drop(s);
    t.finish().await;
    assert_eq!(states(&t), ["done", "cancelled", "skipped"]);
    let _db = store::open(&t.root.path().join("dh.sqlite")).unwrap();
    let mut available = crate::recovery::list(&t.core.conn(), "s").unwrap();
    assert_eq!(available[0]["ready"], false);
    for row in available.as_array_mut().unwrap() {
        row["sid"] = json!("s");
        row["permission"] = json!("full");
    }
    assert!(t.core.resume_child(&available[0]).is_err());
    let old = settings(&t.core.conn()).unwrap();
    let mut edited = old.clone();
    edited.models[0].model = "other".into();
    configure(&t.core, &json!({"settings":edited})).unwrap();
    assert!(t.core.resume_child(&available[1]).is_err());
    configure(&t.core, &json!({"settings":old})).unwrap();
    t.core.resume_child(&available[1]).unwrap();
    assert!(t.core.resume_child(&available[1]).is_err());
    let (s, req) = t.next().await;
    let prompt = req["messages"][0]["content"].as_str().unwrap();
    assert!(
        prompt.starts_with("fix") && prompt.contains("location-A") && prompt.contains("missing")
    );
    assert_eq!(
        t.core
            .conn()
            .query_row("SELECT permission FROM queue", [], |r| r
                .get::<_, String>(0))
            .unwrap(),
        "ask"
    );
    answer(s, "new result").await;
    t.finish().await;
    assert_eq!(states(&t), ["done", "done", "skipped"]);
    assert!(t.core.resume_child(&available[1]).is_err());
    t.core.resume_child(&available[0]).unwrap();
    let (s, req) = t.next().await;
    assert!(req["messages"].to_string().contains("new result"));
    assert!(!req["tools"].to_string().contains("write_file"));
    answer(s, "reviewed").await;
    t.finish().await;
    assert_eq!(states(&t), ["done", "done", "done"]);
    assert_eq!(
        crate::recovery::list(&t.core.conn(), "s").unwrap(),
        json!([])
    );
}

#[cfg(windows)]
#[tokio::test]
async fn sandbox_survives_queue_and_retry_without_unrestricted_tools_or_fallback() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.prefs.sandbox = true;
    cfg.prefs.computer = true;
    cfg.models[0].limit = 32768;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let mut item = t.item("sandboxed");
    item["permission"] = json!("full");
    store::enqueue(&mut t.core.conn(), &item).unwrap();
    cfg.prefs.sandbox = false;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    t.core.kick("s".into()).unwrap();
    let check = |req: &Value| {
        let tools = req["tools"].as_array().unwrap();
        assert!(tools.iter().any(|t| t["function"]["name"] == "shell"
            && t["function"]["description"]
                .as_str()
                .unwrap()
                .contains("disposable")));
        assert!(!tools.iter().any(|t| matches!(
            t["function"]["name"].as_str(),
            Some("git" | "computer" | "mcp")
        )));
    };
    let (s, req) = t.next().await;
    check(&req);
    tool(
        s,
        "delegate",
        json!({"role":"coder","prompt":"test sandbox"}),
    )
    .await;
    let (s, req) = t.next().await;
    check(&req);
    // Overlong sandbox command is rejected. It would create the marker if run normally.
    let command = format!("Set-Content not-allowed.txt bad #{}", "x".repeat(12001));
    tool(s, "shell", json!({"command":command})).await;
    let (s, req) = t.next().await;
    assert!(req["messages"].to_string().contains("沙箱命令为空或过长"));
    answer(s, "blocked").await;
    let (s, _) = t.next().await;
    answer(s, "stopped").await;
    t.finish().await;
    assert!(!t.root.path().join("not-allowed.txt").exists());
    let mut entry = crate::recovery::list(&t.core.conn(), "s").unwrap()[0].clone();
    entry["sid"] = json!("s");
    entry["permission"] = json!("full");
    t.core.resume_child(&entry).unwrap();
    let (s, req) = t.next().await;
    check(&req);
    answer(s, "finished").await;
    t.finish().await;
    assert_eq!(states(&t), ["done"]);
}

#[tokio::test]
async fn denied_write_is_failed_even_when_model_replies_success() {
    let t = Fixture::new().await;
    t.core.submit(&t.item("work")).unwrap();
    let (s, _) = t.next().await;
    let args = json!({"path":"note.txt","text":"never"}).to_string();
    respond(s,"200 OK",json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[{"id":"w","function":{"name":"write_file","arguments":args}}]}}]})).await;
    t.wait_for(|| t.core.live("s")["requests"][0]["id"].is_string())
        .await;
    let live = t.core.live("s");
    t.core
        .answer(
            "s",
            live["requests"][0]["id"].as_str().unwrap(),
            false,
            Value::Null,
        )
        .unwrap();
    let (s, _) = t.next().await;
    answer(s, "done").await;
    t.finish().await;
    assert_eq!(states(&t), ["failed"]);
    assert!(!t.root.path().join("note.txt").exists());
}

#[tokio::test]
async fn standalone_team_plans_deliverables_and_merges_in_dependency_order() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.models[0].parallel = 3;
    cfg.models[0].limit = 16384;
    cfg.child_limit = 3;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let mut item = t.item("outing");
    item["project"] = json!("");
    item["body"] = json!("请安排三个智能体筹备社区读书会，交付一份可执行的活动方案");
    t.core.submit(&item).unwrap();
    let (planner, req) = t.next().await;
    assert!(req["messages"].to_string().contains("严格分配 3 人"));
    assert!(req["tools"].as_array().is_none_or(Vec::is_empty));
    let plan = json!([{"role":"specialist","prompt":"场地统筹：对比两处场地","after":[]},{"role":"analyst","prompt":"费用测算：列出预算上限","after":[]},{"role":"summary","prompt":"活动负责人：提交安排","after":[0]}]);
    answer(planner, &plan.to_string()).await;
    let (one, a) = t.next().await;
    let (two, b) = t.next().await;
    assert_eq!(states(&t), ["running", "running", "pending"]);
    for req in [a, b] {
        let prompt = req["messages"].to_string();
        assert!(prompt.contains("场地统筹") && prompt.contains("费用测算"));
        assert!(!prompt.contains("接口契约") && !prompt.contains("回归测试"));
        let tools = req["tools"].to_string();
        assert!(
            tools.contains("team")
                && !tools.contains("write_file")
                && !tools.contains("delegate")
                && !tools.contains("shell")
        );
    }
    answer(one, "证据-1").await;
    answer(two, "证据-2").await;
    let (summary, req) = t.next().await;
    let text = req["messages"].to_string();
    assert!(text.contains("证据-1") && text.contains("证据-2"));
    answer(summary, "可执行方案").await;
    t.finish().await;
    assert_eq!(states(&t), ["done", "done", "done"]);
    assert_eq!(
        handle(t.core.clone(), "latest_reply", json!({"sid":"s"}))
            .await
            .unwrap(),
        "可执行方案"
    );
}

#[tokio::test]
async fn staged_request_hands_research_to_analyst_before_summary() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.child_limit = 3;
    cfg.models[0].parallel = 3;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let mut item = t.item("exhibition");
    item["project"] = json!("");
    item["body"] = json!("请用三个智能体筹备展会，先调研场地，再测算预算，最后汇总");
    t.core.submit(&item).unwrap();
    let (first, req) = t.next().await;
    assert!(req["tools"].to_string().contains("web_fetch"));
    assert_eq!(states(&t), ["running", "pending", "pending"]);
    answer(first, "A厅每日两千元").await;
    let (second, req) = t.next().await;
    assert_eq!(states(&t), ["done", "running", "pending"]);
    assert!(req["messages"].to_string().contains("A厅每日两千元"));
    assert!(!req["tools"].to_string().contains("write_file"));
    answer(second, "两天共四千元").await;
    let (last, req) = t.next().await;
    let text = req["messages"].to_string();
    assert!(text.contains("A厅每日两千元") && text.contains("两天共四千元"));
    answer(last, "活动预算表").await;
    t.finish().await;
    assert_eq!(states(&t), ["done"; 3]);
}

#[tokio::test]
async fn explicit_editorial_chain_skips_planning_and_delivers_user_notes_only_to_recipient() {
    let t = Fixture::new().await;
    let mut item = t.item("editorial");
    item["project"] = json!("");
    item["body"] = json!("使用三个智能体制作期刊，分别负责资料调研、撰写初稿和汇总");
    t.core.submit(&item).unwrap();
    let (research, req) = t.next().await;
    assert!(req["tools"].to_string().contains("web_fetch"));
    assert_eq!(states(&t), ["running", "pending", "pending"]);
    let note = |sid: &str, job: &str, idx: usize, message: &str| {
        handle(
            t.core.clone(),
            "member_brief",
            json!({"sid":sid,"job":job,"idx":idx,"message":message}),
        )
    };
    assert!(note("unrelated", "editorial", 2, "wrong").await.is_err());
    assert!(note("s", "stale", 2, "wrong").await.is_err());
    note("s", "editorial", 2, "限制在八百字内").await.unwrap();
    note("s", "editorial", 1, "标注资料年份").await.unwrap();
    answer(research, "资料草稿").await;
    let (again, req) = t.next().await;
    let text = req["messages"].to_string();
    assert!(text.contains("标注资料年份") && text.contains("资料草稿") && !text.contains("八百字"));
    answer(again, "2025 年资料").await;
    let (writer, req) = t.next().await;
    let text = req["messages"].to_string();
    assert!(text.contains("2025 年资料") && text.contains("八百字"));
    assert!(!req["tools"].to_string().contains("web_fetch"));
    assert!(note("s", "editorial", 1, "late").await.is_err());
    answer(writer, "已交初稿").await;
    let (last, req) = t.next().await;
    let text = req["messages"].to_string();
    assert!(text.contains("已交初稿") && text.contains("2025 年资料"));
    answer(last, "定稿").await;
    t.finish().await;
    let detail = handle(
        t.core.clone(),
        "member_details",
        json!({"sid":"s","job":"editorial","idx":2}),
    )
    .await
    .unwrap();
    assert_eq!(detail["output"], "已交初稿");
    assert_eq!(detail["messages"].as_array().unwrap().len(), 1);
    assert!(note("s", "editorial", 3, "late").await.is_err());
}

#[tokio::test]
async fn untrusted_planner_cannot_expand_authority_or_count() {
    let t = Fixture::new().await;
    t.core.submit(&t.item("/team 2 对比三种展览方案")).unwrap();
    let (planner, _) = t.next().await;
    answer(planner,&json!([{"role":"coder","scope":"src","prompt":"write-files"},{"role":"summary","prompt":"ok"}]).to_string()).await;
    let (first, req) = t.next().await;
    assert!(!req["tools"].to_string().contains("write_file"));
    assert!(!req["messages"].to_string().contains("write-files"));
    assert_eq!(states(&t), ["running", "pending"]);
    answer(first, "建议").await;
    let (final_step, _) = t.next().await;
    answer(final_step, "展览选择").await;
    t.finish().await;
    assert_eq!(states(&t), ["done", "done"]);
}

#[tokio::test]
async fn small_summary_preserves_all_handoffs_and_complete_individual_outputs() {
    let t = Fixture::new().await;
    let mut p = t.item("handoffs");
    p["body"]=json!("/team 4 规划线下活动 | 场地统筹: 交付场地清单 | 物料: 交付采购清单 | 成本: 预算表 | summary: 给出综合结论");
    t.core.submit(&p).unwrap();
    for i in 1..=3 {
        let (socket, req) = t.next().await;
        assert!(!req["tools"].to_string().contains("write_file"));
        answer(
            socket,
            &format!("报告{i}-开头{}报告{i}-结论", "长材料".repeat(4500)),
        )
        .await;
    }
    let (summary, req) = t.next().await;
    let text = req["messages"].to_string();
    for i in 1..=3 {
        assert!(text.contains(&format!("报告{i}-开头")) && text.contains(&format!("报告{i}-结论")));
    }
    assert!(text.contains("省略"));
    answer(summary, "综合结果").await;
    t.finish().await;
    let complete: usize = t
        .core
        .conn()
        .query_row(
            "SELECT count(*) FROM messages WHERE sid='s' AND kind='tool' AND length(body)>13000",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(complete, 3);
    assert_eq!(states(&t), ["done"; 4]);
}

#[tokio::test]
async fn interview_plan_and_swarm_share_context_without_a_router_request() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.child_limit = 3;
    cfg.models[0].parallel = 3;
    cfg.models[0].limit = 16384;
    cfg.prefs.plan_teams = true;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    for invalid in [
        "/swarm 0 任务",
        "/swarm auto",
        "/swarm cancel 3",
        "/grill-me",
    ] {
        assert!(handle(t.core.clone(), "send", t.item(invalid))
            .await
            .is_err());
    }
    handle(t.core.clone(), "send", t.item("/grill me 筹备展会"))
        .await
        .unwrap();
    let (s, request) = t.next().await;
    assert!(request["messages"].to_string().contains("需求访谈"));
    let tools = request["tools"].as_array().unwrap();
    assert!(tools.iter().any(|v| v["function"]["name"] == "ask"));
    assert!(tools.iter().all(|v| matches!(
        v["function"]["name"].as_str(),
        Some("ask" | "read_file" | "read_lines" | "list_files" | "code_search")
    )));
    let questions = ["预算？", "场地？"].map(|q| json!({"id":id(),"function":{"name":"ask","arguments":json!({"question":q}).to_string()}}));
    respond(
        s,
        "200 OK",
        json!({"choices":[{"finish_reason":"tool_calls","message":{"tool_calls":questions}}]}),
    )
    .await;
    t.wait_for(|| t.core.live("s")["requests"][0]["kind"] == "ask")
        .await;
    let live = t.core.live("s");
    t.core
        .answer(
            "s",
            live["requests"][0]["id"].as_str().unwrap(),
            true,
            json!({"answer":"五千元"}),
        )
        .unwrap();
    let (s, request) = t.next().await;
    assert!(request["messages"].to_string().contains("五千元"));
    answer(s, "预算五千元").await;
    t.finish().await;
    handle(t.core.clone(), "send", t.item("/plan 按访谈制定方案"))
        .await
        .unwrap();
    let (s, request) = t.next().await;
    assert!(request["messages"].to_string().contains("预算五千元"));
    assert!(request["messages"].to_string().contains("只读规划"));
    assert!(!request["tools"].to_string().contains("write_file"));
    answer(s, "确认方案：线下展会").await;
    t.finish().await;
    handle(t.core.clone(), "send", t.item("/swarm 按方案筹备展会"))
        .await
        .unwrap();
    let (s1, a) = t.next().await;
    let (s2, b) = t.next().await;
    for req in [a, b] {
        assert!(req["messages"].to_string().contains("确认方案：线下展会"));
        assert!(req["tools"].to_string().contains("team"));
    }
    answer(s1, "场地甲").await;
    answer(s2, "报价乙").await;
    let (s, c) = t.next().await;
    let msgs = c["messages"].to_string();
    assert!(msgs.contains("场地甲") && msgs.contains("报价乙"));
    answer(s, "汇总交付").await;
    t.finish().await;
    assert_eq!(states(&t), vec!["done"; 3]);
    handle(t.core.clone(), "send", t.item("继续"))
        .await
        .unwrap();
    let (s, regular) = t.next().await;
    assert!(regular["tools"].to_string().contains("write_file"));
    answer(s, "完成").await;
    t.finish().await;
    assert!(timeout(Duration::from_millis(80), t.server.accept())
        .await
        .is_err());
}

#[tokio::test]
async fn interview_dismissal_stops_and_plan_rejects_writes() {
    let t = Fixture::new().await;
    handle(t.core.clone(), "send", t.item("/plan /grill-me 活动"))
        .await
        .unwrap();
    let (s, _) = t.next().await;
    tool(s, "ask", json!({"question":"规模？"})).await;
    t.wait_for(|| t.core.live("s")["requests"][0]["kind"] == "ask")
        .await;
    let live = t.core.live("s");
    t.core
        .answer(
            "s",
            live["requests"][0]["id"].as_str().unwrap(),
            false,
            json!({}),
        )
        .unwrap();
    t.finish().await;
    assert!(t.items().to_string().contains("访谈已暂停"));
    handle(t.core.clone(), "send", t.item("/plan 规划文件"))
        .await
        .unwrap();
    let (s, _) = t.next().await;
    tool(s, "write_file", json!({"path":"never.txt","content":"bad"})).await;
    t.finish().await;
    assert!(!t.root.path().join("never.txt").exists());
    assert!(t.items().to_string().contains("未开放的工具"));
}

#[tokio::test]
async fn workflow_parallel_roots_wait_for_both_before_fan_in() {
    let t = Fixture::new().await;
    let mut cfg = settings(&t.core.conn()).unwrap();
    cfg.child_limit = 2;
    cfg.models[0].parallel = 2;
    configure(&t.core, &json!({"settings":cfg})).unwrap();
    let mut job = t.item("parallel-flow");
    job["body"] = json!(format!(
        "/run {}",
        json!([
            {"role":"writer","prompt":"first","after":[]},
            {"role":"analyst","prompt":"second","after":[]},
            {"role":"summary","prompt":"join","after":[0,1]}
        ])
    ));
    handle(t.core.clone(), "send", job).await.unwrap();
    let (left, _) = t.next().await;
    let (right, _) = t.next().await;
    assert_eq!(states(&t), ["running", "running", "pending"]);
    answer(left, "left result").await;
    assert!(timeout(Duration::from_millis(100), t.server.accept())
        .await
        .is_err());
    answer(right, "right result").await;
    let (join, req) = t.next().await;
    let prompt = req["messages"].to_string();
    assert!(prompt.contains("left result") && prompt.contains("right result"));
    answer(join, "ok").await;
    t.finish().await;
    assert_eq!(states(&t), ["done", "done", "done"]);
}

#[tokio::test]
async fn long_workflow_has_short_history_and_private_searchable_original() {
    let t = Fixture::new().await;
    let source = "请核对文末编号。".to_owned() + &"内容🧩".repeat(110_000) + "末尾编号-531";
    let body = json!([{"role":"analyst","prompt":source,"after":[]}]).to_string();
    std::fs::write(t.root.path().join("brief.flow.json"), &body).unwrap();
    let project = store::project(&t.core.conn(), "p").unwrap();
    assert!(workspace::read(&project, "brief.flow.json").await.is_err());
    let mut job = t.item("brief");
    job["body"] = json!("/run brief.flow.json");
    handle(t.core.clone(), "send", job).await.unwrap();
    let (first, req) = t.next().await;
    assert!(req["tools"].to_string().contains("read_workflow"));
    assert!(!req["messages"].to_string().contains("末尾编号-531"));
    let user = t.items()[0].clone();
    assert!(user["body"].as_str().unwrap().len() < 2048);
    let original =
        store::message_part(&t.core.conn(), "s", user["id"].as_i64().unwrap(), None).unwrap();
    let rows: Value = serde_json::from_str(
        original
            .as_str()
            .unwrap()
            .strip_prefix("/workflow ")
            .unwrap(),
    )
    .unwrap();
    assert_eq!(rows[0]["prompt"], source);
    assert!(
        store::message_part(&t.core.conn(), "other", user["id"].as_i64().unwrap(), None).is_err()
    );
    std::fs::write(t.root.path().join("brief.flow.json"), "changed").unwrap();
    tool(first, "read_workflow", json!({"page":1,"query":"末尾编号"})).await;
    let (second, req) = t.next().await;
    assert!(req["messages"].to_string().contains("末尾编号-531"));
    answer(second, "编号已确认").await;
    t.finish().await;
    assert_eq!(states(&t), ["done"]);
    assert!(
        crate::context::History::load(&t.core.conn(), "s")
            .unwrap()
            .tokens()
            < 1000
    );
    assert!(!std::fs::read_dir(t.root.path())
        .unwrap()
        .filter_map(|entry| entry.ok())
        .any(|entry| entry.file_name().to_string_lossy().starts_with("workflow-")));
}
