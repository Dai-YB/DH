//! On-demand stdio LSP. Only trusted, installed servers; no shell or server-supplied edits.
use super::{
    desktop::{process, shell_dir},
    local, read, Project,
};
use anyhow::{bail, ensure, Context, Result};
use lsp_types::{Position, PublishDiagnosticsParams};
use reqwest::Url;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{ChildStdin, ChildStdout},
    sync::Semaphore,
};

// Never leave an indexer per project or per conversation running in the background.
static SLOT: Semaphore = Semaphore::const_new(1);
fn server(path: &str) -> Result<(&'static str, &'static str, &'static [&'static str])> {
    let ext = Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    Ok(match ext.as_str() {
        "c" | "h" | "cc" | "cpp" | "hpp" | "cxx" => (
            "clangd",
            if ext == "c" { "c" } else { "cpp" },
            &[
                "--background-index=false",
                "--clang-tidy=false",
                "--enable-config=false",
                "-j=2",
            ],
        ),
        "rs" => ("rust-analyzer", "rust", &[]),
        "go" => ("gopls", "go", &[]),
        "py" | "pyi" => ("pyright-langserver", "python", &["--stdio"]),
        "ts" | "tsx" | "js" | "jsx" => (
            "typescript-language-server",
            match ext.as_str() {
                "ts" => "typescript",
                "tsx" => "typescriptreact",
                "jsx" => "javascriptreact",
                _ => "javascript",
            },
            &["--stdio"],
        ),
        _ => bail!("此文件类型没有配置语言服务"),
    })
}
fn executable(name: &str, root: &Path) -> Result<PathBuf> {
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .filter(|p| p.is_absolute())
        .map(|p| p.join(&file))
        .filter(|p| p.is_file())
        .find(|p| p.canonicalize().is_ok_and(|p| !p.starts_with(root)))
        .with_context(|| format!("未找到 {file}，请将已安装的语言服务器加入系统 PATH 后重启 DH"))
}
fn uri(file: &Path) -> Result<Url> {
    #[cfg(windows)]
    let file = dunce::simplified(file);
    Url::from_file_path(file).map_err(|_| anyhow::anyhow!("无法解析项目路径"))
}
async fn send(input: &mut ChildStdin, v: Value) -> Result<()> {
    let raw = serde_json::to_vec(&v)?;
    input
        .write_all(format!("Content-Length: {}\r\n\r\n", raw.len()).as_bytes())
        .await?;
    input.write_all(&raw).await?;
    input.flush().await?;
    Ok(())
}
async fn recv(input: &mut BufReader<ChildStdout>) -> Result<Value> {
    let mut header = String::new();
    let mut len = None;
    loop {
        let old = header.len();
        let n = input.take(4097).read_line(&mut header).await?;
        ensure!(n > 0 && header.len() <= 4096, "语言服务已退出或协议头无效");
        let line = header[old..].trim();
        if line.is_empty() {
            break;
        }
        if let Some((key, v)) = line.split_once(':') {
            if key.eq_ignore_ascii_case("Content-Length") {
                len = Some(v.trim().parse::<usize>()?);
            }
        }
    }
    let len = len.context("语言服务未提供响应长度")?;
    ensure!(len <= 4 * 1024 * 1024, "语言服务响应过大，请缩小查询");
    let mut raw = vec![0; len];
    input.read_exact(&mut raw).await?;
    Ok(serde_json::from_slice(&raw)?)
}
fn location(text: &str, pos: Position) -> Value {
    json!({"line":pos.line+1,"column":pos.character+1,"text":crate::store::short(text,420)})
}
async fn results(p: &Project, action: &str, value: Value) -> Result<Vec<Value>> {
    if action == "hover" {
        let raw = &value["contents"];
        let text = raw
            .as_str()
            .or_else(|| raw["value"].as_str())
            .map(str::to_owned)
            .unwrap_or_else(|| raw.to_string());
        return Ok(if raw.is_null() {
            vec![]
        } else {
            vec![json!({"text":crate::store::short(&text,2400)})]
        });
    }
    let mut results = Vec::new();
    let mut stack = vec![&value];
    while let Some(row) = stack.pop() {
        if results.len() >= 50 {
            break;
        }
        if let Some(arr) = row.as_array() {
            stack.extend(arr.iter().rev());
            continue;
        }
        if row.is_null() {
            continue;
        }
        if let Some(children) = row.get("children") {
            stack.push(children);
        }
        let loc = row.get("location").unwrap_or(row);
        let range = loc
            .get("selectionRange")
            .or_else(|| loc.get("targetSelectionRange"))
            .unwrap_or(&loc["range"]);
        let Ok(pos) = serde_json::from_value::<Position>(range["start"].clone()) else {
            continue;
        };
        let mut hit = location(row["name"].as_str().unwrap_or(action), pos);
        if let Some(u) = loc
            .get("uri")
            .or_else(|| loc.get("targetUri"))
            .and_then(Value::as_str)
        {
            let Ok(file) = Url::parse(u)?.to_file_path() else {
                continue;
            };
            let Ok(rel) = file.strip_prefix(shell_dir(p)) else {
                continue;
            };
            let Some(rel) = rel.to_str() else { continue };
            if local(p, rel).await.is_err() {
                continue;
            }
            hit["path"] = json!(rel.replace('\\', "/"));
        }
        results.push(hit);
    }
    Ok(results)
}

