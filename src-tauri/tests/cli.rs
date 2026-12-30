#![cfg(windows)]

use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    time::timeout,
};

struct Fixture {
    root: tempfile::TempDir,
    db: Connection,
    listener: TcpListener,
    pair: portable_pty::PtyPair,
    cmd: CommandBuilder,
}

async fn fixture() -> Fixture {
    let token = uuid::Uuid::new_v4().to_string();
    let root = tempfile::Builder::new()
        .prefix(&format!("DH smoke {token}"))
        .rand_bytes(0)
        .tempdir()
        .unwrap();
    let path = root.path();
    // The optimized binary is a GUI-subsystem EXE. Test its AttachConsole path
    // explicitly after packaging rather than relying only on the dev binary.
    let source = if std::env::var("DH_CHECK_PACKAGED_CLI").as_deref() == Ok("1") {
        std::env::var_os("DH_CHECK_PACKAGE_DIR")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../DH-Windows"))
            .join("DH.exe")
    } else {
        Path::new(env!("CARGO_BIN_EXE_dh")).to_path_buf()
    };
    fs::copy(&source, path.join("DH.exe")).unwrap();
    let loader = source.with_file_name("WebView2Loader.dll");
    if loader.exists() {
        fs::copy(loader, path.join("WebView2Loader.dll")).unwrap();
    }
    fs::create_dir_all(path.join("data/memory")).unwrap();
    fs::write(path.join("data/memory/global.md"), "note-for-cli").unwrap();
    let db = Connection::open(path.join("data/dh.sqlite")).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let config = json!({"default":"test","models":[{"id":"test","model":"loopback","name":"local","protocol":"chat","limit":16384,"output":512,"parallel":1,"tools":true,"url":format!("http://{}/v1", listener.local_addr().unwrap())}]});
    db.execute_batch("CREATE TABLE config(id INTEGER PRIMARY KEY, data TEXT NOT NULL);")
        .unwrap();
    db.execute("INSERT INTO config VALUES(1,?)", [config.to_string()])
        .unwrap();
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: 28,
            cols: 110,
            ..Default::default()
        })
        .unwrap();
    let mut cmd = CommandBuilder::new("cmd.exe");
    cmd.args(["/D", "/C", "DH.exe --cli"]);
    cmd.cwd(path);
    cmd.env("DH_SMOKE_ID", token);
    cmd.env("TERM", "xterm-256color");
    cmd.env("NO_COLOR", "1");
    Fixture {
        root,
        db,
        listener,
        pair,
        cmd,
    }
}

