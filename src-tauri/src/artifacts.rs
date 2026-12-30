//! Durable local outputs and legacy session files. Model input never selects an OS
//! directory. Preview and export address a successful tool message, not a path.
use crate::{
    runtime::Core,
    store::{self, field, id, Project},
    workspace as ws,
};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{collections::HashMap, fs, hash::Hasher, io::Read, path::Path};

fn validate_name(filename: &str) -> Result<()> {
    ws::valid_relative(filename)?;
    ensure!(
        filename == filename.trim()
            && !filename.contains([
                '\u{202a}', '\u{202b}', '\u{202c}', '\u{202d}', '\u{202e}', '\u{2066}', '\u{2067}',
                '\u{2068}', '\u{2069}'
            ])
            && filename.len() <= 180
            && !filename.starts_with('.')
            && !filename.contains(['/', '\\', ':', '<', '>', '|', '"', '*', '?'])
            && !filename.chars().any(char::is_control)
            && matches!(
                filename
                    .rsplit_once('.')
                    .map(|(_, ext)| ext.to_ascii_lowercase())
                    .as_deref(),
                Some(
                    "html"
                        | "htm"
                        | "svg"
                        | "css"
                        | "txt"
                        | "md"
                        | "json"
                        | "csv"
                        | "xml"
                        | "yaml"
                        | "yml"
                        | "tsv"
                )
            ),
        "请使用简单的文档文件名，例如 index.html"
    );
    Ok(())
}

pub(crate) fn validate_document(filename: &str, text: &str) -> Result<()> {
    validate_name(filename)?;
    ensure!(
        !text.trim().is_empty() && text.len() <= 1024 * 1024 && !text.contains('\0'),
        "文档须为 1 MiB 以内的非空文本"
    );
    Ok(())
}

fn folder(path: &Path) -> Result<Project> {
    Ok(Project {
        path: path.to_str().context("无效的用户目录")?.into(),
        ..Default::default()
    })
}

pub(crate) const WORKSPACE: &str = ".dh/workspace/default";

// Validate the complete relative path from the user's home, including .dh and
// workspace, so redirecting a parent via a junction cannot redirect a write.
pub(crate) fn workspace_home(core: &Core) -> Result<Project> {
    use tauri::Manager;
    if let Some(app) = &core.app {
        #[cfg(windows)]
        if std::env::var_os("DH_SMOKE_ID").is_some() {
            // windows_profile already verified the isolated test executable.
            return folder(&core.data);
        }
        return folder(&app.path().home_dir()?);
    }
    folder(&core.data)
}

fn relative(sid: &str, artifact: &str, filename: &str, storage: Option<&str>) -> Result<String> {
    ensure!(
        !sid.is_empty()
            && sid.len() <= 64
            && sid
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'-' | b'_')),
        "会话标识无效"
    );
    ensure!(
        uuid::Uuid::parse_str(artifact)?.to_string() == artifact,
        "文件标识无效"
    );
    let root = match storage {
        Some("workspace") => WORKSPACE,
        Some("output") => "outputs",
        None => "artifacts",
        _ => anyhow::bail!("未知文件记录"),
    };
    Ok(format!("{root}/{sid}/{artifact}/{filename}"))
}

async fn persist(folder: &Project, path: &str, text: &str) -> Result<()> {
    // create-new semantics also protect a destination changed while the native
    // Save As picker was open. Never silently overwrite the user's file.
    ws::write_local(folder, path, None, text, true).await?;
    ensure!(
        ws::read(folder, path).await?.as_deref() == Some(text),
        "文件写入后校验未通过"
    );
    Ok(())
}

// A conservative change check, not authentication. If the local copy was
// edited outside DH, never delete it as part of a chat cleanup.
fn fingerprint(bytes: &[u8]) -> String {
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    hash.write(bytes);
    format!("{:016x}", hash.finish())
}

