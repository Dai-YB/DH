//! Local hints for explicit file requests. Never execute a model's prose or
//! extract code from Markdown into a file. All writes still use the tool path.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Intent {
    Ordinary,
    Inline,
    File,
}

fn mentions(text: &str, markers: &[&str]) -> bool {
    markers.iter().any(|word| text.contains(word))
}

pub(super) fn intent(body: &str) -> Intent {
    let body = body.trim();
    // Never mine quoted transcripts, skill instructions or long pasted files for actions.
    if body.starts_with('/') || body.len() > 4096 {
        return Intent::Ordinary;
    }
    let s = body.to_ascii_lowercase();
    if mentions(
        &s,
        &[
            "只给代码",
            "只要代码",
            "只输出代码",
            "只返回代码",
            "仅输出代码",
            "只要源码",
            "不要写文件",
            "不要保存",
            "不要落盘",
            "不用保存",
            "不要创建文件",
            "不写入",
            "code only",
            "only the code",
            "do not save",
            "don't save",
            "do not write",
            "no files",
        ],
    ) {
        return Intent::Inline;
    }
    if mentions(
        &s,
        &[
            "如何",
            "怎么",
            "讲解",
            "举例",
            "解释",
            "不要",
            "不用",
            "不需要",
            "仅供参考",
            "示例代码",
            "分析一下",
            "只读",
            "是否",
            "？",
            "?",
            "how to",
            "how do",
            "explain",
            "example code",
            "do not",
            "don't",
            "without saving",
            "~~~",
            "```",
        ],
    ) {
        return Intent::Ordinary;
    }
    let artifact = mentions(
        &s,
        &[
            "html", "svg", "网页", "网站", "页面", "文件", ".md", ".csv", ".json", ".txt",
            "web page", "website", "webpage", " file",
        ],
    );
    let create = mentions(
        &s,
        &[
            "生成",
            "创建",
            "新建",
            "保存",
            "写入",
            "导出",
            "制作",
            "实现",
            "输出为",
            "输出成",
            "画一个",
            "做个",
            "做一个",
            "写一个",
            "create ",
            "generate ",
            "build ",
            "save ",
            "write ",
        ],
    );
    if artifact && create {
        Intent::File
    } else {
        Intent::Ordinary
    }
}

pub(super) fn missed(text: &str) -> bool {
    let start = text[..text.floor_char_boundary(2048)].to_ascii_lowercase();
    !mentions(
        &start,
        &[
            "无权限",
            "无法",
            "未保存",
            "未写入",
            "不能",
            "拒绝",
            "取消",
            "cannot",
            "unable",
            "denied",
            "not saved",
        ],
    ) && mentions(
        &start,
        &[
            "```",
            "~~~",
            "<!doctype",
            "<html",
            "<svg",
            "sandbox:/mnt/data/",
            "(/mnt/data/",
            "点击查看或下载",
            "已保存",
            "已写入",
            "已创建",
            "已生成",
            "已完成",
            "saved ",
            "created ",
            "wrote ",
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recognizes_only_direct_deliverable_requests() {
        assert_eq!(
            intent("给我画一个鹅鹅骑自行车，要动态svg，输出为html"),
            Intent::File
        );
        assert_eq!(intent("Create an HTML file"), Intent::File);
        assert_eq!(intent("做一个 HTML 页面，只要代码"), Intent::Inline);
        assert_eq!(intent("如何生成 HTML 文件？"), Intent::Ordinary);
        assert_eq!(intent("/plan 创建网页"), Intent::Ordinary);
        assert!(!missed("无法保存文件，以下为源代码 ```html"));
        assert!(missed("已创建 demo.html"));
        assert!(missed("[预览页面](sandbox:/mnt/data/demo.html)"));
        assert!(!missed("无法保存 [页面](sandbox:/mnt/data/demo.html)"));
    }
}
