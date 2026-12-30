//! Commands on an existing file, resolved by the caller against an authorized
//! project or a saved receipt. Never take an application or shell command from the UI.
use crate::runtime::Core;
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::path::Path;

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

async fn copy_new(mut input: tokio::fs::File, source: &Path, destination: &Path) -> Result<()> {
    ensure!(
        extension(source) == extension(destination),
        "请保持原文件扩展名"
    );
    ensure!(input.metadata().await?.is_file(), "文件已移除");
    let mut output = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
        .await
        .context("请使用新文件名，已有文件不会被覆盖")?;
    tokio::io::copy(&mut input, &mut output).await?;
    output.sync_all().await?;
    Ok(())
}

#[cfg(windows)]
fn choose_app(core: &Core, path: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use tauri::Manager;
    use windows_sys::Win32::UI::Shell::{
        SHOpenWithDialog, OAIF_EXEC, OAIF_HIDE_REGISTRATION, OPENASINFO,
    };
    ensure!(
        matches!(
            extension(path).as_str(),
            "txt"
                | "md"
                | "csv"
                | "tsv"
                | "json"
                | "xml"
                | "yaml"
                | "yml"
                | "html"
                | "htm"
                | "svg"
                | "css"
                | "pdf"
                | "png"
                | "jpg"
                | "jpeg"
                | "gif"
                | "webp"
                | "bmp"
                | "mp4"
                | "mp3"
                | "docx"
                | "xlsx"
                | "pptx"
                | "zip"
                | "log"
                | "rs"
                | "tsx"
                | "jsx"
                | "toml"
        ),
        "此文件类型请在资源管理器中选择打开方式"
    );
    let win = core
        .app
        .as_ref()
        .and_then(|a| a.get_webview_window("main"))
        .context("窗口已关闭")?;
    let filename: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    // WebView2's UI thread already owns an STA. Keep the UTF-16 buffer alive
    // through the system picker and do not change the user's file associations.
    win.clone().run_on_main_thread(move || {
        if let Ok(parent) = win.hwnd() {
            let info = OPENASINFO {
                pcszFile: filename.as_ptr(),
                pcszClass: std::ptr::null(),
                oaifInFlags: OAIF_EXEC | OAIF_HIDE_REGISTRATION,
            };
            unsafe {
                SHOpenWithDialog(parent.0, &info);
            }
        }
    })?;
    Ok(())
}

#[cfg(windows)]
async fn image_data(path: &Path) -> Result<Value> {
    use base64::Engine;
    use tokio::io::AsyncReadExt;
    let mime = match extension(path).as_str() {
        "png" => "png",
        "jpeg" | "jpg" => "jpeg",
        "gif" => "gif",
        "webp" => "webp",
        "bmp" => "bmp",
        _ => bail!("无法预览该图片格式"),
    };
    const LIMIT: u64 = 12 * 1024 * 1024;
    let mut bytes = Vec::new();
    tokio::fs::File::open(path)
        .await?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .await?;
    ensure!(
        bytes.len() as u64 <= LIMIT,
        "图片超过 12 MiB，请在文件夹中查看"
    );
    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(json!(format!("data:image/{mime};base64,{data}")))
}

pub(super) async fn perform(_core: &Core, file: &Path, args: &Value) -> Result<Value> {
    #[cfg(windows)]
    let file = dunce::simplified(file);
    let action = args["action"]
        .as_str()
        .unwrap_or(if args["reveal"] == true {
            "reveal"
        } else {
            "path"
        });
    match action {
        "path" => return Ok(json!(file)),
        "save_as" => {
            let name = file
                .file_name()
                .and_then(|s| s.to_str())
                .context("无效文件名")?;
            // Pin the source before waiting on the picker. A project path can change while it is open.
            let input = tokio::fs::File::open(file).await?;
            let Some(choice) = rfd::AsyncFileDialog::new()
                .set_title("另存为")
                .set_file_name(name)
                .save_file()
                .await
            else {
                return Ok(json!(false));
            };
            copy_new(input, file, choice.path()).await?;
            return Ok(json!(true));
        }
        #[cfg(windows)]
        "image" => return image_data(file).await,
        #[cfg(windows)]
        "choose" => choose_app(_core, file)?,
        #[cfg(windows)]
        "reveal" | "folder" | "notepad" => {
            let windows = std::path::PathBuf::from(
                std::env::var_os("SystemRoot").context("Windows directory unavailable")?,
            );
            let mut cmd = std::process::Command::new(windows.join(if action == "notepad" {
                "System32/notepad.exe"
            } else {
                "explorer.exe"
            }));
            if action == "reveal" {
                cmd.arg("/select,");
            }
            cmd.current_dir(windows)
                .arg(if action == "folder" {
                    file.parent().context("无效文件夹")?
                } else {
                    file
                })
                .spawn()?;
        }
        _ => bail!("不支持的文件操作"),
    }
    Ok(json!(file))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[tokio::test]
    async fn image_preview_is_bounded_and_does_not_serve_executable_formats() {
        let temp = tempfile::tempdir().unwrap();
        let image = temp.path().join("截图 1.PNG");
        std::fs::write(&image, [137, 80, 78, 71]).unwrap();
        assert_eq!(
            image_data(&image).await.unwrap(),
            "data:image/png;base64,iVBORw=="
        );
        assert!(image_data(&image.with_extension("html"))
            .await
            .unwrap_err()
            .to_string()
            .contains("格式"));
        std::fs::File::create(&image)
            .unwrap()
            .set_len(12 * 1024 * 1024 + 1)
            .unwrap();
        assert!(image_data(&image).await.is_err());
    }
    #[tokio::test]
    async fn copy_preserves_binary_bytes_and_rejects_overwrite_or_extension_change() {
        let temp = tempfile::tempdir().unwrap();
        let first = temp.path().join("中文 1.zip");
        let second = temp.path().join("另存.ZIP");
        std::fs::write(&first, [255, 0, 45, 5]).unwrap();
        copy_new(
            tokio::fs::File::open(&first).await.unwrap(),
            &first,
            &second,
        )
        .await
        .unwrap();
        assert_eq!(std::fs::read(&second).unwrap(), [255, 0, 45, 5]);
        assert!(copy_new(
            tokio::fs::File::open(&first).await.unwrap(),
            &first,
            &second
        )
        .await
        .is_err());
        assert!(copy_new(
            tokio::fs::File::open(&first).await.unwrap(),
            &first,
            &second.with_extension("exe")
        )
        .await
        .is_err());
    }
}
