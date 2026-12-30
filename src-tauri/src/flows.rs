//! Resolve user-selected workflows once, before queue admission. The queue stores
//! validated steps, never a pathname which could change before execution.
use crate::{
    runtime::Core,
    store::{self, field, Project},
    tasks::{self, Step},
    workspace,
};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};

mod document;
pub(crate) use document::Document;

// A byte ceiling for one admission, including escaped JSON. No per-step text limit.
pub const MAX_SOURCE: usize = 16 * 1024 * 1024;
pub const MAX_MESSAGE: usize = MAX_SOURCE + "/workflow ".len();

pub fn check_message(body: &str) -> Result<()> {
    ensure!(!body.trim().is_empty(), "消息为空");
    if let Some(raw) = body.strip_prefix("/workflow ") {
        ensure!(
            raw.len() <= MAX_SOURCE,
            "单次工作流超过 16 MiB，请拆分为多次执行"
        );
    } else {
        ensure!(body.len() <= 1024 * 1024, "消息超过 1 MiB");
    }
    Ok(())
}

// Keep exact source in messages.body for copy, edit, forks and recovery. The history
// projection contains only the beginning of long assignments and the original DAG.
pub fn preview_activity(body: &str) -> Option<Value> {
    let raw = body.strip_prefix("/workflow ")?;
    if raw.len() <= 600 {
        return None;
    }
    let mut steps: Vec<Step> = serde_json::from_str(raw).ok()?;
    let mut shortened = false;
    for step in &mut steps {
        if step.prompt.chars().nth(600).is_some() {
            step.prompt = store::short(&step.prompt, 180) + "（长文本，复制或编辑可查看全文）";
            shortened = true;
        }
    }
    if !shortened {
        return None;
    }
    Some(json!({"workflow_preview": format!("/workflow {}", serde_json::to_string(&steps).ok()?)}))
}

pub fn role(text: &str) -> Option<&'static str> {
    Some(match text.trim() {
        "research" | "研究" | "调研" | "资料调研" => "research",
        "analyst" | "分析" | "数据分析" => "analyst",
        "planner" | "统筹" | "策划" | "方案策划" => "planner",
        "writer" | "写作" | "创作" | "撰稿" | "内容创作" => "writer",
        "specialist" | "专家" | "领域专家" => "specialist",
        "coder" | "编程" | "开发" | "代码编写" => "coder",
        "explore" | "探索" | "项目探索" => "explore",
        "reviewer" | "独立复核" | "审查" | "复核" | "代码审查" => "reviewer",
        "summary" | "汇总" | "总结" | "结果汇总" => "summary",
        "general" | "通用" | "通用助手" => "general",
        _ => return None,
    })
}

pub fn line(text: &str) -> Result<Step> {
    let text = text.trim();
    let (kind, prompt) = text
        .split_once([':', '：'])
        .context("步骤格式应为 角色: 任务，例如 reviewer: 检查修改")?;
    let (kind, scope) = if let Some((kind, scope)) = kind.split_once('[') {
        let path = scope.strip_suffix(']').context("目录范围缺少 ]")?.trim();
        ensure!(!path.is_empty(), "负责的模块不能为空");
        (kind, path.replace('\\', "/"))
    } else {
        (kind, String::new())
    };
    let role = role(kind).context("未知角色；自定义职责请用 specialist: 职责名称及交付物")?;
    Ok(Step {
        role: role.into(),
        prompt: prompt.trim().into(),
        scope,
        after: Vec::new(),
    })
}

fn decode(raw: &str) -> Result<Vec<Step>> {
    let raw = raw.trim().trim_start_matches('\u{feff}').trim();
    ensure!(
        !raw.is_empty() && raw.len() <= MAX_SOURCE,
        "工作流为空或超过 16 MiB"
    );
    let raw = if let Some(fence) = raw.strip_prefix("```") {
        let (_, body) = fence.split_once('\n').context("工作流代码块不完整")?;
        body.strip_suffix("```")
            .context("请闭合工作流代码块")?
            .trim()
    } else {
        raw
    };
    let steps = if raw.starts_with(['[', '{']) {
        let mut doc: Value = serde_json::from_str(raw).context("工作流 JSON 格式错误")?;
        if doc.is_object() {
            ensure!(
                doc.as_object()
                    .unwrap()
                    .keys()
                    .all(|k| matches!(k.as_str(), "name" | "steps" | "version")),
                "仅支持 name、version 和 steps，未执行未知配置"
            );
            doc = doc["steps"].take();
        }
        let rows = doc
            .as_array_mut()
            .context("需要 JSON 数组或含 steps 的对象")?;
        ensure!(rows.len() <= 12, "工作流最多 12 步");
        for (i, row) in rows.iter_mut().enumerate() {
            if i > 0 && row.is_object() && row.get("after").is_none() {
                row["after"] = json!([i - 1]);
            }
        }
        serde_json::from_value::<Vec<Step>>(doc).context("请检查 role、prompt、scope 和 after")?
    } else {
        let mut steps = Vec::new();
        for (i, s) in raw.lines().enumerate() {
            let s = s.trim();
            if s.is_empty() || s.starts_with('#') {
                continue;
            }
            ensure!(steps.len() < 12, "工作流最多 12 步");
            let s = s.strip_prefix("- ").unwrap_or(s);
            let mut step = line(s).with_context(|| format!("第 {} 行格式不正确", i + 1))?;
            if !steps.is_empty() {
                step.after.push(steps.len() - 1);
            }
            steps.push(step);
        }
        steps
    };
    ensure!((1..=12).contains(&steps.len()), "工作流需要 1 至 12 步");
    Ok(steps)
}

