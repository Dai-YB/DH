//! Windows releases have exactly two assets. The signed index lives in the release notes.
#[cfg(test)]
mod tests;

use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use futures_util::StreamExt;
use ring::{digest, signature};
use semver::Version;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs::{self, File},
    io::{Read, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, Instant},
};
use tauri::Emitter;
use tempfile::TempDir;
use tokio::io::AsyncWriteExt;

const REPO: &str = match option_env!("DH_UPDATE_REPO") {
    Some(v) => v,
    None => "",
};
const KEY: &str = match option_env!("DH_UPDATE_PUBLIC_KEY") {
    Some(v) => v,
    None => "",
};
const CURRENT: &str = env!("CARGO_PKG_VERSION");
const MAX_PACKAGE: u64 = 128 * 1024 * 1024;
const EXE: &str = "DH.exe";
const LOADER: &str = "WebView2Loader.dll";

pub fn installed() -> bool {
    matches!(
        tauri::utils::platform::bundle_type(),
        Some(tauri::utils::config::BundleType::Nsis)
    )
}

pub fn configured() -> bool {
    cfg!(all(target_arch = "x86_64", feature = "custom-protocol"))
        && REPO.split('/').count() == 2
        && REPO.split('/').all(|s| {
            !s.is_empty()
                && s != "."
                && s != ".."
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
        && B64.decode(KEY).is_ok_and(|v| v.len() == 32)
}

#[derive(Deserialize)]
struct Manifest {
    repo: String,
    version: String,
    notes: String,
    setup: String,
    portable: String,
}

pub struct Pending {
    version: String,
    notes: String,
    asset: u64,
    size: u64,
    hash: Vec<u8>,
    ready: Option<TempDir>,
    rechecked: Option<Instant>,
}

impl Pending {
    fn view(&self) -> Value {
        json!({"version":self.version,"notes":self.notes,"size":self.size,"ready":self.ready.is_some()})
    }
    fn verify(&self, path: &Path) -> Result<()> {
        let mut file = File::open(path)?;
        ensure!(file.metadata()?.len() == self.size, "更新包长度不正确");
        let mut hash = digest::Context::new(&digest::SHA256);
        let mut buf = [0; 65536];
        loop {
            let n = file.read(&mut buf)?;
            if n == 0 {
                break;
            }
            hash.update(&buf[..n]);
        }
        ensure!(
            hash.finish().as_ref() == self.hash,
            "更新包校验失败，未执行更新"
        );
        Ok(())
    }
}

fn release(
    info: &Value,
    repo: &str,
    key: &[u8],
    current: &str,
    installed: bool,
) -> Result<Option<Pending>> {
    ensure!(
        info["draft"] == false && info["prerelease"] == false && info["published_at"].is_string(),
        "不是已发布的稳定版本"
    );
    let tag = info["tag_name"]
        .as_str()
        .and_then(|s| s.strip_prefix('v'))
        .context("版本标签无效")?;
    let version = Version::parse(tag)?;
    ensure!(
        version.build.is_empty() && version.pre.is_empty(),
        "仅支持稳定版本"
    );
    if version <= Version::parse(current)? {
        return Ok(None);
    }
    let signed = info["body"]
        .as_str()
        .and_then(|s| s.lines().last())
        .and_then(|s| s.strip_prefix("<!-- dh-update-v1:"))
        .and_then(|s| s.strip_suffix(" -->"))
        .and_then(|s| s.split_once(':'))
        .context("发布包缺少签名")?;
    let payload = B64.decode(signed.0)?;
    signature::UnparsedPublicKey::new(&signature::ED25519, key)
        .verify(&payload, &B64.decode(signed.1)?)
        .map_err(|_| anyhow::anyhow!("更新签名无效"))?;
    let m: Manifest = serde_json::from_slice(&payload)?;
    ensure!(m.repo == repo && m.version == tag, "发布来源或版本不匹配");
    let assets = info["assets"].as_array().context("缺少发布文件")?;
    let asset = |suffix: &str, hash: &str| -> Result<_> {
        let name = format!("DH-{tag}-windows-x64-{suffix}");
        let mut matches = assets.iter().filter(|x| x["name"] == name);
        let item = matches.next().context("发布文件尚未齐全")?;
        ensure!(
            matches.next().is_none() && item["state"] == "uploaded",
            "发布文件重复或尚未就绪"
        );
        let size = item["size"].as_u64().context("缺少文件大小")?;
        let digest = B64.decode(hash)?;
        ensure!(
            (1..=MAX_PACKAGE).contains(&size) && digest.len() == 32,
            "发布文件信息无效"
        );
        Ok((
            item["id"].as_u64().context("发布文件 ID 无效")?,
            size,
            digest,
        ))
    };
    let setup = asset("setup.exe", &m.setup)?;
    let zip = asset("portable.zip", &m.portable)?;
    ensure!(
        setup.0 != zip.0 && setup.0 != 0 && zip.0 != 0,
        "发布文件 ID 无效"
    );
    let (asset, size, hash) = if installed { setup } else { zip };
    Ok(Some(Pending {
        version: m.version,
        notes: m.notes,
        asset,
        size,
        hash,
        ready: None,
        rechecked: None,
    }))
}

// A separate client never inherits a model endpoint or its authentication headers.
async fn github(route: &str, binary: bool) -> Result<reqwest::Response> {
    let client = reqwest::Client::builder()
        .user_agent(concat!("DH/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(if binary { 300 } else { 20 }))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let url = attempt.url();
            if attempt.previous().len() < 4
                && url.scheme() == "https"
                && url.host_str().is_some_and(|s| {
                    s == "api.github.com"
                        || s == "github.com"
                        || s.ends_with(".githubusercontent.com")
                })
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()?;
    let res = client
        .get(format!(
            "https://api.github.com/repos/{REPO}/releases/{route}"
        ))
        .header(reqwest::header::CACHE_CONTROL, "no-cache")
        .header(
            "Accept",
            if binary {
                "application/octet-stream"
            } else {
                "application/vnd.github+json"
            },
        )
        .send()
        .await
        .map_err(|_| anyhow::anyhow!("无法连接 GitHub，请稍后重试"))?;
    ensure!(
        res.status() == reqwest::StatusCode::OK,
        "GitHub 未返回可用发布内容（{}）",
        res.status()
    );
    Ok(res)
}

pub fn status(state: &Option<Pending>) -> Value {
    state.as_ref().map_or(Value::Null, Pending::view)
}

fn reconcile(state: &mut Option<Pending>, mut next: Option<Pending>, confirming: bool) -> Value {
    // A cached package is not permission to install a withdrawn or replaced release.
    if let (Some(old), Some(new)) = (state.as_mut(), next.as_mut()) {
        if old.version == new.version
            && old.asset == new.asset
            && old.size == new.size
            && old.hash == new.hash
            && old.notes == new.notes
            && old.ready.is_some()
        {
            new.ready = old.ready.take();
            new.rechecked = confirming.then(Instant::now);
        }
    }
    *state = next;
    status(state)
}

pub async fn check(state: &mut Option<Pending>, confirming: bool) -> Result<Value> {
    ensure!(configured(), "此版本未配置更新源");
    if let Some(old) = state.as_mut() {
        old.rechecked = None;
    }
    let mut response = github("latest", false).await?.bytes_stream();
    let mut raw = Vec::new();
    while let Some(chunk) = response.next().await {
        let chunk = chunk?;
        ensure!(raw.len() + chunk.len() <= 512 * 1024, "版本信息过大");
        raw.extend_from_slice(&chunk);
    }
    let next = release(
        &serde_json::from_slice(&raw)?,
        REPO,
        &B64.decode(KEY)?,
        CURRENT,
        installed(),
    )?;
    Ok(reconcile(state, next, confirming))
}

pub async fn download(
    update: &mut Pending,
    app: &tauri::AppHandle,
    data: &Path,
    version: &str,
) -> Result<Value> {
    ensure!(update.version == version, "版本已变化，请重新检查");
    update.rechecked = None;
    let dir = tempfile::Builder::new()
        .prefix("dh-update-")
        .tempdir_in(data)?;
    let path = dir.path().join("package");
    let mut file = tokio::fs::File::create_new(&path).await?;
    let mut stream = github(&format!("assets/{}", update.asset), true)
        .await?
        .bytes_stream();
    let (mut total, mut last) = (0, 0);
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| anyhow::anyhow!("下载中断，请重试"))?;
        total += chunk.len() as u64;
        ensure!(total <= update.size, "更新包超过声明大小");
        file.write_all(&chunk).await?;
        let percent = (100 * total / update.size).min(99);
        if percent > last {
            last = percent;
            let _ = app.emit("update-progress", percent);
        }
    }
    file.sync_all().await?;
    drop(file);
    update.verify(&path)?;
    update.ready = Some(dir);
    let _ = app.emit("update-progress", 100);
    Ok(update.view())
}

// Only the two program files may be replaced. Unknown entries, duplicate names and
// nested paths are refused; session data and unrelated portable files are untouched.
fn unpack(package: &Path, dest: &Path) -> Result<Vec<&'static str>> {
    let mut zip = zip::ZipArchive::new(File::open(package)?)?;
    let mut files = Vec::new();
    ensure!(zip.len() == 1 || zip.len() == 2, "便携包文件数量无效");
    for i in 0..zip.len() {
        let entry = zip.by_index(i)?;
        let name = match entry.name() {
            EXE => EXE,
            LOADER => LOADER,
            _ => bail!("便携包包含未知文件"),
        };
        let size = entry.size();
        ensure!(
            entry.is_file() && !entry.is_symlink() && (1..=MAX_PACKAGE).contains(&size),
            "无效的程序文件"
        );
        let mut out = File::create_new(dest.join(name))?;
        ensure!(
            std::io::copy(&mut entry.take(size + 1), &mut out)? == size,
            "便携包文件不完整"
        );
        out.flush()?;
        out.sync_all()?;
        files.push(name);
    }
    ensure!(files.contains(&EXE), "便携包缺少 DH.exe");
    Ok(files)
}

fn replace_portable(
    package: &Path,
    folder: &Path,
    launch: impl FnOnce(&Path) -> Result<()>,
) -> Result<()> {
    let stage = tempfile::Builder::new()
        .prefix(".dh-update-")
        .tempdir_in(folder)?;
    let files = unpack(package, stage.path())?;
    let mut replaced = Vec::new();
    let result = (|| {
        for name in files {
            let target = folder.join(name);
            let backup = stage.path().join(format!("{name}.old"));
            let exists = target.try_exists()?;
            if exists {
                ensure!(target.symlink_metadata()?.is_file(), "更新目标不是常规文件");
                fs::rename(&target, &backup)?;
            }
            replaced.push((target.clone(), backup, exists));
            fs::rename(stage.path().join(name), target)?;
        }
        launch(stage.path())
    })();
    if let Err(error) = result {
        for (target, backup, exists) in replaced.into_iter().rev() {
            let restored = if exists {
                fs::rename(&backup, &target)
            } else if target.exists() {
                fs::remove_file(&target)
            } else {
                Ok(())
            };
            if restored.is_err() {
                bail!("还原失败，旧文件保留在 {}", stage.keep().display());
            }
        }
        return Err(error);
    }
    // Windows can keep the old image mapped until this process exits.
    let _ = stage.keep();
    Ok(())
}

fn verified_stage(update: &mut Pending, version: &str) -> Result<TempDir> {
    ensure!(update.version == version, "版本已变化，请重新检查");
    ensure!(
        update
            .rechecked
            .take()
            .is_some_and(|checked| checked.elapsed() < Duration::from_secs(30)),
        "发布确认已过期，请重新确认更新"
    );
    let stage = update.ready.take().context("请先下载更新")?;
    update.verify(&stage.path().join("package"))?;
    Ok(stage)
}

pub fn install(update: &mut Pending, version: &str) -> Result<()> {
    let stage = verified_stage(update, version)?;
    let package = stage.path().join("package");
    let exe = std::env::current_exe()?;
    let folder = exe.parent().context("无法定位 DH")?;
    if installed() {
        let setup = stage.path().join("setup.exe");
        fs::rename(package, &setup)?;
        // NSIS requires the unquoted /D= directory to be the last argument.
        let mut dest = std::ffi::OsString::from("/D=");
        dest.push(folder);
        Command::new(setup)
            .args(["/P", "/UPDATE", "/R"])
            .raw_arg(dest)
            .current_dir(stage.path())
            .spawn()?;
        let _ = stage.keep();
    } else {
        ensure!(
            exe.file_name().is_some_and(|v| v.eq_ignore_ascii_case(EXE)),
            "请先将便携版程序恢复为 DH.exe"
        );
        replace_portable(&package, folder, |stage| {
            Command::new(folder.join(EXE))
                .current_dir(folder)
                .env("DH_PREVIOUS_BUILD", stage.file_name().unwrap())
                .spawn()?;
            Ok(())
        })
        .context("原位更新失败，请检查便携目录是否可写")?;
    }
    Ok(())
}

pub fn previous_build() -> Option<PathBuf> {
    let name = std::env::var("DH_PREVIOUS_BUILD").ok()?;
    let suffix = name.strip_prefix(".dh-update-")?;
    if suffix.is_empty() || !suffix.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return None;
    }
    Some(std::env::current_exe().ok()?.parent()?.join(name))
}

pub fn cleanup(data: &Path, previous: Option<PathBuf>) {
    if let Some(dir) = previous.filter(|d| d.symlink_metadata().is_ok_and(|m| m.is_dir())) {
        for name in ["DH.exe.old", "WebView2Loader.dll.old"] {
            let _ = fs::remove_file(dir.join(name));
        }
        let _ = fs::remove_dir(dir);
    }
    if let Ok(entries) = fs::read_dir(data) {
        for e in entries.flatten().filter(|e| {
            e.file_name().to_string_lossy().starts_with("dh-update-")
                && e.file_type().is_ok_and(|t| t.is_dir())
        }) {
            for name in ["setup.exe", "package"] {
                let _ = fs::remove_file(e.path().join(name));
            }
            let _ = fs::remove_dir(e.path());
        }
    }
}
