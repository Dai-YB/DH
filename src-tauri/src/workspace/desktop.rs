use super::{valid_relative, Project, MAX_FILE};
use crate::store::{field, Extension};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout,
};

pub fn validate_remote(p: &Project) -> Result<()> {
    ensure!(
        !p.host.is_empty()
            && !p.host.starts_with('-')
            && p.host
                .bytes()
                .all(|x| x.is_ascii_alphanumeric() || b".:-_@".contains(&x)),
        "使用 SSH 配置别名或 user@host"
    );
    ensure!(
        p.path.starts_with('/') && !p.path.contains(['\n', '\r', '\0']),
        "远程工作区请使用绝对路径"
    );
    Ok(())
}
pub async fn normalize(mut p: Project) -> Result<Project> {
    if p.host.is_empty() {
        ensure!(
            Path::new(&p.path).is_absolute() && fs::metadata(&p.path).await?.is_dir(),
            "请选择已有文件夹"
        );
        p.path = fs::canonicalize(p.path)
            .await?
            .to_string_lossy()
            .into_owned();
    } else {
        p.host = p.host.trim().to_owned();
        validate_remote(&p)?;
        p.path = remote(&p, "root", "", None, None)
            .await?
            .as_str()
            .context("远端未返回工作区路径")?
            .to_owned();
        validate_remote(&p)?;
    }
    if p.name.trim().is_empty() {
        p.name = Path::new(&p.path)
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        if p.name.is_empty() {
            p.name = p.path.clone()
        }
    }
    Ok(p)
}
pub(super) fn process(name: &str) -> Command {
    let mut c = Command::new(name);
    c.kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    c.creation_flags(0x08000000);
    c
}
pub(super) fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}
pub(super) fn ssh_args(p: &Project, interactive: bool) -> Result<[&str; 11]> {
    validate_remote(p)?;
    Ok([
        if interactive { "-tt" } else { "-T" },
        "-oBatchMode=yes",
        "-oStrictHostKeyChecking=yes",
        "-oConnectTimeout=12",
        "-oServerAliveInterval=15",
        "-oServerAliveCountMax=2",
        "-oForwardAgent=no",
        "-oClearAllForwardings=yes",
        "-oForwardX11=no",
        "--",
        &p.host,
    ])
}
fn ssh(p: &Project) -> Result<Command> {
    let mut c = process("ssh");
    c.args(ssh_args(p, false)?);
    Ok(c)
}
// A build can put diagnostics on either pipe. Preserve both endings without
// concatenating the full logs or changing the independent capture limits.
pub(super) fn failure_output(stderr: &str, stdout: &str) -> String {
    const LIMIT: usize = 4000;
    const CUT: &str = "\n[…中间输出已截断…]\n";
    fn append(dst: &mut String, text: &str, budget: usize) {
        if text.chars().nth(budget).is_none() {
            dst.push_str(text);
            return;
        }
        // The only shortened streams get at least half the budget.
        let available = budget - CUT.chars().count();
        let head = available / 3;
        let tail = available - head;
        let first = text.char_indices().nth(head).unwrap().0;
        let last = text.char_indices().rev().nth(tail - 1).unwrap().0;
        dst.push_str(&text[..first]);
        dst.push_str(CUT);
        dst.push_str(&text[last..]);
    }
    let separate = !stderr.is_empty() && !stdout.is_empty() && !stderr.ends_with('\n');
    let budget = LIMIT - usize::from(separate);
    let half = budget / 2;
    // Unused space on either pipe belongs to the other one.
    let stderr_budget = if stderr.chars().nth(half).is_none() {
        stderr.chars().count()
    } else {
        budget - stdout.chars().take(half).count()
    };
    let mut out = String::new();
    append(&mut out, stderr, stderr_budget);
    if separate {
        out.push('\n');
    }
    append(&mut out, stdout, budget - stderr_budget);
    out
}