pub async fn query(p: &Project, path: &str, action: &str, line: u64, column: u64) -> Result<Value> {
    ensure!(
        !p.id.is_empty() && p.host.is_empty(),
        "语义分析仅支持本地项目"
    );
    let method = match action {
        "symbols" => "documentSymbol",
        "diagnostics" => "diagnostic",
        "definition" => "definition",
        "references" => "references",
        "hover" => "hover",
        _ => bail!("无效语义操作"),
    };
    let (name, lang, args) = server(path)?;
    let _slot = SLOT.acquire().await?;
    let document = read(p, path).await?.context("文件不存在")?;
    let file = uri(&local(p, path).await?)?;
    let root = uri(shell_dir(p))?;
    let exec = executable(name, Path::new(&p.path))?;
    let mut cmd = process(exec.to_str().context("语言服务路径无效")?);
    let mut child = cmd
        .current_dir(shell_dir(p))
        .args(args)
        .stderr(Stdio::null())
        .spawn()
        .context("启动语言服务失败")?;
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    let run = async {
        let options = json!({"cargo":{"buildScripts":{"enable":false}},"procMacro":{"enable":false},"checkOnSave":false});
        send(&mut input,json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"processId":std::process::id(),"rootUri":root.as_str(),"workspaceFolders":[{"uri":root.as_str(),"name":p.name}],"initializationOptions":options,"capabilities":{"textDocument":{"documentSymbol":{"hierarchicalDocumentSymbolSupport":true},"publishDiagnostics":{},"hover":{"contentFormat":["plaintext"]}}}}})).await?;
        let mut opened = false;
        for _ in 0..512 {
            let m = recv(&mut output).await?;
            if let Some(request) = m["method"].as_str() {
                if !m["id"].is_null() {
                    let reply = match request {
                        "workspace/configuration" => {
                            json!({"jsonrpc":"2.0","id":m["id"],"result":vec![&options;m["params"]["items"].as_array().map_or(0,|a|a.len().min(64))]})
                        }
                        _ => {
                            json!({"jsonrpc":"2.0","id":m["id"],"error":{"code":-32601,"message":"Unsupported client request"}})
                        }
                    };
                    send(&mut input, reply).await?;
                } else if opened
                    && action == "diagnostics"
                    && request == "textDocument/publishDiagnostics"
                {
                    let msg: PublishDiagnosticsParams =
                        serde_json::from_value(m["params"].clone())?;
                    let url = Url::parse(msg.uri.as_str())?;
                    if url.to_file_path() != file.to_file_path()
                        || msg.version.is_some_and(|v| v != 1)
                    {
                        continue;
                    }
                    let hits = msg
                        .diagnostics
                        .iter()
                        .take(50)
                        .map(|d| {
                            let mut hit = location(&d.message, d.range.start);
                            hit["severity"] = json!(d.severity);
                            hit
                        })
                        .collect::<Vec<_>>();
                    return Ok(
                        json!({"server":name,"hits":hits,"truncated":msg.diagnostics.len()>50}),
                    );
                }
                continue;
            }
            ensure!(
                m["error"].is_null(),
                "{name} 不支持该查询或分析失败：{}",
                crate::store::short(m["error"]["message"].as_str().unwrap_or("unknown"), 260)
            );
            if m["id"] == 1 && !opened {
                send(
                    &mut input,
                    json!({"jsonrpc":"2.0","method":"initialized","params":{}}),
                )
                .await?;
                send(&mut input,json!({"jsonrpc":"2.0","method":"textDocument/didOpen","params":{"textDocument":{"languageId":lang,"uri":file.as_str(),"version":1,"text":document}}})).await?;
                opened = true;
                if action != "diagnostics" {
                    let mut params = json!({"textDocument":{"uri":file.as_str()}});
                    if action != "symbols" {
                        ensure!(
                            (1..=1048577).contains(&line) && (1..=1048577).contains(&column),
                            "行列从 1 开始"
                        );
                        params["position"] =
                            json!(Position::new((line - 1) as u32, (column - 1) as u32));
                    }
                    if action == "references" {
                        params["context"] = json!({"includeDeclaration":true});
                    }
                    send(&mut input,json!({"jsonrpc":"2.0","method":format!("textDocument/{method}"),"id":2,"params":params})).await?;
                }
            } else if m["id"] == 2 && opened {
                let hits = results(p, action, m["result"].clone()).await?;
                return Ok(json!({"server":name,"hits":hits,"truncated":hits.len()==50}));
            }
        }
        bail!("语言服务通知过多，查询已停止")
    };
    let result = tokio::time::timeout(Duration::from_secs(18), run).await;
    drop(input);
    let _ = child.kill().await;
    result.context("语言服务未及时返回，请检查环境。未返回诊断不代表没有错误")?
}

#[tokio::test]
async fn clangd_symbols_definition_and_actual_diagnostics() {
    let dir = tempfile::tempdir().unwrap();
    if executable("clangd", dir.path()).is_err() {
        eprintln!("clangd not installed");
        return;
    }
    let p = Project {
        id: "p".into(),
        path: dir.path().canonicalize().unwrap().to_str().unwrap().into(),
        ..Default::default()
    };
    let file = "示例 file.cpp";
    std::fs::write(
        dir.path().join(file),
        "int twice(int x) {return x+x;}\nint f(){return twice(2);}\nint bad = ;\n",
    )
    .unwrap();
    let result = query(&p, file, "symbols", 1, 1).await.unwrap();
    assert!(result.to_string().contains("twice"), "{result}");
    let result = query(&p, file, "definition", 2, 17).await.unwrap();
    assert_eq!(result["hits"][0]["line"], 1, "{result}");
    let result = query(&p, file, "diagnostics", 1, 1).await.unwrap();
    assert_eq!(result["hits"][0]["line"], 3, "{result}");
}
