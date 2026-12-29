//! Import prompt text only. A download is a draft, not an installation or a grant.
use crate::store::Extension;
use anyhow::{ensure, Context, Result};
use reqwest::{Client, Url};
use serde_json::{json, Value};
use std::time::Duration;

pub const MAX_BYTES: usize = 128 * 1024;

fn source(raw: &str) -> Result<Url> {
    let url = Url::parse(raw.trim()).context("技能地址不是有效 URL")?;
    ensure!(url.scheme() == "https", "技能下载仅允许 HTTPS 地址");
    ensure!(
        url.username().is_empty() && url.password().is_none(),
        "技能地址不能包含凭据"
    );
    ensure!(
        url.query().is_none() && url.fragment().is_none(),
        "技能地址不能包含查询参数或片段"
    );
    if url.host_str() == Some("github.com") && url.port().is_none() {
        let parts: Vec<_> = url.path_segments().context("技能地址缺少路径")?.collect();
        ensure!(
            parts.len() >= 5 && parts[2] == "blob",
            "请提供 GitHub 上具体的 Markdown 文件链接"
        );
        return Ok(Url::parse(&format!(
            "https://raw.githubusercontent.com/{}/{}/{}",
            parts[0],
            parts[1],
            parts[3..].join("/")
        ))?);
    }
    Ok(url)
}

pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.chars().count() <= 64
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || "-_.".contains(c))
}

// Only read a simple top-level name. No YAML tags, includes or executable metadata.
fn front_name(body: &str) -> Option<&str> {
    let mut lines = body.lines();
    if lines.next()?.trim() != "---" {
        return None;
    }
    let mut name = None;
    for line in lines.take(100) {
        if line.trim() == "---" {
            return name;
        }
        if let Some(value) = line.strip_prefix("name:") {
            name = Some(value.trim().trim_matches(['\'', '"']));
        }
    }
    None
}

pub fn draft(body: &str, filename: &str, parent: &str) -> Result<Value> {
    let body = body.trim_start_matches('\u{feff}');
    ensure!(body.len() <= MAX_BYTES, "技能文件过大，限制为 128 KiB");
    let text = body.trim_start();
    ensure!(
        !text.is_empty() && !body.contains('\0'),
        "技能须为非空 Markdown 文本"
    );
    let prefix = text
        .chars()
        .take(128)
        .collect::<String>()
        .to_ascii_lowercase();
    ensure!(
        !prefix.starts_with("<!doctype html") && !prefix.starts_with("<html"),
        "收到的是网页，请提供 Markdown 原文链接"
    );
    let stem = filename
        .rsplit_once('.')
        .filter(|(_, ext)| ext.eq_ignore_ascii_case("md"))
        .map_or(filename, |(stem, _)| stem);
    let name = [front_name(body).unwrap_or_default(), stem, parent]
        .into_iter()
        .find(|s| valid_name(s) && !s.eq_ignore_ascii_case("skill"))
        .unwrap_or("downloaded-skill");
    Ok(json!({"name":name,"body":body}))
}

pub async fn download(http: &Client, raw: &str) -> Result<Value> {
    let url = source(raw)?;
    let mut response = http
        .get(url.clone())
        .header(reqwest::header::ACCEPT, "text/markdown,text/plain;q=0.9")
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .context("无法下载技能")?;
    ensure!(
        response.status().is_success(),
        "技能下载失败：HTTP {}",
        response.status().as_u16()
    );
    let mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    ensure!(
        !mime.to_ascii_lowercase().starts_with("text/html"),
        "收到的是网页，请提供 Markdown 原文链接"
    );
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            bytes.len() + chunk.len() <= MAX_BYTES,
            "技能文件过大，限制为 128 KiB"
        );
        bytes.extend_from_slice(&chunk);
    }
    let mut parts = url.path_segments().context("无效的技能地址")?.rev();
    let mut result = draft(
        std::str::from_utf8(&bytes).context("技能必须是 UTF-8 Markdown 文本")?,
        parts.next().unwrap_or_default(),
        parts.next().unwrap_or_default(),
    )?;
    result["source"] = json!(url.as_str());
    Ok(result)
}

pub fn selected<'a>(extensions: &'a [Extension], project: &str, body: &str) -> Option<&'a str> {
    let name = body.split_whitespace().next()?.strip_prefix('/')?;
    let mut matches = extensions.iter().filter(|e| {
        e.enabled
            && e.kind == "skill"
            && e.name == name
            && (e.project.is_empty() || e.project == project)
    });
    let first = matches.next()?;
    matches.next().is_none().then_some(&first.body)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn skill_source_and_draft_are_bounded_and_do_not_import_web_pages() {
        assert_eq!(
            source("https://github.com/org/repo/blob/main/code-docs/SKILL.md")
                .unwrap()
                .as_str(),
            "https://raw.githubusercontent.com/org/repo/main/code-docs/SKILL.md"
        );
        for url in [
            "http://example.org/file",
            "https://u:p@example.org/a",
            "https://example.org/a?token=1",
            "https://github.com/org/repo/tree/main",
        ] {
            assert!(source(url).is_err());
        }
        for body in [
            " ",
            "\0binary",
            "\u{feff} <!DOCTYPE HTML>",
            &"x".repeat(MAX_BYTES + 1),
        ] {
            assert!(draft(body, "SKILL.md", "abc").is_err());
        }
        assert_eq!(
            draft("# task", "SKILL.md", "code-docs").unwrap()["name"],
            "code-docs"
        );
        assert_eq!(
            draft(
                "\u{feff}---\r\nname: 'my-docs'\r\n---\r\n# Task",
                "SKILL.md",
                "docs"
            )
            .unwrap()["name"],
            "my-docs"
        );
        assert_eq!(
            draft("# task", "SKILL.md", "").unwrap()["name"],
            "downloaded-skill"
        );
    }
}
