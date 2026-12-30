//! Conservative local routing for ordinary prompts. All generated plans have
//! explicit members, so they never need a model call to classify or plan.
use super::{brief, contains, ordered_duties, writing, Intent, Step};

fn step(role: &str, prompt: &str, after: &[usize]) -> Step {
    Step {
        role: role.into(),
        prompt: prompt.into(),
        scope: String::new(),
        after: after.to_vec(),
    }
}

fn reviewed(mut members: Vec<Step>) -> Vec<Step> {
    let deps = (0..members.len()).collect::<Vec<_>>();
    members.push(step(
        "reviewer",
        "只读复核上游成果、接口兼容性与验证证据，综合给出最终答复，说明未验证项。",
        &deps,
    ));
    members
}

// Return the first module to handle, and whether the second must wait.
// A leading overview such as "前后端联调" must not override an explicit order.
fn module_order(text: &str) -> Option<(bool, bool)> {
    const CLIENT: &[&str] = &["前端", "客户端", "frontend", "前后端"];
    const SERVER: &[&str] = &["后端", "服务端", "backend"];
    let first = |s: &str, words: &[&str]| words.iter().filter_map(|w| s.find(w)).min();
    let order = |s: &str| Some(first(s, SERVER)? < first(s, CLIENT)?);
    let fallback = order(text)?;
    for marker in ["先", "first "] {
        if let Some((_, stages)) = text.split_once(marker) {
            if contains(
                stages,
                &[
                    "再",
                    "接着",
                    "然后",
                    "最后",
                    "后续",
                    "完成后",
                    " then ",
                    " followed by ",
                ],
            ) {
                if let Some(server_first) = order(stages) {
                    return Some((server_first, true));
                }
            }
        }
    }
    if !contains(
        text,
        &["互不依赖", "没有依赖", "无依赖", "不依赖", "independent"],
    ) {
        for relation in [
            "依赖",
            "基于",
            "等待",
            "depends on ",
            "based on ",
            "waits for ",
        ] {
            if let Some((subject, object)) = text.split_once(relation) {
                // The object is the prerequisite: "前端依赖后端" starts at the backend.
                let client = first(object, CLIENT);
                let server = first(object, SERVER);
                if server.is_some()
                    && (client.is_none() || server < client)
                    && contains(subject, CLIENT)
                {
                    return Some((true, true));
                }
                if client.is_some()
                    && (server.is_none() || client < server)
                    && contains(subject, SERVER)
                {
                    return Some((false, true));
                }
            }
        }
    }
    Some((
        fallback,
        contains(
            text,
            &[
                "依次",
                "串行",
                "按顺序",
                "完成后",
                "然后",
                "再接入",
                " then ",
                " followed by ",
            ],
        ),
    ))
}

