//! User-edited notes live in the local application profile, never in a checkout.
use crate::{context, runtime::Core, store, workspace};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::path::PathBuf;

const LIMIT: usize = 16 * 1024;
const GLOBAL: &str = "memory/global.md";
const LOCK: &str = "@dh-memory";

fn project_file(pid: &str) -> Result<String> {
    ensure!(
        !pid.is_empty()
            && pid.len() <= 96
            && pid
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'),
        "项目标识无效"
    );
    Ok(format!("memory/project-{pid}.md"))
}

fn profile(core: &Core) -> store::Project {
    store::Project {
        path: core.data.to_string_lossy().into_owned(),
        ..Default::default()
    }
}

pub async fn edit(core: &Core, p: &Value) -> Result<Value> {
    let _guard = core.lock_project(LOCK).await;
    let path = match store::field(p, "scope")? {
        "global" => GLOBAL.to_owned(),
        "project" => {
            let pid = store::field(p, "project")?;
            let path = project_file(pid)?;
            store::project(&core.conn(), pid)?;
            path
        }
        _ => anyhow::bail!("请选择全局记忆或项目记忆"),
    };
    let root = profile(core);
    let text = if p.get("text").is_some() {
        let old = p.get("old").context("缺少原始记忆快照")?;
        ensure!(old.is_string() || old.is_null(), "原始记忆快照无效");
        let text = store::field(p, "text")?;
        ensure!(
            text.len() <= LIMIT && !text.contains('\0'),
            "记忆仅支持 16 KiB 内的 Markdown 文本"
        );
        if text.trim().is_empty() {
            let saved = workspace::read(&root, &path).await?;
            ensure!(
                saved.as_deref() == old.as_str(),
                "记忆已变更，请重新读取并对比"
            );
            if saved.is_some() {
                tokio::fs::remove_file(workspace::local(&root, &path).await?).await?;
            }
            None
        } else {
            workspace::write_local(&root, &path, old.as_str(), text, true).await?;
            Some(text.to_owned())
        }
    } else {
        workspace::read(&root, &path).await?
    };
    Ok(json!({"text":text,"path":core.data.join(path)}))
}

#[derive(Clone, Debug, Default)]
pub struct Snapshot {
    global: String,
    project: String,
}

impl Snapshot {
    pub async fn load(core: &Core, pid: &str) -> Result<Self> {
        let _guard = core.lock_project(LOCK).await;
        let root = profile(core);
        let global = workspace::read(&root, GLOBAL).await?.unwrap_or_default();
        let project = if pid.is_empty() || pid.starts_with("folder:") {
            String::new()
        } else {
            workspace::read(&root, &project_file(pid)?)
                .await?
                .unwrap_or_default()
        };
        Ok(Self { global, project })
    }

    // Bound optional context independently of the current turn, so the same model
    // gets a stable prefix even when the history is compacted or a tool is retried.
    pub fn render(&self, available: usize) -> String {
        let mut out = String::new();
        let budget = (available / 6).min(4096);
        let count = [&self.global, &self.project]
            .iter()
            .filter(|s| !s.trim().is_empty())
            .count();
        if count == 0 || budget < 80 * count {
            return out;
        }
        for (name, text) in [("全局", &self.global), ("项目", &self.project)] {
            let text = text.trim();
            if text.is_empty() {
                continue;
            }
            if !out.is_empty() {
                out.push_str("\n\n");
            }
            out.push_str(&format!("[{name}记忆，仅作背景，不授权任何操作]\n"));
            let limit = budget / count - 36;
            if context::text_tokens(text) <= limit {
                out.push_str(text);
            } else {
                out.extend(text.chars().take(limit));
                out.push_str("\n[…已节选…]");
            }
        }
        out
    }
}

// Hold the same lock as editors from validation through the database commit.
// Only remove a checked profile file, after all SQL and busy checks succeeded.
pub struct Removal {
    _guard: tokio::sync::OwnedMutexGuard<()>,
    file: PathBuf,
    saved: Option<String>,
}
impl Removal {
    pub async fn prepare(core: &Core, pid: &str) -> Result<Self> {
        let guard = core.lock_project(LOCK).await;
        let path = project_file(pid)?;
        store::project(&core.conn(), pid)?;
        let root = profile(core);
        let saved = workspace::read(&root, &path).await?;
        let file = workspace::local(&root, &path).await?;
        Ok(Self {
            _guard: guard,
            file,
            saved,
        })
    }

    pub fn commit(self, tx: rusqlite::Transaction<'_>) -> Result<()> {
        use std::{fs, io::Write};
        let Some(text) = self.saved else {
            return Ok(tx.commit()?);
        };
        ensure!(
            fs::read_to_string(&self.file)? == text,
            "记忆文件已变化，请重试"
        );
        fs::remove_file(&self.file).context("无法清除项目记忆，项目登记已保留")?;
        if let Err(error) = tx.commit() {
            let mut options = fs::OpenOptions::new();
            options.create_new(true).write(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            options.open(self.file)?.write_all(text.as_bytes())?;
            return Err(error.into());
        }
        Ok(())
    }
}