pub(super) async fn capture(mut c: Command, input: Vec<u8>, max: u64) -> Result<String> {
    let input_is_rpc = !input.is_empty();
    let mut child = c.spawn().context("无法启动程序")?;
    let mut stdin = child.stdin.take().unwrap();
    let mut out = child.stdout.take().unwrap().take(max + 1);
    let mut err = child.stderr.take().unwrap().take(65537);
    let mut bytes = Vec::new();
    let mut errors = Vec::new();
    let result = timeout(Duration::from_secs(120), async {
        let send = async move {
            if !input.is_empty() {
                stdin.write_all(&input).await?;
            }
            drop(stdin);
            Ok::<_, anyhow::Error>(())
        };
        let read = async {
            out.read_to_end(&mut bytes).await?;
            ensure!(bytes.len() as u64 <= max, "输出过大，请缩小范围");
            Ok::<_, anyhow::Error>(())
        };
        let read_err = async {
            err.read_to_end(&mut errors).await?;
            ensure!(errors.len() <= 65536, "错误输出过大");
            Ok::<_, anyhow::Error>(())
        };
        tokio::try_join!(send, read, read_err)?;
        Ok::<_, anyhow::Error>(child.wait().await?)
    })
    .await
    .context("操作超过 120 秒")??;
    let error = String::from_utf8_lossy(&errors);
    let text = String::from_utf8_lossy(&bytes);
    if !result.success() {
        let code = result
            .code()
            .map_or_else(|| result.to_string(), |n| n.to_string());
        bail!("退出码 {code}：{}", failure_output(&error, &text));
    }
    // SSH banners belong to stderr, not the helper's JSON frame.
    if !input_is_rpc && !error.is_empty() && !text.is_empty() {
        return Ok(format!(
            "{}\n{}",
            text.trim_end_matches(['\r', '\n']),
            error
        ));
    }
    Ok(if text.is_empty() {
        error.into_owned()
    } else {
        text.into_owned()
    })
}
pub(super) async fn remote(
    p: &Project,
    op: &str,
    path: &str,
    expected: Option<&str>,
    text: Option<&str>,
) -> Result<Value> {
    valid_relative(path)?;
    let mut c = ssh(p)?;
    c.arg(format!(
        "python3 -I -c {}",
        shell_quote(include_str!("../remote.py"))
    ));
    let bytes =
        serde_json::to_vec(&json!({"root":p.path,"op":op,"path":path,"old":expected,"text":text}))?;
    let response = capture(c, bytes, 6 * MAX_FILE + 128)
        .await
        .with_context(|| {
            if op == "write" {
                "远程写入未确认，请重新读取文件核对，未自动重试"
            } else {
                "SSH 直连失败，请检查主机信任、密钥和远端 Python 3"
            }
        })?;
    serde_json::from_str(&response).context("远端返回了无效的文件响应")
}
// PowerShell treats verbatim paths as provider paths instead of ordinary drive paths.
pub(super) fn shell_dir(p: &Project) -> &std::path::Path {
    let path = std::path::Path::new(&p.path);
    #[cfg(windows)]
    let path = dunce::simplified(path);
    path
}
pub async fn run(p: &Project, cmd: &str, git: bool) -> Result<String> {
    ensure!(!p.path.is_empty(), "请先选择项目");
    let mut c;
    if git {
        let args: &[&str] = match cmd {
            "status" => &["status", "--short", "--branch"],
            "diff" => &["diff", "--no-ext-diff", "--no-textconv"],
            "cached" => &["diff", "--no-ext-diff", "--no-textconv", "--cached"],
            "log" => &["log", "-20", "--oneline"],
            _ => bail!("未知 Git 操作"),
        };
        if p.host.is_empty() {
            c = process("git");
            c.current_dir(shell_dir(p))
                .args([
                    "-c",
                    "core.fsmonitor=false",
                    "--no-optional-locks",
                    "--no-pager",
                ])
                .args(args);
        } else {
            c = ssh(p)?;
            c.arg(format!(
                "cd {} && git -c core.fsmonitor=false --no-optional-locks --no-pager {}",
                shell_quote(&p.path),
                args.join(" ")
            ));
        }
    } else if !p.host.is_empty() {
        c = ssh(p)?;
        c.arg(format!(
            "cd {} && sh -c {}",
            shell_quote(&p.path),
            shell_quote(cmd)
        ));
    } else {
        if cfg!(windows) {
            c = process("powershell.exe");
            c.args(["-NoProfile","-NonInteractive","-Command",&format!("[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[Console]::OutputEncoding; $ErrorActionPreference='Stop'\n{cmd}\nif ($LASTEXITCODE) {{exit $LASTEXITCODE}}")]);
        } else {
            c = process("sh");
            c.args(["-c", cmd]);
        }
        c.current_dir(shell_dir(p));
    }
    capture(c, vec![], 2 * MAX_FILE).await
}

