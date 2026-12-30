use super::{is_overflow, ContextOverflow, MAX_RESPONSE};
use crate::store::Model;
use anyhow::{bail, ensure, Context, Result};
use reqwest::{Client, RequestBuilder, Response, Url};
use serde_json::Value;
use std::{collections::HashSet, time::Duration};

// The list, connection probe and runtime must resolve the same root, including old profiles.
pub(crate) fn base(m: &Model) -> Result<String> {
    ensure!(m.connector.is_empty() || m.magpie(), "不支持的连接插件");
    let u =
        Url::parse(m.url.trim()).context("请填写完整的 API 地址，例如 https://example.com/v1")?;
    ensure!(
        u.scheme() == "https"
            || (u.scheme() == "http"
                && matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))),
        "仅允许 HTTPS 或本机 HTTP 地址"
    );
    ensure!(
        u.username().is_empty()
            && u.password().is_none()
            && u.query().is_none()
            && u.fragment().is_none(),
        "请使用不含凭据或查询参数的 API 根地址"
    );
    ensure!(
        matches!(
            m.protocol.as_str(),
            "chat" | "responses" | "anthropic" | "gemini"
        ),
        "不支持的协议"
    );
    let mut root = u.as_str().trim_end_matches('/');
    // Legacy exact-root profiles should not send bare-host requests to /models.
    if !m.exact_url || root == u.origin().ascii_serialization() {
        for suffix in ["/chat/completions", "/responses", "/messages", "/models"] {
            if let Some(prefix) = root.strip_suffix(suffix) {
                root = prefix.trim_end_matches('/');
                break;
            }
        }
        if root == u.origin().ascii_serialization() {
            let version = if m.protocol == "gemini" {
                "v1beta"
            } else {
                "v1"
            };
            return Ok(format!("{root}/{version}"));
        }
    }
    Ok(root.to_owned())
}

pub(crate) fn validate(m: &Model) -> Result<()> {
    base(m)?;
    ensure!(
        !m.model.trim().is_empty()
            && !m.name.trim().is_empty()
            && !m.model.contains(char::is_control),
        "请填写模型 ID 和供应商名称"
    );
    ensure!(
        (1..=8).contains(&m.parallel)
            && (4096..=4_000_000).contains(&m.limit)
            && m.output > 0
            && m.output < m.limit,
        "模型并发或上下文预算不正确"
    );
    m.validate_effort(&m.effort)
}

pub(crate) fn entry(m: &Model) -> Result<keyring::Entry> {
    uuid::Uuid::parse_str(m.provider_id())?;
    Ok(keyring::Entry::new("DH.Workbench", m.provider_id())?)
}

pub(crate) fn clean_key(raw: &str) -> Result<&str> {
    let raw = raw.trim();
    let key = if raw
        .get(..7)
        .is_some_and(|p| p.eq_ignore_ascii_case("bearer "))
    {
        raw[7..].trim()
    } else {
        raw
    };
    ensure!(
        (raw.is_empty() || !key.is_empty())
            && !key.eq_ignore_ascii_case("bearer")
            && key.bytes().all(|b| b.is_ascii_graphic()),
        "API Key 格式不正确，请只粘贴密钥，不要包含空格或换行"
    );
    Ok(key)
}

pub(crate) fn key(m: &Model) -> Result<String> {
    if !m.has_key {
        return Ok(String::new());
    }
    let raw = entry(m)?
        .get_password()
        .context("无法读取系统凭据，请重新填写 API Key")?;
    let key = clean_key(&raw)?;
    ensure!(!key.is_empty(), "已保存的 API Key 为空，请重新填写");
    Ok(key.to_owned())
}

pub(super) fn endpoint(m: &Model, list: bool) -> Result<String> {
    let base = base(m)?;
    let path = if list {
        "models"
    } else {
        match m.protocol.as_str() {
            "chat" => "chat/completions",
            "responses" => "responses",
            "anthropic" => "messages",
            "gemini" => {
                ensure!(
                    m.model
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || ".-_".contains(c)),
                    "Gemini 模型 ID 格式不正确"
                );
                let method = if m.stream {
                    "streamGenerateContent?alt=sse"
                } else {
                    "generateContent"
                };
                return Ok(format!("{base}/models/{}:{method}", m.model));
            }
            _ => bail!("未知协议"),
        }
    };
    Ok(format!("{base}/{path}"))
}

