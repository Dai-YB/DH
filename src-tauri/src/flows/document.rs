//! A private Markdown working copy for a single active assignment. No model or
//! imported workflow supplies its path. The durable source stays in SQLite.
use crate::store;
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    fs::OpenOptions,
    io::{Read, Seek, Write},
    path::Path,
};

pub(crate) struct Document {
    _file: std::fs::File,
    text: String,
    starts: Vec<usize>,
}

impl Document {
    pub async fn stage(data: &Path, text: String, capacity: usize) -> Result<Self> {
        let path = data.join(format!("workflow-{}.md", store::id()));
        tokio::task::spawn_blocking(move || {
            let mut options = OpenOptions::new();
            options.read(true).write(true).create_new(true);
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                // FILE_FLAG_DELETE_ON_CLOSE, with exclusive sharing.
                options.custom_flags(0x0400_0000).share_mode(0);
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = options.open(&path)?;
            #[cfg(unix)]
            std::fs::remove_file(path)?;
            file.write_all(text.as_bytes())?;
            file.rewind()?;
            let mut verified = String::with_capacity(text.len());
            (&mut file)
                .take(text.len() as u64 + 1)
                .read_to_string(&mut verified)?;
            ensure!(text == verified, "工作流 Markdown 写入校验失败");
            let page_size = (capacity / 4).clamp(128, 5000);
            let starts = verified
                .char_indices()
                .step_by(page_size)
                .map(|(i, _)| i)
                .collect();
            Ok(Self {
                _file: file,
                text: verified,
                starts,
            })
        })
        .await?
    }

    pub fn into_text(self) -> String {
        self.text
    }

    pub fn schema() -> Value {
        json!({"name":"read_workflow","description":"Read this assignment's private Markdown, one page at a time. page starts at 1. Empty query reads that page; otherwise find exact text from page onward.","parameters":{"type":"object","properties":{"page":{"type":"integer","minimum":1},"query":{"type":"string"}},"required":["page","query"]}})
    }

    pub fn intro(&self) -> String {
        format!("本步骤全文在私有 Markdown，共 {} 页。以下仅为开头。先用 read_workflow(page=1, query=\"\") 查阅，按页码继续或用关键词检索。未读完时说明范围，不能声称已经完整核验。\n\n{}",
            self.starts.len(), store::short(&self.text, 280))
    }

    pub fn read(&self, args: &Value) -> Result<String> {
        let page = args["page"]
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .context("请提供从 1 开始的页码")?;
        ensure!(
            page > 0 && page <= self.starts.len(),
            "页码应在 1 至 {} 之间",
            self.starts.len()
        );
        let query = args["query"].as_str().unwrap_or("");
        ensure!(query.len() <= 1024, "请缩短检索词");
        let mut i = page - 1;
        if !query.is_empty() {
            let at = self.starts[i];
            let Some(hit) = self.text[at..].find(query) else {
                return Ok(format!("从第 {page} 页起未匹配到该文字"));
            };
            i = self.starts.partition_point(|&pos| pos <= at + hit) - 1;
            // A hit may straddle two pages. Center a bounded UTF-8 excerpt on
            // the match instead of returning a page that cuts off the answer.
            let start = at + hit;
            let end = start + query.len();
            let before = self.text[..start]
                .char_indices()
                .rev()
                .nth(95)
                .map_or(0, |(pos, _)| pos);
            let after = self.text[end..]
                .char_indices()
                .nth(160)
                .map_or(self.text.len(), |(pos, _)| end + pos);
            return Ok(format!(
                "Markdown · 第 {} / {} 页匹配片段\n{}",
                i + 1,
                self.starts.len(),
                &self.text[before..after]
            ));
        }
        let end = self.starts.get(i + 1).copied().unwrap_or(self.text.len());
        Ok(format!(
            "Markdown · 第 {} / {} 页\n{}",
            i + 1,
            self.starts.len(),
            &self.text[self.starts[i]..end]
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn multibyte_pages_are_exact_and_do_not_accept_paths() {
        let temp = tempfile::tempdir().unwrap();
        let source = "中文🧩a".repeat(1200) + "终点";
        let doc = Document::stage(temp.path(), source.clone(), 2048)
            .await
            .unwrap();
        let mut joint = String::new();
        for p in 1..=doc.starts.len() {
            let output = doc.read(&json!({"page":p,"path":"../other.md"})).unwrap();
            joint.push_str(output.split_once('\n').unwrap().1);
        }
        assert_eq!(source, joint);
        assert!(doc
            .read(&json!({"page":1,"query":"终点"}))
            .unwrap()
            .ends_with("终点"));
        assert!(doc.read(&json!({"page":0})).is_err());
        assert!(doc.read(&json!({"page":u64::MAX})).is_err());
        drop(doc);
        assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 0);
    }
}