// Exercise the shipped subsystem through a real parent console, not piped stdin.
#[tokio::test]
async fn console_shares_memory_and_saves_exactly_one_streamed_answer() {
    let Fixture {
        root,
        db,
        listener,
        pair,
        cmd,
    } = fixture().await;
    let path = root.path();
    let mut child = pair.slave.spawn_command(cmd).unwrap();
    drop(pair.slave);
    let mut input = pair.master.take_writer().unwrap();
    let mut output = pair.master.try_clone_reader().unwrap();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    std::thread::spawn(move || {
        let mut buffer = [0; 4096];
        while let Ok(n) = output.read(&mut buffer) {
            if n == 0 || tx.send(buffer[..n].to_vec()).is_err() {
                break;
            }
        }
    });
    // The console must see both deltas before the stream closes. A desktop
    // preview rolls over at 24 KiB, but stdout must not replay that suffix.
    let large = format!("{}cli-middle\n", "long-line-0123456789\n".repeat(1600));
    let expected = format!("cli-head\n{large}cli-confirmed");
    let (seen, mut seen_rx) = tokio::sync::mpsc::unbounded_channel();
    let server = async {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut bytes = Vec::new();
        loop {
            assert!(socket.read_buf(&mut bytes).await.unwrap() > 0);
            if let Some(pos) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                if let Ok(body) = serde_json::from_slice::<Value>(&bytes[pos + 4..]) {
                    assert_eq!(body["messages"][1]["content"], "hello-cli");
                    // /effort max uses the highest supported Chat Completions level.
                    assert_eq!(body["reasoning_effort"], "xhigh");
                    assert!(!body["tools"].to_string().contains("\"delegate\""));
                    assert!(body["messages"][0]["content"]
                        .as_str()
                        .unwrap()
                        .contains("note-for-cli"));
                    break;
                }
            }
        }
        socket
            .write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
            )
            .await
            .unwrap();
        for part in ["cli-head\n", large.as_str()] {
            let frame = json!({"choices":[{"delta":{"content":part}}]});
            socket
                .write_all(format!("data: {frame}\n\n").as_bytes())
                .await
                .unwrap();
            seen_rx.recv().await.unwrap();
        }
        socket.write_all(b"data: {\"choices\":[{\"delta\":{\"content\":\"cli-confirmed\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n").await.unwrap();
    };
    let mut transcript = Vec::new();
    let terminal = async {
        let mut sent = false;
        let mut stage = 0;
        while let Some(chunk) = rx.recv().await {
            transcript.extend(chunk);
            let text = String::from_utf8_lossy(&transcript);
            if text.contains("\x1b[6n") {
                input.write_all(b"\x1b[1;1R").unwrap();
                transcript.clear();
            } else if !sent && text.contains("read >") {
                // Imitate a conversation saved by the desktop using a non-default level.
                // Neither changing the previous chat nor an invalid level may replace it.
                db.execute("INSERT INTO sessions(id,title,model,updated,effort) VALUES('desktop','Resume me','test',unixepoch()*1000,'high')", []).unwrap();
                input.write_all(b"/memory global set keep-this-out\rn\r/memory global\r/check\rexplore: inspect\rreviewer: verify\r/end\r/effort low\r/resume desktop\r/effort max\r/agent off\rhello-cli\r").unwrap();
                sent = true;
            } else if (stage == 0 && text.contains("cli-head"))
                || (stage == 1 && text.contains("cli-middle"))
            {
                stage += 1;
                seen.send(()).unwrap();
            } else if text.contains("cli-confirmed") {
                input.write_all(b"/effort default\r/quit\r").unwrap();
                break;
            }
        }
    };
    let done = timeout(Duration::from_secs(22), async {
        tokio::join!(server, terminal);
        loop {
            if let Some(status) = child.try_wait().unwrap() {
                return status.success();
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    if done.is_err() {
        let _ = child.kill();
    }
    assert_eq!(
        done.ok(),
        Some(true),
        "{}",
        String::from_utf8_lossy(&transcript)
    );
    assert_eq!(
        fs::read_to_string(path.join("data/memory/global.md")).unwrap(),
        "note-for-cli"
    );
    let count: i64 = db
        .query_row(
            "SELECT count(*) FROM messages WHERE kind='assistant' AND body=?",
            [expected],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
    let saved: (String, String, bool, i64) = db.query_row(
        "SELECT id,effort,auto_delegate,(SELECT count(*) FROM sessions) FROM sessions WHERE id='desktop'",
        [], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)),
    ).unwrap();
    assert_eq!(saved, ("desktop".into(), String::new(), false, 1));
    let text = String::from_utf8_lossy(&transcript);
    assert!(text.contains(concat!("DH Agent v", env!("CARGO_PKG_VERSION"))));
    for row in include_str!("../../src/terminal-mark.txt").lines() {
        assert!(text.contains(row), "Missing console logo row: {row:?}");
    }
    for label in ["模型  loopback · local", "项目  独立会话", "记忆范围  全局"] {
        assert!(text.contains(label), "Missing console label: {label:?}");
    }
    assert!(text.contains("\"after\"") && text.contains("\"reviewer\""));
    assert_eq!(
        db.query_row("SELECT count(*) FROM messages WHERE kind='user'", [], |r| r
            .get::<_, usize>(0))
            .unwrap(),
        1
    );
    for marker in ["cli-head", "cli-middle", "cli-confirmed"] {
        assert_eq!(text.matches(marker).count(), 1, "{marker}");
    }
}

// The provider is a loopback fixture. All actions run inside the actual DH
// process with an isolated profile, real PowerShell and native approvals.
#[tokio::test]
async fn packaged_agent_reads_writes_runs_and_honors_denial() {
    let Fixture {
        root,
        db,
        listener,
        pair,
        cmd,
    } = fixture().await;
    let project = root.path().join("agent project");
    fs::create_dir(&project).unwrap();
    let nonce = uuid::Uuid::new_v4().to_string();
    fs::write(project.join("input.txt"), &nonce).unwrap();
    let mut child = pair.slave.spawn_command(cmd).unwrap();
    drop(pair.slave);
    let mut input = pair.master.take_writer().unwrap();
    let mut output = pair.master.try_clone_reader().unwrap();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    std::thread::spawn(move || {
        let mut buffer = [0; 4096];
        while let Ok(n) = output.read(&mut buffer) {
            if n == 0 || tx.send(buffer[..n].to_vec()).is_err() {
                break;
            }
        }
    });
    let mut screen = vec![];
    let mut decisions = 0;
    let console = async {
        let mut started = false;
        while let Some(bytes) = rx.recv().await {
            screen.extend(bytes);
            let text = String::from_utf8_lossy(&screen);
            if text.contains("\x1b[6n") {
                input.write_all(b"\x1b[1;1R").unwrap();
            } else if !started && text.contains("read >") {
                db.execute(
                    "INSERT INTO projects(id,name,host,path) VALUES('fixture','fixture','',?)",
                    [project.canonicalize().unwrap().to_str().unwrap()],
                )
                .unwrap();
                input
                    .write_all(b"/project fixture\r/ask\rcreate and verify a document\r")
                    .unwrap();
                started = true;
            } else if text.contains("[y/N]") {
                input
                    .write_all(if decisions < 2 { b"y\r" } else { b"n\r" })
                    .unwrap();
                decisions += 1;
            } else if started && text.contains("ask >") && decisions == 3 {
                input.write_all(b"/quit\r").unwrap();
                break;
            } else {
                continue;
            }
            screen.clear();
        }
    };
    let server = async {
        for n in 0..5 {
            let (mut sock, addr) = listener.accept().await.unwrap();
            assert!(addr.ip().is_loopback());
            let mut data = vec![];
            let req = loop {
                assert!(sock.read_buf(&mut data).await.unwrap() > 0);
                if let Some(p) = data.windows(4).position(|w| w == b"\r\n\r\n") {
                    if let Ok(v) = serde_json::from_slice::<Value>(&data[p + 4..]) {
                        break v;
                    }
                }
            };
            assert_eq!(req["stream"], true);
            let last = req["messages"].as_array().unwrap().last().unwrap();
            let body = last["content"].as_str().unwrap();
            if n > 0 {
                assert_eq!(last["role"], "tool");
                assert_eq!(last["tool_call_id"], format!("step-{n}"));
            }
            let action = match n {
                0 => {
                    assert_eq!(body, "create and verify a document");
                    ("read_file", json!({"path":"input.txt"}))
                }
                1 => {
                    assert_eq!(body, nonce);
                    (
                        "write_file",
                        json!({"path":"report.html","text":format!("<h1>{body}</h1>")}),
                    )
                }
                2 => {
                    assert!(body.contains("写入成功"));
                    (
                        "shell",
                        json!({"command":"$doc = Get-Content -LiteralPath .\\report.html -Raw; Write-Output ('verified:' + $doc)","description":"Verify the document in this project"}),
                    )
                }
                3 => {
                    assert!(body.contains(&format!("verified:<h1>{nonce}</h1>")));
                    (
                        "write_file",
                        json!({"path":"denied.txt","text":"should not exist"}),
                    )
                }
                _ => {
                    assert!(body.contains("工具失败"), "{body}");
                    sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"release-verified\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n").await.unwrap();
                    break;
                }
            };
            assert!(req["tools"]
                .as_array()
                .unwrap()
                .iter()
                .any(|t| t["function"]["name"] == action.0));
            let frame = json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":format!("step-{}",n+1),"type":"function","function":{"name":action.0,"arguments":action.1.to_string()}}]},"finish_reason":"tool_calls"}]});
            sock.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {frame}\n\ndata: [DONE]\n\n").as_bytes()).await.unwrap();
        }
    };
    let done = timeout(Duration::from_secs(25), async {
        tokio::join!(console, server);
        loop {
            if let Some(status) = child.try_wait().unwrap() {
                return status.success();
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await;
    if done.is_err() {
        let _ = child.kill();
    }
    assert_eq!(
        done.ok(),
        Some(true),
        "{}",
        String::from_utf8_lossy(&screen)
    );
    assert_eq!(decisions, 3);
    assert_eq!(
        fs::read_to_string(project.join("report.html")).unwrap(),
        format!("<h1>{nonce}</h1>")
    );
    assert!(!project.join("denied.txt").exists());
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM messages WHERE kind='assistant' AND body='release-verified'",
            [],
            |r| r.get::<_, usize>(0)
        )
        .unwrap(),
        1
    );
}
