//! Request formatting is independent of credentials, endpoint selection and tool permissions.
use crate::store::Model;
use anyhow::{ensure, Context, Result};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, USER_AGENT};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub ua: String,
    pub headers: BTreeMap<String, String>,
    pub parallel_tools: Option<bool>,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Templates {
    pub default: String,
    pub custom: Vec<Profile>,
}
#[derive(Clone, Debug, Default)]
pub struct Transport {
    pub headers: HeaderMap,
    pub parallel_tools: Option<bool>,
}
const BUILTINS: &[&str] = &[
    "dh",
    "codex",
    "claude",
    "claude-vscode",
    "gemini",
    "antigravity",
];

pub fn presets() -> Vec<Profile> {
    let dh = format!(
        "DH/{} ({}; {})",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH
    );
    // Public stable releases checked on 2026-12-25. One profile = one UA, no global prefix.
    [
        ("dh", "DH", dh.as_str()),
        ("codex", "Codex CLI", "Codex-CLI-compatible/0.180.0"),
        ("claude", "Claude Code", "Claude-Code-compatible/2.1.358"),
        (
            "claude-vscode",
            "Claude Code · VS Code",
            "Claude-Code-VSCode-compatible/2.1.358",
        ),
        ("gemini", "Gemini CLI", "Gemini-CLI-compatible/0.74.1"),
        (
            "antigravity",
            "Antigravity CLI",
            "Antigravity-CLI-compatible/1.6.4",
        ),
    ]
    .into_iter()
    .map(|(id, name, ua)| Profile {
        id: id.into(),
        name: name.into(),
        ua: ua.to_owned(),
        headers: BTreeMap::new(),
        parallel_tools: (id == "codex").then_some(true),
    })
    .collect()
}
impl Profile {
    fn transport(&self) -> Result<Transport> {
        let mut headers = HeaderMap::new();
        let check = |s: &str| {
            !s.trim().is_empty() && s.len() <= 512 && s.bytes().all(|b| (32..127).contains(&b))
        };
        ensure!(check(&self.ua), "User-Agent 应为 1–512 个可打印 ASCII 字符");
        headers.insert(USER_AGENT, HeaderValue::from_str(self.ua.trim())?);
        ensure!(self.headers.len() <= 16, "每个模板最多 16 个附加请求头");
        for (key, value) in &self.headers {
            let name = HeaderName::from_bytes(key.as_bytes()).context("请求头名称不合法")?;
            let k = name.as_str();
            let allowed = matches!(k, "accept-language" | "openai-beta" | "anthropic-beta")
                || (k.starts_with("x-")
                    && k.len() <= 64
                    && ![
                        "auth",
                        "api-key",
                        "apikey",
                        "api_key",
                        "token",
                        "cookie",
                        "secret",
                        "forward",
                        "proxy",
                        "real-ip",
                        "session",
                        "client-request-id",
                        "http-method",
                        "host",
                    ]
                    .iter()
                    .any(|part| k.contains(part)));
            ensure!(
                allowed && check(value) && !headers.contains_key(&name),
                "请求头不支持、值无效或重复；不能覆盖认证和传输字段"
            );
            headers.insert(name, HeaderValue::from_str(value.trim())?);
        }
        Ok(Transport {
            headers,
            parallel_tools: self.parallel_tools,
        })
    }
}
impl Templates {
    pub fn validate(&self) -> Result<()> {
        ensure!(self.custom.len() <= 32, "最多保留 32 个自定义模板版本");
        let mut seen = std::collections::HashSet::new();
        for t in &self.custom {
            ensure!(
                uuid::Uuid::parse_str(&t.id).is_ok()
                    && seen.insert(&t.id)
                    && !t.name.trim().is_empty()
                    && t.name.chars().count() <= 64,
                "模板标识重复或名称无效"
            );
            t.transport()?;
        }
        self.check(&self.default)
    }
    fn check(&self, key: &str) -> Result<()> {
        ensure!(
            key.is_empty()
                || key == "auto"
                || BUILTINS.contains(&key)
                || self.custom.iter().any(|p| p.id == key),
            "请求模板不存在，请先解除绑定"
        );
        Ok(())
    }
    pub fn resolve(&self, m: &Model, list: bool) -> Result<Transport> {
        if m.magpie() {
            return Ok(crate::provider::magpie::transport(list));
        }
        self.check(&m.template)?;
        if !list {
            self.check(&m.model_template)?;
        }
        let preferred = if !list && !m.model_template.is_empty() {
            &m.model_template
        } else if !m.template.is_empty() {
            &m.template
        } else {
            &self.default
        };
        let id = match preferred.as_str() {
            "" => "dh",
            "auto" => match m.protocol.as_str() {
                "responses" => "codex",
                "anthropic" => "claude",
                "gemini" => "antigravity",
                _ => "dh",
            },
            other => other,
        };
        if let Some(p) = self.custom.iter().find(|p| p.id == id) {
            return p.transport();
        }
        presets()
            .into_iter()
            .find(|p| p.id == id)
            .context("未知请求模板")?
            .transport()
    }
}
