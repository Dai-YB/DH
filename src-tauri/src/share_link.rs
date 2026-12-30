use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::time::Duration;

fn envelope(p: &Value) -> Result<Value> {
    let field = |key: &str, min: usize, max: usize| -> Result<&str> {
        let data = p[key].as_str().context("缺少分享数据")?;
        ensure!(data.len() <= max.div_ceil(3) * 4, "分享内容过大");
        let bytes = STANDARD.decode(data).context("分享格式不正确")?;
        ensure!((min..=max).contains(&bytes.len()), "分享数据长度异常");
        Ok(data)
    };
    let iv = field("iv", 16, 16)?;
    let salt = field("salt", 8, 8)?;
    let ct = field("ct", 17, 750_000)?;
    Ok(json!({
        "v": 2,
        "adata": [[iv, salt, 100000, 256, 128, "aes", "gcm", "zlib"], "markdown", 0, 0],
        "ct": ct, "meta": {"expire": "1day"}
    }))
}

pub async fn publish(p: &Value) -> Result<Value> {
    let payload = envelope(p)?;
    let mut response = reqwest::Client::builder()
        .timeout(Duration::from_secs(25))
        .redirect(reqwest::redirect::Policy::none())
        .build()?
        .post("https://privatebin.net/")
        .header("X-Requested-With", "JSONHttpRequest")
        .header("Accept", "application/json")
        .json(&payload)
        .send()
        .await
        .context("无法连接 PrivateBin.net，请检查网络或保存本地副本")?;
    ensure!(
        response.status().is_success(),
        "分享服务暂不可用（HTTP {}）",
        response.status().as_u16()
    );
    let mut buf = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(buf.len() + chunk.len() <= 16384, "分享服务响应过大");
        buf.extend_from_slice(&chunk);
    }
    let result: Value = serde_json::from_slice(&buf).context("分享服务返回格式异常")?;
    ensure!(
        result["status"] == 0,
        "分享服务未接受快照，请稍后再试或保存 Markdown"
    );
    let id = result["id"].as_str().context("分享服务缺少快照编号")?;
    ensure!(
        id.len() == 16 && id.bytes().all(|b| b.is_ascii_hexdigit()),
        "无效的快照编号"
    );
    Ok(json!(id))
}

#[test]
fn share_only_forwards_encrypted_fields() {
    let mut p = json!({"iv":STANDARD.encode([0;16]),"salt":STANDARD.encode([1;8]),
        "ct":STANDARD.encode([2;23]),"text":"private","key":"private","meta":{"expire":"never"}});
    let data = envelope(&p).unwrap();
    assert!(!data.to_string().contains("private"));
    assert_eq!(data["meta"]["expire"], "1day");
    assert_eq!(data["adata"][1], "markdown");
    p["iv"] = json!("bad");
    assert!(envelope(&p).is_err());
}