// Only exposed to explicit workbench actions; never registered as a read-only agent tool.
pub async fn git_change(p: &Project, op: &str, arg: &str) -> Result<String> {
    ensure!(
        !p.path.is_empty() && !arg.trim().is_empty(),
        "项目和参数不能为空"
    );
    let args = match op {
        "stage" | "unstage" => {
            valid_relative(arg)?;
            ensure!(arg != ".", "请指定文件");
            if op == "stage" {
                vec!["add", "--", arg]
            } else {
                vec!["restore", "--staged", "--", arg]
            }
        }
        "commit" => vec!["commit", "-m", arg],
        _ => bail!("未知 Git 操作"),
    };
    let mut cmd = if p.host.is_empty() {
        let mut c = process("git");
        c.current_dir(shell_dir(p))
            .arg("--literal-pathspecs")
            .args(args);
        c
    } else {
        let mut c = ssh(p)?;
        let command = args
            .iter()
            .map(|a| shell_quote(a))
            .collect::<Vec<_>>()
            .join(" ");
        c.arg(format!(
            "cd {} && git --literal-pathspecs {command}",
            shell_quote(&p.path)
        ));
        c
    };
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    capture(cmd, vec![], MAX_FILE).await
}

// The SDK owns initialization, framing, request IDs and child lifetime.
pub async fn mcp(ext: &Extension, tool: &str, args: &Value) -> Result<String> {
    use rmcp::{model::CallToolRequestParams, transport::TokioChildProcess, ServiceExt};
    let spec: Value = serde_json::from_str(&ext.body)?;
    let mut cmd = process(field(&spec, "command")?);
    if let Some(args) = spec["args"].as_array() {
        for a in args {
            cmd.arg(a.as_str().context("MCP args 仅支持字符串")?);
        }
    }
    cmd.stderr(Stdio::null());
    timeout(Duration::from_secs(60), async {
        let client = ().serve(TokioChildProcess::new(cmd)?).await?;
        let output = if tool.is_empty() {
            serde_json::to_string(&client.list_all_tools().await?)?
        } else {
            let request = CallToolRequestParams::new(tool.to_owned())
                .with_arguments(args.as_object().context("MCP 参数必须为对象")?.clone());
            serde_json::to_string(&client.call_tool(request).await?)?
        };
        let _ = client.cancel().await;
        Ok::<_, anyhow::Error>(output)
    })
    .await?
}