const INPUT: &str = "{{input}}";

// Parse before substitution. Arguments are plain text, never JSON, paths or roles.
pub fn template(source: &str) -> Result<Vec<Step>> {
    let steps = decode(source)?;
    tasks::validate_structure(&steps)?;
    ensure!(
        steps
            .iter()
            .all(|s| !s.scope.contains(INPUT) && !s.prompt.contains('\0')),
        "参数仅可用于任务正文，不能改变模块范围"
    );
    Ok(steps)
}

fn expand(cfg: &store::Settings, pid: &str, command: &str) -> Result<Vec<Step>> {
    let (name, arg) = command
        .split_once(char::is_whitespace)
        .unwrap_or((command, ""));
    let arg = arg.trim();
    let mut candidates = cfg.extensions.iter().filter(|e| {
        e.kind == "flow"
            && e.enabled
            && e.name == name
            && (e.project.is_empty() || e.project == pid)
    });
    let flow = candidates
        .next()
        .context("找不到已启用的工作流模板，请检查名称和项目范围")?;
    ensure!(candidates.next().is_none(), "当前范围有重名工作流模板");
    let mut steps = template(&flow.body)?;
    let needs_input = steps.iter().any(|s| s.prompt.contains(INPUT));
    ensure!(
        !needs_input || !arg.is_empty(),
        "模板需要任务参数，请在名称后输入任务内容"
    );
    ensure!(
        needs_input || arg.is_empty(),
        "模板没有参数占位符，不会忽略你输入的内容"
    );
    ensure!(!arg.contains('\0'), "任务参数含无效字符");
    let mut remaining = MAX_SOURCE;
    for step in &mut steps {
        let count = step.prompt.matches(INPUT).count();
        let size = (step.prompt.len() - count * INPUT.len())
            .saturating_add(count.saturating_mul(arg.len()));
        remaining = remaining
            .checked_sub(size)
            .context("替换参数后工作流超过 16 MiB")?;
        if count > 0 {
            step.prompt = step.prompt.replace(INPUT, arg);
        }
    }
    crate::context::check_size(&steps, MAX_SOURCE)?;
    Ok(steps)
}

async fn from_project(project: &Project, raw: &str) -> Result<Vec<Step>> {
    ensure!(!project.id.is_empty(), "请先选择工作流所属项目");
    let path = raw
        .trim()
        .trim_matches('"')
        .trim_start_matches('@')
        .replace('\\', "/");
    let path = path.trim_end_matches('/');
    ensure!(!path.is_empty(), "请输入项目内工作流的相对路径");
    workspace::valid_relative(path)?;
    let single = path.ends_with(".json") || path.ends_with(".md");
    let files = if single {
        vec![path.to_owned()]
    } else {
        let listing = workspace::list(project, path)
            .await
            .context("无法打开项目工作流目录")?;
        let entries = listing.as_array().context("无法读取目录")?;
        ensure!(entries.len() < 1000, "目录过大，请指定更小的工作流目录");
        let mut files = entries
            .iter()
            .filter(|e| e["dir"] == false)
            .filter_map(|e| e["name"].as_str())
            .filter(|name| name.ends_with(".flow.json") || name.ends_with(".flow.md"))
            .map(|name| format!("{path}/{name}"))
            .collect::<Vec<_>>();
        files.sort();
        ensure!(
            !files.is_empty(),
            "目录中没有 *.flow.json 或 *.flow.md 文件"
        );
        ensure!(files.len() <= 12, "一个目录最多运行 12 个工作流文件");
        files
    };
    let mut all = Vec::new();
    let mut bytes = 0;
    for file in files {
        let raw = workspace::read_workflow(project, &file)
            .await?
            .with_context(|| format!("工作流文件不存在：{file}"))?;
        bytes += raw.len();
        ensure!(bytes <= MAX_SOURCE, "工作流文件合计超过 16 MiB");
        let mut steps = decode(&raw).with_context(|| format!("请检查 {file}"))?;
        let base = all.len();
        ensure!(base + steps.len() <= 12, "工作流合计超过 12 步");
        for (i, step) in steps.iter_mut().enumerate() {
            for dep in &mut step.after {
                ensure!(*dep < i, "{file} 第 {} 步依赖无效", i + 1);
                *dep += base;
            }
            // The next file starts only when every branch of its predecessor is done.
            if step.after.is_empty() {
                step.after.extend(0..base);
            }
        }
        all.extend(steps);
    }
    Ok(all)
}

