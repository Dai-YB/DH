//! Bounded, display-only sampling of the flat file-writing schemas.
//! No speculative execution. The actual tool still requires complete, valid arguments.
use super::Call;
use serde_json::{json, Value};

impl Call {
    pub(crate) fn file_preview(&self) -> Value {
        let edit = self.name == "edit_file";
        let name_key = if self.name == "save_artifact" {
            "filename"
        } else {
            "path"
        };
        let content_key = if edit { "new_text" } else { "text" };
        let mut path = String::new();
        let mut excerpt = String::new();
        // Never parse an unbounded tool call on the streaming thread. Large writes
        // continue to report bytes even if the first fields exceed this budget.
        let head = &self.args[..self.args.floor_char_boundary(64 * 1024)];
        let mut rest = head.trim_start().strip_prefix('{').unwrap_or("");
        for _ in 0..4 {
            let Some((key, after)) = string_field(rest.trim_start()) else {
                break;
            };
            let Some(value) = after.trim_start().strip_prefix(':').map(str::trim_start) else {
                break;
            };
            if key == content_key {
                // Project edits can contain sensitive material. Only a standalone
                // deliverable has a visible draft, never a project patch.
                if self.name != "save_artifact" {
                    break;
                }
                let text = string_field(value)
                    .map(|(s, _)| s)
                    .or_else(|| partial(value));
                if let Some(text) = text {
                    let from = text.ceil_char_boundary(text.len().saturating_sub(720));
                    excerpt = crate::history_export::redact(&text[from..]);
                }
                break;
            }
            if key != name_key && !(edit && key == "old_text") {
                break;
            }
            let Some((text, next)) = string_field(value) else {
                break;
            };
            if key == name_key {
                path = crate::history_export::redact(
                    &text
                        .chars()
                        .filter(|c| !c.is_control())
                        .take(240)
                        .collect::<String>(),
                );
            }
            let Some(next) = next.trim_start().strip_prefix(',') else {
                break;
            };
            rest = next;
        }
        json!({"path":path,"excerpt":excerpt,"bytes":self.args.len(),"edit":edit})
    }
}
fn string_field(input: &str) -> Option<(String, &str)> {
    if !input.starts_with('"') {
        return None;
    }
    let mut iter = serde_json::Deserializer::from_str(input).into_iter::<String>();
    let text = iter.next()?.ok()?;
    Some((text, &input[iter.byte_offset()..]))
}
fn partial(s: &str) -> Option<String> {
    if !s.starts_with('"') {
        return None;
    }
    let mut text = s.to_owned();
    // Skip the last unfinished JSON escape, including split surrogate pairs.
    if let Some(i) = text.rfind('\\') {
        let escape = &text[i..];
        if escape.len() == 1 || (escape.starts_with("\\u") && escape.len() < 6) {
            text.truncate(i);
        }
    }
    text.push('"');
    serde_json::from_str(&text).ok()
}
#[test]
fn sample_is_limited_to_new_contents_and_does_not_parse_nested_lookalikes() {
    let sample = |name: &str, args: &str| {
        Call {
            name: name.into(),
            args: args.into(),
            ..Default::default()
        }
        .file_preview()
    };
    let v = sample(
        "save_artifact",
        r#"{"filename":"动画.html","text":"第一行\n<svg>\u0"#,
    );
    assert_eq!(v["path"], "动画.html");
    assert_eq!(v["excerpt"], "第一行\n<svg>");
    let v = sample(
        "edit_file",
        r#"{"path":"lib.rs","old_text":"hidden\n","new_text":"new\" line"#,
    );
    assert_eq!(v["path"], "lib.rs");
    assert_eq!(v["excerpt"], "");
    assert_eq!(sample("edit_file", r#"{"old_text":"old"#)["excerpt"], "");
    assert_eq!(
        sample("write_file", r#"{"ignored":{"text":"hidden"}}"#)["excerpt"],
        ""
    );
    assert_eq!(
        sample("save_artifact", r#"{"text":"token=secret"}"#)["excerpt"],
        "[敏感字段已隐藏]"
    );
    assert!(
        sample(
            "save_artifact",
            &format!("{{\"text\":\"{}", "花".repeat(90000))
        )["excerpt"]
            .as_str()
            .unwrap()
            .len()
            <= 720
    );
}
