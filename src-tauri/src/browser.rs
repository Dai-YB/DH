//! Unprivileged Windows web content. No Tauri, file, download or messaging bridge.
use crate::{runtime::Core, store::field, web};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{cell::Cell, rc::Rc};
use std::{cell::RefCell, collections::HashMap, time::Duration};
use tauri::{Emitter, Manager};
use wry::{WebContext, WebView, WebViewBuilder, WebViewExtWindows};
struct Tab {
    view: WebView,
    owner: String,
    shown: bool,
    page: Rc<Cell<u64>>,
}
impl Tab {
    fn hide(&mut self) -> Result<()> {
        if self.shown {
            self.view.set_visible(false)?;
            self.shown = false;
            // A pending approval must not survive a tab or session switch.
            self.page.set(self.page.get().wrapping_add(1));
        }
        Ok(())
    }
}
thread_local! {static TABS:RefCell<HashMap<String,Tab>>=RefCell::new(HashMap::new());}

fn bounds(p: &Value) -> Result<wry::Rect> {
    let dim = |key: &str, min: i64| -> Result<i32> {
        let x = p[key].as_i64().context("浏览区尺寸无效")?;
        ensure!((min..=32768).contains(&x), "浏览区超出范围");
        Ok(x as i32)
    };
    Ok(wry::Rect {
        position: wry::dpi::PhysicalPosition::new(dim("x", 0)?, dim("y", 0)?).into(),
        size: wry::dpi::PhysicalSize::new(dim("width", 1)? as u32, dim("height", 1)? as u32).into(),
    })
}
fn view_info(tab: &Tab) -> Result<Value> {
    let u = tab.view.url()?;
    Ok(json!({"url":u,"shown":tab.shown}))
}
fn dispatch(
    app: &tauri::AppHandle,
    profile: std::path::PathBuf,
    p: &Value,
    agent: bool,
    send: &mut Option<tokio::sync::oneshot::Sender<Result<Value>>>,
) -> Result<Value> {
    if agent && p["op"] == "active" {
        return TABS.with(|tabs| {
            let tabs = tabs.borrow();
            let owner = field(p, "sid")?;
            let (id, tab) = tabs
                .iter()
                .find(|(_, t)| t.shown && t.owner == owner && !owner.is_empty())
                .context("请在当前会话的浏览器面板中打开目标页")?;
            let url = tab.view.url()?;
            web::url(&url)?;
            Ok(json!({"id":id,"url":url,"page":tab.page.get()}))
        });
    }
    if !agent {
        ensure!(
            matches!(
                p["op"].as_str(),
                Some(
                    "create"
                        | "attach"
                        | "go"
                        | "status"
                        | "show"
                        | "hide"
                        | "close"
                        | "back"
                        | "forward"
                        | "reload"
                        | "stop"
                        | "screenshot"
                )
            ),
            "不支持的手动操作"
        );
    }
    let id = field(p, "id")?;
    ensure!(uuid::Uuid::parse_str(id).is_ok(), "无效标签");
    let op = field(p, "op")?;
    let owner = field(p, "sid")?;
    if op == "create" && !agent {
        let url = web::url(field(p, "url")?)?;
        TABS.with(|tabs| {
            let t = tabs.borrow();
            ensure!(
                !t.contains_key(id) && t.len() < 10,
                "请先关闭不用的网页（最多 10 个）"
            );
            Ok::<_, anyhow::Error>(())
        })?;
        let win = app.get_webview_window("main").context("窗口已关闭")?;
        let mut ctx = WebContext::new(Some(profile));
        let page = Rc::new(Cell::new(0u64));
        let sequence = page.clone();
        let (load_app, title_app) = (app.clone(), app.clone());
        let (load_id, title_id) = (id.to_owned(), id.to_owned());
        let view = WebViewBuilder::new_with_web_context(&mut ctx)
            .with_url(url.as_str())
            .with_focused(false)
            .with_visible(false)
            .with_bounds(bounds(p)?)
            .with_autoplay(false)
            .with_devtools(false)
            .with_navigation_handler(move |raw| {
                if web::url(&raw).is_err(){return false;}
                sequence.set(sequence.get().wrapping_add(1));
                true
            })
            .with_on_page_load_handler(move |state,url|{
                if web::url(&url).is_ok(){
                    let _=load_app.emit_to("main","browser-page",json!({"id":load_id,"url":url,"loading":matches!(state,wry::PageLoadEvent::Started)}));
                }
            })
            .with_document_title_changed_handler(move |title|{
                let _=title_app.emit_to("main","browser-page",json!({"id":title_id,"title":crate::store::short(&title,100)}));
            })
            .with_download_started_handler(|_, _| false)
            .with_permission_handler(|_| wry::PermissionResponse::Deny)
            .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
            .build_as_child(&win)?;
        TABS.with(|tabs| {
            tabs.borrow_mut().insert(
                id.to_owned(),
                Tab {
                    view,
                    owner: owner.into(),
                    shown: false,
                    page,
                },
            )
        });
        return Ok(Value::Null);
    }
    TABS.with(|tabs| {
        let mut tabs = tabs
            .try_borrow_mut()
            .map_err(|_| anyhow::anyhow!("浏览器正在加载"))?;
        let tab = tabs.get_mut(id).context("标签已关闭")?;
        ensure!(tab.owner == owner, "标签不属于本会话");
        if agent {
            ensure!(
                tab.shown
                    && !owner.is_empty()
                    && matches!(op, "inspect" | "click" | "fill" | "scroll"),
                "只能操作本会话正在显示的网页"
            );
            ensure!(
                tab.view.url()? == field(p, "url")? && p["page"].as_u64() == Some(tab.page.get()),
                "页面已变化，请重新确认"
            );
        }
        match op {
            "attach" => {
                let next = field(p, "owner")?;
                ensure!(
                    owner.is_empty() && uuid::Uuid::parse_str(next).is_ok(),
                    "不能更改已有网页归属"
                );
                tab.owner = next.to_owned();
            }
            "close" => {
                tabs.remove(id);
            }
            "hide" => tab.hide()?,
            "show" => {
                let rect = bounds(p)?;
                for (key, other) in tabs.iter_mut() {
                    if key != id {
                        other.hide()?;
                    }
                }
                let tab = tabs.get_mut(id).context("标签已关闭")?;
                tab.view.set_bounds(rect)?;
                if !tab.shown {
                    tab.view.set_visible(true)?;
                    tab.shown = true;
                }
            }
            "status" => return view_info(tab),
            "back" => tab.view.go_back()?,
            "forward" => tab.view.go_forward()?,
            "reload" => tab.view.reload()?,
            "stop" => unsafe { tab.view.webview().Stop()? },
            "go" => tab.view.load_url(web::url(field(p, "url")?)?.as_str())?,
            "screenshot" => {
                let tx = send.take().context("回调已取消")?;
                let cb = webview2_com::CallDevToolsProtocolMethodCompletedHandler::create(
                    Box::new(move |hr, s| {
                        let _ = tx.send((|| {
                            hr?;
                            let data: Value = serde_json::from_str(&s)?;
                            let jpeg = field(&data, "data")?;
                            ensure!(jpeg.len() < 2_000_000, "截图过大");
                            Ok(json!({"jpeg":jpeg}))
                        })());
                        Ok(())
                    }),
                );
                unsafe {
                    tab.view.webview().CallDevToolsProtocolMethod(
                        &windows_core::HSTRING::from("Page.captureScreenshot"),
                        &windows_core::HSTRING::from(
                            r#"{"format":"jpeg","quality":70,"captureBeyondViewport":false}"#,
                        ),
                        &cb,
                    )?;
                }
            }
            "inspect" | "click" | "fill" | "scroll" => {
                let args =
                    json!({"op":op,"selector":p["selector"],"text":p["text"],"url":p["url"]});
                let code = format!("({})({args})", include_str!("browser.js"));
                let tx = std::sync::Mutex::new(send.take());
                tab.view.evaluate_script_with_callback(&code, move |s| {
                    if let Some(tx) = tx.lock().unwrap().take() {
                        let _ = tx.send((|| {
                            ensure!(s.len() < 150000, "页面数据过大");
                            let v: Value = serde_json::from_str(&s)?;
                            ensure!(v.is_object(), "未取得网页响应");
                            if let Some(msg) = v["error"].as_str() {
                                bail!("{}", crate::store::short(msg, 160))
                            }
                            Ok(v)
                        })());
                    }
                })?;
            }
            _ => bail!("未知浏览器操作"),
        }
        Ok(Value::Null)
    })
}
pub async fn run(core: &Core, p: Value, agent: bool) -> Result<Value> {
    let app = core.app.as_ref().context("需要 Windows 桌面端")?.clone();
    let host = app.clone();
    let profile = core.data.join("isolated-browser");
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        if tx.is_closed() {
            return;
        }
        let mut send = Some(tx);
        let result = dispatch(&host, profile, &p, agent, &mut send);
        if let Some(tx) = send {
            let _ = tx.send(result);
        }
    })?;
    tokio::time::timeout(Duration::from_secs(20), rx)
        .await
        .context("浏览器超时，请检查页面，勿重复操作")?
        .context("浏览器操作中断")?
}

pub fn describe(args: &Value) -> Result<String> {
    let op = field(args, "action")?;
    let label = field(args, "label")?;
    let text = field(args, "text")?;
    ensure!(
        label.chars().count() <= 100
            && !label.contains(char::is_control)
            && text.len() <= 2048
            && !text.contains(char::is_control),
        "控件名称或内容过长，或含有控制字符"
    );
    Ok(match op {
        "inspect" if label.is_empty() && text.is_empty()=>"将本页正文和可见控件名称发送给当前模型，并保存至本轮工具记录。请先检查是否包含隐私信息。".into(),
        "click" if !label.trim().is_empty() && text.is_empty()=>format!("单击唯一可见控件 {label:?}，可能立即提交数据。"),
        "fill" if !label.trim().is_empty() && !text.is_empty() && crate::history_export::redact(text)==text=>format!("替换普通输入框 {label:?} 的内容为 {text:?}。网页可能立即接收这些内容。"),
        "scroll" if label.is_empty() && matches!(text,"up"|"down")=>format!("向{}滚动当前网页",if text=="up"{"上"}else{"下"}),
        _=>bail!("无效的网页操作，禁止填写凭据或敏感信息"),
    })
}

#[cfg(test)]
mod tests;