// One public API transport for discovery, probes, summaries and agent turns.
pub(super) fn api_request(
    http: &Client,
    m: &Model,
    secret: &str,
    list: bool,
) -> Result<RequestBuilder> {
    let url = endpoint(m, list)?;
    let stream = m.stream && !list;
    let http = if m.magpie() {
        super::magpie::client(http, m, !secret.is_empty())?
    } else {
        http
    };
    let mut r = if list { http.get(url) } else { http.post(url) };
    if list && m.magpie() {
        r = r.query(&[("kind", "chat")]);
    }
    if let Some(t) = &m.transport {
        r = r.headers(t.headers.clone());
    }
    r = r.header(
        reqwest::header::ACCEPT,
        if stream {
            "text/event-stream, application/json"
        } else {
            "application/json"
        },
    );
    if stream {
        r = r.header(reqwest::header::CACHE_CONTROL, "no-cache");
    }
    if matches!(m.protocol.as_str(), "responses" | "chat") {
        // Correlate one HTTP attempt without disclosing a local session or task ID.
        r = r.header("X-Client-Request-Id", uuid::Uuid::new_v4().to_string());
    }
    let key = clean_key(secret)?;
    ensure!(
        m.protocol != "gemini" || !key.is_empty(),
        "Gemini 需要 API Key"
    );
    let r = match m.protocol.as_str() {
        "anthropic" => r
            .header("anthropic-version", "2023-06-01")
            .header("x-api-key", key),
        "gemini" => r.header("x-goog-api-key", key),
        _ if !key.is_empty() => r.bearer_auth(key),
        _ => r,
    };
    Ok(r)
}

#[derive(Debug)]
pub(super) struct UnsupportedUsage;
impl std::fmt::Display for UnsupportedUsage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("服务商不支持流式用量参数")
    }
}
impl std::error::Error for UnsupportedUsage {}

#[derive(Debug)]
pub(super) struct UnsupportedSummary;
impl std::fmt::Display for UnsupportedSummary {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("服务商不支持思考摘要参数")
    }
}
impl std::error::Error for UnsupportedSummary {}

#[derive(Debug)]
pub(super) struct UnsupportedEffort;
impl std::fmt::Display for UnsupportedEffort {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("供应商不支持思考强度参数")
    }
}
impl std::error::Error for UnsupportedEffort {}

// Use bounded error data for classification only; some gateways echo the Authorization header.
pub(super) async fn checked(
    mut res: Response,
    list: bool,
    authenticated: bool,
    magpie: bool,
) -> Result<Response> {
    let code = res.status().as_u16();
    let retry_after = res
        .headers()
        .get("retry-after")
        .and_then(|v| v.to_str().ok()?.trim().parse::<u64>().ok());
    let path = res.url().path().to_owned();
    let method = if list { "GET" } else { "POST" };
    let html = res
        .headers()
        .get("content-type")
        .and_then(|s| s.to_str().ok())
        .is_some_and(|s| s.contains("text/html"));
    if res.status().is_success() {
        ensure!(
            !html,
            "{method} {path} 返回网页而非 API 数据，请核对 API 根地址"
        );
        return Ok(res);
    }
    let mut data = Vec::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    while let Ok(Ok(Some(chunk))) = tokio::time::timeout_at(deadline, res.chunk()).await {
        if data.len() + chunk.len() > 32768 {
            break;
        }
        data.extend_from_slice(&chunk);
    }
    let v = serde_json::from_slice::<Value>(&data).unwrap_or_default();
    if matches!(code, 400 | 413 | 422) && (is_overflow(&v["error"]) || is_overflow(&v)) {
        return Err(ContextOverflow.into());
    }
    if code == 400
        && (super::is_encrypted_reasoning_rejection(&v["error"])
            || super::is_encrypted_reasoning_rejection(&v))
    {
        return Err(super::EncryptedReasoningRejected.into());
    }
    if !list
        && matches!(code, 400 | 422)
        && (v["error"]["param"] == "reasoning.summary"
            || v["error"]["message"]
                .as_str()
                .is_some_and(|msg| msg.contains("reasoning.summary")))
    {
        return Err(UnsupportedSummary.into());
    }
    if !list
        && matches!(code, 400 | 422)
        && ["stream_options", "include_usage"].iter().any(|k| {
            v["error"]["param"]
                .as_str()
                .is_some_and(|p| p.starts_with(k))
                || v["error"]["message"]
                    .as_str()
                    .is_some_and(|p| p.contains(k))
        })
    {
        return Err(UnsupportedUsage.into());
    }
    if !list
        && matches!(code, 400 | 422)
        && v["error"]["param"] == "reasoning_effort"
        && matches!(
            v["error"]["code"].as_str(),
            Some("unsupported_parameter" | "unknown_parameter" | "unsupported_value")
        )
    {
        return Err(UnsupportedEffort.into());
    }
    // Classify known access failures without displaying arbitrary upstream strings.
    let denial = v["error"]["code"]
        .as_str()
        .or_else(|| v["error"]["type"].as_str())
        .or_else(|| v["code"].as_str());
    let quota_exhausted = [&v["error"]["code"], &v["error"]["type"]].iter().any(|x| {
        matches!(
            x.as_str(),
            Some("insufficient_quota" | "billing_hard_limit_reached" | "insufficient_balance")
        )
    });
    let reason = match code {
        _ if quota_exhausted => "服务商报告额度不足，请检查账户余额和用量上限",
        402 => "请检查服务商账户的计费状态",
        408 | 504 => "模型请求超时，请稍后重试",
        300..=399 => "服务商要求重定向，请直接填写最终 API 根地址。为保护密钥，未跟随跳转",
        401 if magpie => "Magpie 认证失败，请核对网关密钥，不要填写上游供应商密钥",
        403 if magpie => "Magpie 或上游拒绝了请求，请检查网关访问范围、模型或路由组授权以及 Magpie 请求记录",
        401 | 403 if !authenticated => "未携带 API Key，请填写或重新保存密钥",
        401 => "认证未通过，请核对 API Key 和协议",
        403 if html => "网关拒绝访问并返回网页，请核对 API 域名、路径及访问策略",
        403 if list => "服务商拒绝列出模型，可手动添加模型 ID 后单独测试对话权限",
        403 if matches!(denial,Some("model_not_allowed"|"model_access_denied"|"model_permission_denied")) => "当前凭据未获此模型授权，请向服务商核对模型权限",
        403 if matches!(denial,Some("invalid_api_key"|"key_expired")) => "服务商报告密钥无效或过期，请核对该连接的 API Key",
        403 if matches!(denial,Some("insufficient_permissions"|"insufficient_scope")) => "当前凭据没有此接口的调用权限，请核对授权范围",
        403 if matches!(denial,Some("unsupported_country_region_territory"|"region_not_supported")) => "服务商未在当前地区开放此服务",
        403 if path.ends_with("/responses") => "已携带密钥，但此 Responses 请求被拒绝。请核对模型授权和接口；若服务商仅支持 Chat Completions，请在模型设置中切换协议后测试。请求模板不授予访问权限",
        403 => "已携带密钥，请求仍被拒绝。请核对模型授权、协议、API 路径及网关访问策略",
        404 | 405 if list => "未找到模型列表接口，可手动添加模型 ID",
        404 | 405 => "请核对 API 根地址、请求协议及模型 ID",
        413 => "请求过大，请缩短消息或减少附件",
        400 | 422 => "请检查协议、工具、思考强度和输出 Token 设置",
        429 => "服务商限流或额度不足，请稍后重试",
        _ => "模型服务请求失败，请检查服务状态",
    };
    let msg = format!("HTTP {code} · {method} {path}：{reason}");
    if matches!(code, 408 | 429 | 500 | 502 | 503 | 504 | 529) && !quota_exhausted {
        return Err(super::Transient(msg, retry_after).into());
    }
    bail!(msg)
}

