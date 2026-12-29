//! Read only the documented port, public identity and client catalog. No account access.
use crate::{store::Model, templates::Transport};
use anyhow::{ensure, Context, Result};
use reqwest::{header::HeaderMap, Client, Url};
use serde_json::{json, Value};
use std::{sync::OnceLock, time::Duration};

const DEFAULT_PORT: u16 = 3425;
const DETECT_LIMIT: usize = 256 * 1024;

fn local_client() -> Result<&'static Client> {
    static LOCAL: OnceLock<Client> = OnceLock::new();
    if LOCAL.get().is_none() {
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .pool_idle_timeout(Duration::from_secs(45))
            .pool_max_idle_per_host(4)
            .build()?;
        let _ = LOCAL.set(client);
    }
    LOCAL.get().context("无法初始化本机 Magpie 连接")
}

#[cfg(desktop)]
async fn configured_port() -> Option<u16> {
    use tokio::io::AsyncReadExt;
    #[derive(serde::Deserialize)]
    struct Endpoint {
        port: u16,
    }
    let root = std::env::var_os("XDG_CONFIG_HOME")
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::home_dir().map(|p| p.join(".config")))?;
    let file = tokio::fs::File::open(root.join("magpie/settings.json"))
        .await
        .ok()?;
    if !file.metadata().await.ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(DETECT_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .await
        .ok()?;
    if bytes.len() > DETECT_LIMIT {
        return None;
    }
    let endpoint: Endpoint = serde_json::from_slice(&bytes).ok()?;
    (endpoint.port != 0).then_some(endpoint.port)
}

async fn bounded(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(bytes.len() + chunk.len() <= limit, "本机服务响应过大");
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub(crate) async fn detect_at(port: u16) -> Result<Value> {
    let http = local_client()?;
    let base = format!("http://127.0.0.1:{port}");
    let get = |path: &str| {
        http.get(format!("{base}{path}"))
            .header(reqwest::header::ACCEPT, "application/json")
            .header(
                reqwest::header::USER_AGENT,
                concat!("DH/", env!("CARGO_PKG_VERSION")),
            )
    };
    // An OpenAI-compatible server, or a 401 alone, is not evidence of Magpie.
    let hello = get("/api/hello")
        .timeout(Duration::from_millis(1200))
        .send()
        .await;
    let Ok(response) = hello else {
        return Ok(json!({"found":false}));
    };
    if !response.status().is_success()
        || super::wire::parse(&bounded(response, 4096).await?)
            .ok()
            .is_none_or(|v| v["name"] != "magpie")
    {
        return Ok(json!({"found":false}));
    }
    let url = format!("{base}/v1");
    let response = get("/v1/models?kind=chat")
        .timeout(Duration::from_secs(4))
        .send()
        .await;
    let Ok(response) = response else {
        return Ok(json!({"found":true,"url":url,"requires_key":false}));
    };
    let requires_key = matches!(response.status().as_u16(), 401 | 403);
    let mut result = if response.status().is_success() {
        bounded(response, DETECT_LIMIT)
            .await
            .ok()
            .and_then(|bytes| super::connection::parse_models(&bytes, true).ok())
            .unwrap_or_else(|| json!({}))
    } else {
        json!({})
    };
    result["found"] = json!(true);
    result["url"] = json!(url);
    result["requires_key"] = json!(requires_key);
    Ok(result)
}

pub async fn detect() -> Result<Value> {
    #[cfg(desktop)]
    if let Some(port) = configured_port().await.filter(|p| *p != DEFAULT_PORT) {
        if let Ok(result) = detect_at(port).await {
            if result["found"] == true {
                return Ok(result);
            }
        }
    }
    detect_at(DEFAULT_PORT).await
}

impl Model {
    pub fn magpie(&self) -> bool {
        self.connector == "magpie"
    }
}

pub fn check(m: &Model, has_key: bool) -> Result<bool> {
    ensure!(
        matches!(m.protocol.as_str(), "chat" | "responses"),
        "Magpie 连接仅支持 Chat Completions 或 Responses"
    );
    let url = Url::parse(&super::base(m)?)?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    ensure!(
        local || has_key,
        "远程 Magpie 需要 HTTPS 地址和专用网关密钥"
    );
    Ok(local)
}

// Loopback prompts and gateway keys must not travel via the OS proxy.
pub fn client<'a>(default: &'a Client, m: &Model, has_key: bool) -> Result<&'a Client> {
    if !check(m, has_key)? {
        return Ok(default);
    }
    local_client()
}

// Reuse a random affinity ID across the tool loop, not the DH session or job ID.
pub fn transport(list: bool) -> Transport {
    let mut t = Transport::default();
    t.headers.insert(
        "user-agent",
        concat!("DH/", env!("CARGO_PKG_VERSION")).parse().unwrap(),
    );
    if !list {
        t.headers.insert(
            "x-magpie-session",
            uuid::Uuid::new_v4().to_string().parse().unwrap(),
        );
    }
    t
}

pub fn member(headers: &HeaderMap, secret: &str) -> Option<String> {
    // Shared gateways deliberately omit this. Do not infer the member from a group ID.
    let name = headers.get("x-magpie-model")?.to_str().ok()?;
    let (provider, model) = name.split_once('/')?;
    if provider.is_empty()
        || model.is_empty()
        || name.len() > 256
        || (!secret.is_empty() && name.contains(secret))
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_./:+-".contains(&c))
    {
        return None;
    }
    Some(crate::history_export::redact(name))
}