pub(crate) async fn save(
    core: &Core,
    sid: &str,
    job: &str,
    filename: &str,
    text: &str,
) -> Result<String> {
    // Providers sometimes pass the virtual path used by their own Markdown
    // links. Discard only recognized aliases; never accept an OS path.
    let filename = [
        "sandbox:/mnt/data/",
        "sandbox:///mnt/data/",
        "/mnt/data/",
        "./",
    ]
    .iter()
    .find_map(|prefix| filename.strip_prefix(*prefix))
    .unwrap_or(filename);
    validate_document(filename, text)?;
    // Keep sibling outputs together so relative links work outside the app.
    // A repeated filename gets its own version, never overwrite a user's edit.
    let base = workspace_home(core)?;
    let mut artifact = uuid::Uuid::parse_str(job)
        .map(|v| v.to_string())
        .unwrap_or_else(|_| id());
    let mut path = relative(sid, &artifact, filename, Some("workspace"))?;
    if tokio::fs::try_exists(ws::local(&base, &path).await?).await? {
        artifact = id();
        path = relative(sid, &artifact, filename, Some("workspace"))?;
    }
    persist(&base, &path, text).await?;
    let receipt = json!({"artifact":artifact, "path":filename, "owner":sid, "bytes":text.len(), "storage":"workspace"});
    #[cfg(windows)]
    let receipt = {
        let mut receipt = receipt;
        receipt["sha256"] = Value::String(document_digest(text.as_bytes()));
        receipt
    };
    Ok(receipt.to_string())
}