pub(crate) async fn models(http: &Client, m: &Model, secret: &str) -> Result<Value> {
    let res = api_request(http, m, secret, true)?
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .context(if m.magpie() {
            "无法连接 Magpie，请确认网关已启动，地址和端口正确"
        } else {
            "无法获取模型列表，请检查 API 地址和网络"
        })?;
    let mut res = checked(res, true, !secret.is_empty(), m.magpie()).await?;
    let mut data = vec![];
    while let Some(chunk) = res.chunk().await? {
        ensure!(data.len() + chunk.len() <= MAX_RESPONSE, "模型列表过大");
        data.extend_from_slice(&chunk)
    }
    parse_models(&data, m.magpie())
}

pub(super) fn parse_models(data: &[u8], magpie: bool) -> Result<Value> {
    let v = super::wire::parse(data)
        .context("列表接口未返回有效 JSON，请核对 API 根地址或手动添加模型")?;
    let rows = v["data"]
        .as_array()
        .or_else(|| v["models"].as_array())
        .or_else(|| v.as_array())
        .context("没有可用列表，请手动输入模型 ID")?;
    let mut seen = HashSet::new();
    let mut rows_out = Vec::new();
    let mut metadata = serde_json::Map::new();
    for row in rows {
        let Some(name) = row
            .as_str()
            .or_else(|| row["id"].as_str())
            .or_else(|| row["name"].as_str())
        else {
            continue;
        };
        let name = name.trim();
        let name = if magpie {
            name
        } else {
            name.trim_start_matches("models/")
        };
        if name.is_empty()
            || name.len() > 512
            || name.contains(char::is_control)
            || !seen.insert(name)
        {
            continue;
        }
        rows_out.push(name);
        let limit = [
            "/context_length",
            "/context_window",
            "/max_context_length",
            "/max_model_len",
            "/inputTokenLimit",
            "/limit/context",
            "/top_provider/context_length",
        ]
        .iter()
        .filter_map(|k| row.pointer(k))
        .find_map(|v| {
            v.as_u64()
                .or_else(|| v.as_str()?.parse().ok())
                .filter(|x| (4096..=4_000_000).contains(x))
        });
        let date = row["release_date"]
            .as_str()
            .or_else(|| row["created_at"].as_str())
            .and_then(|s| s.get(..10))
            .filter(|s| s.as_bytes()[4] == b'-' && s.as_bytes()[7] == b'-');
        let created = row["created"]
            .as_u64()
            .filter(|n| *n > 946684800 && *n < 4102444800);
        let output = row["max_output_tokens"]
            .as_u64()
            .filter(|n| *n > 0 && *n <= 4_000_000);
        if limit.is_some() || date.is_some() || created.is_some() || output.is_some() {
            metadata.insert(
                name.to_string(),
                serde_json::json!({"limit":limit,"output":output,"date":date,"created":created}),
            );
        }
    }
    ensure!(!rows_out.is_empty(), "模型列表为空，请手动输入");
    Ok(serde_json::json!({"models":rows_out,"metadata":metadata}))
}
