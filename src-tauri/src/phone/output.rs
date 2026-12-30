//! Read only the file named by a validated, local save_artifact receipt.
use anyhow::{ensure, Context, Result};
use serde_json::Value;
use std::{
    fs::{self, OpenOptions},
    io::Read,
    os::windows::fs::{MetadataExt, OpenOptionsExt},
};

pub(super) fn read(home: &str, receipt: &Value) -> Result<String> {
    const FILE_SHARE_READ: u32 = 1;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;

    ensure!(receipt["storage"] == "workspace", "非共享目录");
    let key = crate::artifacts::receipt_path(receipt)?;
    let size = receipt["bytes"].as_u64().context("缺少文件大小")?;
    ensure!((1..=1024 * 1024).contains(&size), "文件大小无效");
    let mut path = fs::canonicalize(home)?;
    let mut parents = Vec::new();
    // Pin each parent against renames and writes until the read completes.
    // Never follow even an in-workspace junction or symbolic link.
    let mut parts = key.split('/').peekable();
    let file = loop {
        path.push(parts.next().context("文件记录无效")?);
        let handle = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
            .open(&path)?;
        let meta = handle.metadata()?;
        ensure!(
            meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
            "不能共享链接文件"
        );
        if parts.peek().is_none() {
            ensure!(meta.is_file() && meta.len() == size, "生成文件已更改");
            break handle;
        }
        ensure!(meta.is_dir(), "共享目录无效");
        parents.push(handle);
    };
    ensure!(
        winapi_util::file::information(&file)?.number_of_links() == 1,
        "不能共享硬链接文件"
    );
    let mut text = String::new();
    file.take(size + 1).read_to_string(&mut text)?;
    ensure!(
        text.len() as u64 == size && !text.contains('\0'),
        "生成文件已更改"
    );
    // Earlier receipts have no digest. Keep their original size and path
    // checks, but never downgrade a malformed or mismatching digest.
    if let Some(hash) = receipt.get("sha256") {
        ensure!(
            hash.as_str() == Some(crate::artifacts::document_digest(text.as_bytes()).as_str()),
            "生成文件已更改"
        );
    }
    Ok(text)
}