pub(super) fn route<'a>(body: &'a str, directives: &str, project: bool) -> Option<Intent<'a>> {
    // Respect the caller's filtering of examples, pasted data and quoted text.
    let s = directives.to_ascii_lowercase();
    let has = |words: &[&str]| contains(&s, words);
    // Explanations and examples are ordinary questions, not an explicit solo directive.
    if has(&["解释", "举例", "explain "]) {
        return Some(Intent::Normal);
    }
    if has(&[
        "如何",
        "怎么",
        "为什么",
        "是否",
        "仅讨论",
        "咨询一下",
        "有什么区别",
        "有什么风险",
        "有必要吗",
        "可行吗",
        "只想了解",
        "怎么做",
        "原理是什么",
        "能不能",
        "先不改",
        "只做方案",
        "先给方案",
        "先给我方案",
        "先出一页方案",
        "先出 1 页方案",
        "what is ",
        "should i ",
        "why does ",
        "只讨论",
        "先别执行",
        "仅供参考",
        "只给方案",
        "先出方案",
        "how to ",
        "how do ",
    ]) || s.starts_with("请问")
        || s.ends_with('吗')
    {
        return Some(Intent::Solo);
    }
    if has(&[
        "readme",
        "只改文档",
        "仅改文档",
        "只改注释",
        "仅改注释",
        "错别字",
        "提示文案",
        "按钮文字",
        "拼写错误",
        "补充注释",
        "更新文档",
        "修改文档",
        "纯文档",
        "typo",
    ]) && !has(&["同时", "并且", "以及", "然后", "并修复", "并实现"])
    {
        return Some(Intent::Solo);
    }
    let team = |assignments: Vec<Step>| Intent::Team {
        count: assignments.len(),
        goal: body,
        assignments,
        automatic: true,
    };
    // Distinct professional handoffs without a project, e.g. research → analysis
    // → synthesis. Never turn a sequence of arbitrary instructions into writers.
    if !brief::development(&s) {
        if let Some(parts) = ordered_duties(&s, 3) {
            let roles = parts
                .iter()
                .map(|part| brief::role_for(part))
                .collect::<Vec<_>>();
            if roles[0] == "research" && roles[1] == "analyst" && roles[2] == "summary" {
                return Some(team(vec![
                    step("research", parts[0], &[]),
                    step("analyst", parts[1], &[0]),
                    step("summary", parts[2], &[0, 1]),
                ]));
            }
        }
    }
    if !project {
        return None;
    }
    let risk = has(&[
        "数据库迁移",
        "权限校验",
        "权限边界",
        "登录鉴权",
        "鉴权中间件",
        "访问控制策略",
        "权限模型",
        "支付签名",
        "身份认证逻辑",
        "支付回调",
        "database migration",
        "authorization checks",
        "payment webhook",
    ]);
    let order = module_order(&s);
    let split = order.is_some();
    let verify = has(&[
        "回归测试",
        "集成测试",
        "单元测试",
        "兼容性验证",
        "regression tests",
        "integration tests",
    ]) && (has(&["同时", "再", "然后", "以及", "顺便", " and ", " then "])
        || s.split('并')
            .skip(1)
            .any(|tail| !tail.starts_with('发') && !tail.starts_with('行')));
    if !risk && !split && !verify {
        return None;
    }
    let write = writing(&s)
        && !has(&[
            "禁止修改",
            "无需修改",
            "别改",
            "不能改",
            "不得改",
            "不要动",
            "不允许改",
            "只读检查",
            "只评估",
            "不要改",
            "不修改",
            "不写代码",
            "不要写",
            "只看",
            "只检查",
            "仅分析",
            "只分析",
            "不执行",
            "仅提供",
            "只输出",
            "只给代码",
            "只要代码",
            "do not modify",
            "don't edit",
            "read only",
            "no code",
        ]);
    if !write && !(split && has(&["分析", "检查", "审查", "排查", "review ", "audit "])) {
        return Some(Intent::Normal);
    }
    if risk && write {
        return Some(team(reviewed(vec![
            step(
                "explore",
                "只读定位影响范围、权限边界、兼容性和回退条件，交接给实现者。",
                &[],
            ),
            step(
                "coder",
                "依据上游评估，在已有权限内实现并验证。涉及数据迁移或破坏性操作须另获授权。",
                &[0],
            ),
        ])));
    }
    if let Some((server_first, sequential)) = order {
        let role = if write { "coder" } else { "explore" };
        let mut tasks = [
            step(
                role,
                "只负责前端部分，核对交互和数据契约，报告验证证据。",
                &[],
            ),
            step(
                role,
                "只负责后端部分，核对接口和错误处理，报告验证证据。",
                &[],
            ),
        ];
        if server_first {
            tasks.reverse();
        }
        if sequential {
            tasks[1].after.push(0);
            tasks[1]
                .prompt
                .push_str(" 先核对上游交接的契约与实际结果，遇到不一致时明确标注。");
        }
        return Some(team(reviewed(tasks.into())));
    }
    Some(team(reviewed(vec![step(
        "coder",
        "按用户要求完成修改与测试，交接变更清单和实际验证结果。",
        &[],
    )])))
}

#[cfg(test)]
mod tests {
    use super::super::{intent, Intent, Step};