#[cfg(windows)]
pub(crate) fn document_digest(bytes: &[u8]) -> String {
    use ring::digest::{digest, SHA256};
    digest(&SHA256, bytes)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

// Keep the private identifier out of tool replies sent to the provider.
pub(crate) fn record(activity: &mut Value, receipt: &str) -> Result<String> {
    let data: Value = serde_json::from_str(receipt)?;
    for key in ["artifact", "path", "owner", "bytes", "storage"] {
        activity[key] = data[key].clone();
    }
    if let Some(hash) = data.get("sha256") {
        activity["sha256"] = hash.clone();
    }
    Ok(format!(
        "已自动保存到本机并核对 {}（{} 字节），可直接打开文件卡片。",
        field(&data, "path")?,
        data["bytes"]
    ))
}

// Resolve from the tool receipt and the current authorization, never from
// a path or directory supplied by a link or the webview.
fn target(core: &Core, sid: &str, message: i64) -> Result<(Project, String)> {
    let db = core.conn();
    let (raw, root): (String, String) = db.query_row(
        "SELECT m.activity,coalesce(s.file_root,'') FROM messages m JOIN sessions s ON s.id=m.sid
         WHERE m.sid=? AND m.id=? AND m.kind='tool' AND m.label IN ('save_artifact','write_file','edit_file')",
        rusqlite::params![sid,message], |r| Ok((r.get(0)?,r.get(1)?))
    ).context("当前会话没有此文件")?;
    let a: Value = serde_json::from_str(&raw)?;
    if a["storage"] == "folder" {
        ensure!(
            a["ok"] == true
                && matches!(a["name"].as_str(), Some("write_file" | "edit_file"))
                && !root.is_empty()
                && store::settings(&db)?.prefs.standalone_folder == root,
            "此会话的文件夹授权已撤销"
        );
        let key = field(&a, "path")?;
        ws::valid_relative(key)?;
        return Ok((
            Project {
                id: format!("folder:{root}"),
                path: root,
                ..Default::default()
            },
            key.to_owned(),
        ));
    }
    let base = if a["storage"] == "workspace" {
        workspace_home(core)?
    } else {
        folder(&core.data)?
    };
    Ok((base, receipt_path(&a)?))
}

pub(crate) async fn location(core: &Core, sid: &str, message: i64) -> Result<std::path::PathBuf> {
    let (base, key) = target(core, sid, message)?;
    let file = ws::local(&base, &key).await?;
    ensure!(
        tokio::fs::metadata(&file).await.is_ok_and(|m| m.is_file()),
        "本地文件已移除"
    );
    Ok(file)
}

pub(crate) async fn open(core: &Core, sid: &str, message: i64, export: bool) -> Result<Value> {
    let (base, key) = target(core, sid, message)?;
    let name = Path::new(&key)
        .file_name()
        .and_then(|s| s.to_str())
        .context("无效文件名")?;
    let text = ws::read(&base, &key).await?.context("本地文件已移除")?;
    if !export {
        return Ok(json!(text));
    }
    validate_document(name, &text)?;
    let Some(choice) = rfd::AsyncFileDialog::new()
        .set_title("另存为新文件")
        .set_file_name(name)
        .save_file()
        .await
    else {
        return Ok(json!(false));
    };
    let dest = choice.path();
    let basename = dest
        .file_name()
        .and_then(|f| f.to_str())
        .context("文件名无效")?;
    validate_document(basename, &text)?;
    persist(
        &folder(dest.parent().context("目录无效")?)?,
        basename,
        &text,
    )
    .await?;
    Ok(json!(true))
}

// A fork copies only the messages in its selected prefix. Those actual tool
// rows authorize access to the same immutable version, even after deleting
// the original chat. No caller-supplied path or owner is used.
pub(crate) fn receipt_path(a: &Value) -> Result<String> {
    ensure!(
        a["name"] == "save_artifact" && a["ok"] == true,
        "无效的文件记录"
    );
    let name = field(a, "path")?;
    validate_name(name)?;
    relative(
        field(a, "owner")?,
        field(a, "artifact")?,
        name,
        a["storage"].as_str(),
    )
}

#[derive(Default)]
pub(crate) struct Cleanup(HashMap<String, String>);
impl Cleanup {
    pub(crate) fn collect(&mut self, db: &rusqlite::Connection, sid: &str) -> Result<()> {
        let mut stmt = db.prepare_cached("SELECT activity FROM messages WHERE sid=? AND kind='tool' AND label='save_artifact' AND activity IS NOT NULL")?;
        for raw in stmt.query_map([sid], |r| r.get::<_, String>(0))? {
            let Ok(a) = serde_json::from_str::<Value>(&raw?) else {
                continue;
            };
            // Only legacy, ephemeral copies have cleanup fingerprints.
            if !a["storage"].is_null() {
                continue;
            }
            if let (Ok(path), Ok(hash)) = (receipt_path(&a), field(&a, "fingerprint")) {
                self.0.insert(path, hash.into());
            }
        }
        Ok(())
    }

    // Never run against a partially deleted batch. A shared artifact belongs
    // to every remaining branch which contains its receipt.
    pub(crate) fn exclude_shared(&mut self, db: &rusqlite::Connection) -> Result<()> {
        if self.0.is_empty() {
            return Ok(());
        }
        let mut stmt = db.prepare_cached("SELECT activity FROM messages WHERE kind='tool' AND label='save_artifact' AND activity IS NOT NULL")?;
        for raw in stmt.query_map([], |r| r.get::<_, String>(0))? {
            if let Ok(a) = serde_json::from_str::<Value>(&raw?) {
                if let Ok(path) = receipt_path(&a) {
                    self.0.remove(&path);
                }
            }
        }
        Ok(())
    }

    // Runs after commit and outside database/scheduler locks. Do not recurse
    // through an application directory, a symlink, or an unexpected file.
    pub(crate) fn finish(self, data: &Path) {
        if self.0.is_empty() {
            return;
        }
        let Ok(base) = fs::canonicalize(data) else {
            return;
        };
        for (key, hash) in self.0 {
            let path = key.split('/').fold(base.clone(), |p, part| p.join(part));
            if !fs::canonicalize(&path).is_ok_and(|real| real == path) || !path.is_file() {
                continue;
            }
            let Ok(file) = fs::File::open(&path) else {
                continue;
            };
            let mut bytes = Vec::new();
            if file.take(1024 * 1024 + 1).read_to_end(&mut bytes).is_err()
                || bytes.len() > 1024 * 1024
                || fingerprint(&bytes) != hash
            {
                continue;
            }
            if fs::remove_file(&path).is_ok() {
                if let Some(folder) = path.parent() {
                    let _ = fs::remove_dir(folder);
                    if let Some(session) = folder.parent() {
                        let _ = fs::remove_dir(session);
                    }
                }
            }
        }
    }
}