#[cfg(windows)]
pub async fn window_action(action: &str, button: &str, text: &str, target: Value) -> Result<Value> {
    ensure!(
        match action {
            "pick" | "buttons" | "fields" => button.is_empty() && text.is_empty(),
            "press" | "fill" | "scroll"
                if !button.trim().is_empty()
                    && button.chars().count() <= 100
                    && !button.contains(char::is_control) =>
                match action {
                    "fill" =>
                        !text.is_empty()
                            && text.len() <= 2048
                            && !text.contains(char::is_control)
                            && crate::history_export::redact(text) == text,
                    "scroll" => matches!(text, "up" | "down"),
                    _ => text.is_empty(),
                },
            _ => false,
        },
        "不支持此操作"
    );
    if action == "pick" {
        ensure!(target.is_null(), "窗口选择不接受外部目标");
    } else {
        ensure!(
            target["pid"].as_u64().is_some_and(|pid| {
                pid > 0 && pid <= i32::MAX as u64 && pid != u64::from(std::process::id())
            }) && target["window"].as_i64().is_some_and(|hwnd| hwnd > 0)
                && target["born"]
                    .as_str()
                    .is_some_and(|s| s.parse::<u64>().is_ok_and(|n| n > 0))
                && target["title"]
                    .as_str()
                    .is_some_and(|s| !s.is_empty() && !s.contains('\0')),
            "授权窗口标识无效，未执行操作"
        );
    }
    let path =
        std::path::PathBuf::from(std::env::var_os("SystemRoot").context("没有找到 Windows")?)
            .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let mut c = process(path.to_str().context("无法启动 Windows PowerShell")?);
    c.current_dir(path.parent().unwrap()).args([
        "-NoProfile",
        "-NonInteractive",
        "-MTA",
        "-Command",
        include_str!("window.ps1"),
    ]);
    let args = serde_json::to_vec(
        &serde_json::json!({"owner":std::process::id(),"action":action,"button":button,"text":text,"target":target}),
    )?;
    // Do not disclose names of other windows or OS diagnostics to the model.
    let unresolved = "无法确认窗口操作结果，请用户核实，不要重试。";
    let raw = timeout(Duration::from_secs(12), capture(c, args, 128 * 1024))
        .await
        .ok()
        .and_then(|r| r.ok())
        .context(unresolved)?;
    let result: Value = serde_json::from_str(&raw).ok().context(unresolved)?;
    if let Some(reason) = result["reason"].as_str() {
        let message = match reason {
            "window" => "授权窗口已关闭或标识发生变化",
            "ambiguous" => "存在多个同名控件，无法确认目标",
            "missing" => "未找到名称完全匹配、可见且允许操作的控件",
            "changed" => "目标控件的状态或名称已变化",
            "readonly" => "目标输入框为只读",
            "unsupported" => "目标控件不支持所请求的自动化操作",
            _ => bail!(unresolved),
        };
        bail!("{message}，未执行操作。请用户核实，不要重试。");
    }
    ensure!(
        if matches!(action, "press" | "fill" | "scroll") {
            result == true
        } else {
            result.is_array()
        },
        "{unresolved}"
    );
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failure_output_keeps_both_diagnostic_tails_in_one_budget() {
        let err = format!("编译器\n{}\n🧩 编译失败", "诊断".repeat(5000));
        let out = format!("开始构建\n{}\n🧪 测试失败", "任务".repeat(5000));
        let report = failure_output(&err, &out);
        assert_eq!(report.chars().count(), 4000);
        assert!(report.starts_with("编译器\n"));
        assert!(report.contains("🧩 编译失败\n开始构建"));
        assert!(report.ends_with("🧪 测试失败"));
        assert_eq!(report.matches("中间输出已截断").count(), 2);
        assert!(!report.contains('\u{fffd}'));
    }

    #[test]
    fn failure_output_uses_available_space_and_leaves_small_logs_intact() {
        assert_eq!(failure_output("警告\n", "明细"), "警告\n明细");
        assert_eq!(failure_output("", ""), "");
        let exact = "🚀".repeat(4000);
        assert_eq!(failure_output("", &exact), exact);
        assert_eq!(failure_output(&exact, ""), exact);
        let over = format!("{exact}末");
        for report in [
            failure_output("", &over),
            failure_output(&over, ""),
            failure_output("短", &over),
            failure_output(&over, "短"),
        ] {
            assert_eq!(report.chars().count(), 4000);
            assert!(report.contains("中间输出已截断"));
            assert!(report.contains('末'));
        }
    }

    #[tokio::test]
    async fn failed_process_preserves_exit_code_and_last_error() {
        let mut cmd = if cfg!(windows) {
            process("powershell.exe")
        } else {
            process("sh")
        };
        if cfg!(windows) {
            cmd.args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "[Console]::Error.WriteLine('begin' + ('x' * 6000) + 'last-error'); exit 7",
            ]);
        } else {
            cmd.args(["-c", "printf 'begin%06000dlast-error\\n' 0 >&2; exit 7"]);
        }
        let error = capture(cmd, vec![], 8192).await.unwrap_err().to_string();
        assert!(error.starts_with("退出码 7：begin"));
        assert!(error.contains("中间输出已截断"));
        assert!(error.trim_end().ends_with("last-error"));
    }
}