    fn assigned(text: &str, project: bool) -> Vec<Step> {
        let Intent::Team {
            automatic: true,
            assignments,
            ..
        } = intent(text, true, project).unwrap()
        else {
            panic!("expected a local plan for {text}");
        };
        assignments
    }

    #[test]
    fn local_routes_honor_opt_out_and_ignore_small_or_quoted_requests() {
        for text in [
            "修复前端样式",
            "怎么修改数据库迁移",
            "检查前端与后端？",
            "示例：修改数据库迁移",
            "更新整个项目的 README",
            "不要修改数据库迁移",
            "请看下面日志\n```\n修复前端与后端\n```",
        ] {
            assert!(
                !matches!(intent(text, true, true).unwrap(), Intent::Team { .. }),
                "{text}"
            );
        }
        for text in [
            "修改数据库迁移",
            "同时优化前端和后端",
            "修复超时并补充回归测试",
        ] {
            assert!(matches!(intent(text, false, true).unwrap(), Intent::Normal));
            assert!(matches!(intent(text, true, false).unwrap(), Intent::Normal));
            assert!(matches!(
                intent(&format!("不要组队，{text}"), true, true).unwrap(),
                Intent::Solo
            ));
        }
    }

    #[test]
    fn local_plans_model_dependencies_and_preserve_read_only_roles() {
        let tasks = assigned("请先实现后端，再接入前端", true);
        assert!(tasks[0].prompt.contains("后端"));
        assert_eq!(tasks[1].after, [0]);
        assert_eq!(tasks[2].after, [0, 1]);
        let tasks = assigned("并行检查前端和后端，不要修改", true);
        assert!(tasks[1].after.is_empty());
        assert_eq!(
            tasks.iter().map(|t| t.role.as_str()).collect::<Vec<_>>(),
            ["explore", "explore", "reviewer"]
        );
        let tasks = assigned("修复权限校验", true);
        assert_eq!(
            tasks.iter().map(|t| t.role.as_str()).collect::<Vec<_>>(),
            ["explore", "coder", "reviewer"]
        );
        assert_eq!(tasks[1].after, [0]);
        assert_eq!(tasks[2].after, [0, 1]);
        let tasks = assigned("先调研供应商，再测算成本，最后汇总方案", false);
        assert_eq!(
            tasks.iter().map(|t| t.role.as_str()).collect::<Vec<_>>(),
            ["research", "analyst", "summary"]
        );
        assert_eq!(tasks[1].after, [0]);
        assert_eq!(tasks[2].after, [0, 1]);
    }

    #[test]
    fn simple_consultations_and_wording_changes_do_not_start_review_teams() {
        for text in [
            "请问修改数据库迁移有什么风险",
            "修改前后端的提示文案",
            "修复权限校验弹窗的错别字",
            "调整数据库迁移，先出 1 页方案",
            "Should I refactor frontend and backend",
        ] {
            assert!(
                matches!(intent(text, true, true).unwrap(), Intent::Solo),
                "{text}"
            );
        }
        assert!(!matches!(
            intent("修复并发单元测试", true, true).unwrap(),
            Intent::Team { .. }
        ));
    }

    #[test]
    fn dependency_direction_overrides_mention_order_and_preserves_fan_in() {
        for (goal, first) in [
            ("修改前端和后端，前端依赖后端协议", "后端"),
            ("修改后端和前端，后端依赖前端输入格式", "前端"),
            ("前后端联调，先实现后端接口，再修改前端页面", "后端"),
            (
                "Implement frontend and backend, frontend depends on backend",
                "后端",
            ),
        ] {
            let tasks = assigned(goal, true);
            assert!(tasks[0].prompt.contains(first), "{goal}");
            assert_eq!(tasks[1].after, [0]);
            assert_eq!(tasks[2].role, "reviewer");
            assert_eq!(tasks[2].after, [0, 1]);
        }
        let tasks = assigned("并行修改前端与后端，两个模块互不依赖", true);
        assert!(tasks[1].after.is_empty());
        assert_eq!(tasks[2].after, [0, 1]);
    }
}