pub async fn preview(core: &Core, p: &Value, raw: &str) -> Result<Vec<Step>> {
    // Accept the editor's complete copied command in the preview form too.
    let raw = raw.trim().trim_start_matches('\u{feff}').trim();
    let input = match raw.split_once(char::is_whitespace) {
        Some(("/run", source)) => source.trim(),
        _ => raw,
    };
    let pid = field(p, "project")?;
    ensure!(input.len() <= MAX_SOURCE, "工作流超过 16 MiB");
    let steps = if let Some(name) = input.strip_prefix(':') {
        expand(&store::settings(&core.conn())?, pid, name)?
    } else if input.starts_with(['[', '{', '#'])
        || input.starts_with("```")
        || input.contains('\n')
        || input.contains([':', '：'])
    {
        decode(input)?
    } else {
        let project = store::project(&core.conn(), pid)?;
        from_project(&project, input).await?
    };
    ensure!(
        !pid.is_empty() || steps.iter().all(|s| s.scope.is_empty()),
        "限定模块时请先选择项目"
    );
    tasks::validate(&steps, &store::settings(&core.conn())?, field(p, "model")?)?;
    Ok(steps)
}

pub async fn prepare(core: &Core, p: &mut Value) -> Result<()> {
    let body = field(p, "body")?.trim();
    let (command, arg) = body.split_once(char::is_whitespace).unwrap_or((body, ""));
    let arg = arg.trim();
    match command {
        "/run" | "/run-workflow" | "/workflow"
            if command != "/workflow" || arg.starts_with('@') =>
        {
            let steps = preview(core, p, arg).await?;
            p["body"] = json!(format!("/workflow {}", serde_json::to_string(&steps)?));
        }
        "/workflow" => p["body"] = json!(format!("/workflow {arg}")),
        "/team" => p["body"] = json!(format!("/team {arg}")),
        "/swarm" => {
            ensure!(
                !matches!(
                    arg.split_whitespace().next(),
                    Some("board" | "status" | "tell" | "cancel")
                ),
                "请在输入栏单独使用蜂群管理命令"
            );
            p["body"] = json!(format!("/swarm {arg}"));
        }
        "/grill" | "/grill-me" | "/plan" => {
            let arg = if command == "/grill" {
                match arg.split_once(char::is_whitespace) {
                    Some(("me", goal)) => goal.trim(),
                    _ if arg == "me" => "",
                    _ => arg,
                }
            } else {
                arg
            };
            ensure!(!arg.is_empty(), "请填写目标");
            let mode = if command == "/plan" {
                "/plan"
            } else {
                "/grill-me"
            };
            p["body"] = json!(format!("{mode} {arg}"));
        }
        "/check" | "/crew" | "/board" | "/cancel" | "/tell" | "/commands" | "/stats"
        | "/compress" | "/models" | "/sessions" => {
            anyhow::bail!("本地命令不能作为模型任务保存，请在输入栏单独使用")
        }
        _ => return Ok(()),
    }
    p["role"] = json!("");
    p["delivery"] = json!("queue");
    Ok(())
}

// A held message belongs to its original session/model, not to the project
// currently selected in a second view. Never resolve /run from client metadata.
pub async fn prepare_edit(core: &Core, p: &mut Value) -> Result<()> {
    if !field(p, "body")?.trim_start().starts_with('/') {
        return Ok(());
    }
    let (project, model): (String, String) = core
        .conn()
        .query_row(
            "SELECT coalesce(s.project,''),q.model FROM queue q JOIN sessions s ON s.id=q.sid
         WHERE q.sid=? AND q.id=? AND q.status='held'",
            [field(p, "sid")?, field(p, "id")?],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .context("消息已发送或编辑状态已变化")?;
    p["project"] = json!(project);
    p["model"] = json!(model);
    prepare(core, p).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sequential_unless_explicit() {
        let rows=decode("```json\n[{\"role\":\"explore\",\"prompt\":\"a\"},{\"role\":\"coder\",\"prompt\":\"b\"},{\"role\":\"reviewer\",\"prompt\":\"c\",\"after\":[]}]\n```").unwrap();
        assert_eq!(rows[1].after, [0]);
        assert!(rows[2].after.is_empty());
        let rows = decode("# 回归\n探索：核对契约\ncoder[src]: 实现\n- 审查: 验收").unwrap();
        assert_eq!(rows[1].scope, "src");
        assert_eq!(rows[2].after, [1]);
        assert!(decode("shell: whoami").is_err());
        assert!(decode(r#"[{"role":"coder","prompt":"a","affter":[0]}]"#).is_err());
    }
}
