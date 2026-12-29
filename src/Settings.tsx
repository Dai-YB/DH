import { tr } from "./locale";
import { ImportChat } from "./Import";
import { ask } from "./Confirm";
import { validSkillName } from "./Commands";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import {
  ArrowLeft,
  ChartNoAxesCombined,
  Server,
  SlidersHorizontal,
  ShieldCheck,
  Keyboard,
  UserRound,
  X,
  Archive,
  Bot,
  ChevronRight,
  Cpu,
  FileText,
  Layers,
  Palette,
  Plus,
  Search,
  Settings2,
  Trash2,
  Unplug,
  Workflow,
  Upload,
  RotateCcw,
  Bell,
  Folder,
} from "lucide-solid";
import {
  api,
  enabled,
  platform,
  setCfg,
  leaveFile,
  attempt,
  cfg,
  compactLayout,
  mobile,
  modifier,
  index,
  notify,
  roles,
  save,
  savePreferences,
  permissions,
  type Permission,
  type Preferences,
  setPopup,
  sessionAction,
  setRole,
  setSettings,
  settings,
  uuid,
  type Config,
  type Extension,
} from "./state";
import { Appearance } from "./VisualSettings";
import { RemoteSettings, displayPath } from "./Projects";
import { RetrySettings } from "./RequestSettings";
import { Usage } from "./Usage";
import { Personalization } from "./Personalization";
import { Memory } from "./Memory";
import { Row } from "./SettingRow";
import { Models } from "./Providers";
import { modelLabel } from "./models";
const requestSearch =
  "请求模板 默认请求模板 模板库 高级 UA User-Agent 请求头 Codex Claude Gemini 自定义 Request profiles Advanced headers";
const mainPages = [
  [
    "general",
    "常规",
    Settings2,
    "发送消息 队列 排队 直接发送 快捷键 语言 启动 聊天 网络 代理 重试 断线 重连 文件 归档 开机",
  ],
  [
    "appearance",
    "外观",
    Palette,
    "主题 深色 浅色 字号 字体 代码 行号 换行 高对比度 颜色 强调色 背景 前景 动态效果 全宽 半透明 侧边栏 拼写检查 指针 高级",
  ],
  ["notifications", "通知", Bell, "提醒 任务完成"],
  ["keyboard", "键盘快捷键", Keyboard, "快捷键 键盘 命令"],
  ["archive", "已归档的聊天", Archive, "恢复"],
  ["import", "导入", Upload, "导入聊天 JSON Claude Code Codex"],
  ["usage", "使用统计", ChartNoAxesCombined, "用量 Token 趋势 模型 活动"],
  [
    "models",
    "模型设置",
    Cpu,
    "服务商 模型与 API 地址 Key 供应商 思考强度 连接 " + requestSearch,
  ],
  [
    "remote",
    "连接",
    Server,
    "SSH 远程项目 远程工作区 主机 连接 控制此电脑 控制其他设备",
  ],
  [
    "personalization",
    "个性化",
    UserRound,
    "全局指令 自定义指令 偏好 AGENTS.md 语气 风格",
  ],
  [
    "permissions",
    "工具权限",
    ShieldCheck,
    "新聊天默认权限 Windows 系统沙箱 本地语言服务 智能体仅限项目文件 PowerShell 文件写入",
  ],
  ["memory", "记忆", FileText, "全局记忆 项目记忆 Markdown memory"],
  [
    "agents",
    "子智能体",
    Bot,
    "调度 组队 分工 协作 角色 领域专家 写作 资料调研 方案策划",
  ],
  ["context", "上下文压缩", Layers, "自动 摘要 阈值 token compact"],
  ["skills", "Skills · 技能", FileText, ""],
  ["flows", "工作流模板", Workflow, "复用 流程 参数 /run /check"],
  ["mcp", "MCP 服务", Unplug, ""],
  ["hooks", "Hooks · 钩子", Workflow, ""],
] as const;
function update(patch: Partial<Config>) {
  return save(() => ({ ...patch, routes: { ...cfg.routes, ...patch.routes } }));
}
function ArchiveList() {
  const [project, setProject] = createSignal("*"),
    [term, setTerm] = createSignal("");
  const projects = () => [
    ...index.projects,
    { id: "", name: "独立会话", path: "", host: "" },
  ];
  const groups = createMemo(() => {
    const by = new Map<string, typeof index.sessions>();
    const query = term().trim().toLowerCase();
    for (const s of index.sessions) {
      if (
        !s.archived ||
        (project() !== "*" && project() !== s.project) ||
        !s.title.toLowerCase().includes(query)
      )
        continue;
      if (!by.has(s.project)) by.set(s.project, []);
      by.get(s.project)!.push(s);
    }
    return projects()
      .filter((p) => by.has(p.id))
      .map((p) => ({ ...p, rows: by.get(p.id)! }));
  });
  return (
    <>
      <div class="row archive-filter">
        <select
          aria-label="归档项目"
          value={project()}
          onChange={(e) => setProject(e.currentTarget.value)}
        >
          <option value="*">全部项目</option>
          <For each={projects()}>
            {(p) => (
              <option value={p.id} title={p.path}>
                {p.name}
                {p.host ? ` · ${p.host}` : ""}
              </option>
            )}
          </For>
        </select>
        <input
          type="search"
          aria-label="搜索归档"
          placeholder="搜索归档标题"
          value={term()}
          onInput={(e) => setTerm(e.currentTarget.value)}
        />
      </div>
      <For
        each={groups()}
        fallback={
          <p>
            {term() || project() !== "*"
              ? "没有匹配的归档聊天。"
              : "暂时没有已归档的聊天。"}
          </p>
        }
      >
        {(group) => (
          <details open class="archive-group">
            <summary title={group.path}>
              {group.name} {group.host} · {group.rows.length}
            </summary>
            <For each={group.rows}>
              {(s) => (
                <Row label={s.title}>
                  <button
                    class="pill archive-restore"
                    onClick={async () => {
                      if (
                        await ask(
                          "恢复聊天？",
                          `将「${s.title}」放回${group.id ? group.name : "最近聊天"}，不会重放任务。`,
                          "确认恢复",
                        )
                      )
                        attempt(sessionAction(s, "restore"));
                    }}
                  >
                    <RotateCcw />
                    {tr("恢复")}
                  </button>
                  <button
                    aria-label={`删除聊天：${s.title}`}
                    title={tr("删除聊天")}
                    class="delete-action"
                    onClick={() => attempt(sessionAction(s, "delete"))}
                  >
                    <Trash2 />
                  </button>
                </Row>
              )}
            </For>
          </details>
        )}
      </For>
    </>
  );
}
function Agents() {
  const overrides = () =>
    Object.keys(roles).filter((r) => cfg.routes[r]).length;
  return (
    <section class="agent-settings">
      <Row
        label={tr("启用子智能体与工作流")}
        note={tr("根据项目和任务自动安排人数与分工。")}
      >
        <input
          type="checkbox"
          aria-label={tr("启用子智能体与工作流")}
          role="switch"
          checked={cfg.delegates}
          onChange={(e) => {
            setRole("");
            attempt(update({ delegates: e.currentTarget.checked }));
          }}
        />
      </Row>
      <Show when={cfg.delegates}>
        <SwitchRow
          field="smart_teams"
          label={tr("按任务自动组队")}
          note={tr("关闭后仍可用 /team 发起协作。")}
        />
      </Show>
      <SwitchRow
        field="show_todos"
        label={tr("显示任务清单")}
        note={tr("在输入框上方查看进度。")}
      />
      <Show when={!mobile || cfg.delegates}>
        <details>
          <summary>
            <SlidersHorizontal />
            {tr("高级选项")}
            <ChevronRight class="fold-arrow" />
          </summary>
          <Show when={cfg.delegates}>
            <SwitchRow
              field="plan_teams"
              label={tr("让主模型规划分工")}
              note={tr("通用任务可能多一次计费请求。关闭后使用本地分工。")}
            />
          </Show>
          <Show when={!mobile}>
            <SwitchRow
              field="auto_worktrees"
              label={tr("为编程子任务创建独立工作树")}
              note={tr(
                "从当前提交创建独立分支，不带入未提交的改动，也不自动合并。仅限本地 Git 仓库根目录。",
              )}
            />
          </Show>
        </details>
      </Show>
      <details>
        <summary>
          <Bot />
          {tr("角色模型")}
          <span>
            {overrides()
              ? tr("已自定义") + " · " + overrides()
              : tr("跟随主模型")}
          </span>
          <ChevronRight class="fold-arrow" />
        </summary>
        <For each={Object.keys(roles)}>
          {(r) => (
            <Row
              label={roles[r]}
              note={
                (
                  {
                    explore: "只读 · 定位代码、梳理依赖",
                    reviewer: "只读 · 核对事实、交付标准和遗漏",
                    specialist: "只读 · 自定义专业职责和交付物，不限定行业",
                    research: "只读 · 核实资料，联网前单独确认",
                    analyst: "只读 · 分析数据、成本、假设和风险",
                    planner: "只读 · 安排资源、时间和备选方案",
                    writer: "只读 · 起草、编辑和翻译，直接交付正文",
                    summary: "只读 · 汇总上游步骤的结果",
                    general: "通用任务 · 沿用主任务权限",
                    coder: "修改文件、运行测试 · 沿用主任务权限",
                  } as Record<string, string>
                )[r]
              }
            >
              <select
                aria-label={roles[r]}
                onChange={(e) =>
                  attempt(
                    update({
                      routes: { [r]: e.currentTarget.value },
                    }),
                  )
                }
              >
                <option value="">{tr("跟随主模型")}</option>
                <For each={cfg.models.filter(enabled)}>
                  {(m) => (
                    <option selected={cfg.routes[r] === m.id} value={m.id}>
                      {modelLabel(m)}
                    </option>
                  )}
                </For>
              </select>
            </Row>
          )}
        </For>
      </details>
      <Show when={cfg.delegates}>
        <button
          class="pill new-flow"
          onClick={() => {
            setSettings("");
            setPopup("workflow");
          }}
        >
          <Workflow />
          {tr("新建工作流")}
        </button>
      </Show>
    </section>
  );
}
function Extensions(p: { kind: string }) {
  let skillFile!: HTMLInputElement;
  const kind = () =>
    p.kind === "flows"
      ? "flow"
      : p.kind === "skills"
        ? "skill"
        : p.kind === "hooks"
          ? "before"
          : "mcp";
  const [editing, setEditing] = createSignal<Extension>(),
    [notice, setNotice] = createSignal(""),
    [skillUrl, setSkillUrl] = createSignal(""),
    [importing, setImporting] = createSignal(false);
  const entries = () =>
    cfg.extensions.filter(
      (e) => e.kind === kind() || (kind() === "before" && e.kind === "after"),
    );
  function change(data: Partial<Extension>) {
    setEditing({ ...editing()!, ...data });
  }
  async function apply(e: Extension, remove = false) {
    const rest = cfg.extensions.filter((x) => x.id !== e.id);
    if (e.kind === "flow") {
      if (remove && !(await ask("移除工作流模板？", e.name, "移除", true)))
        return;
      e = { ...e, name: e.name.trim() };
    }
    if (!remove && e.kind === "skill" && (e.enabled || editing())) {
      e = { ...e, name: e.name.trim() };
      if (!validSkillName(e.name))
        return notify(
          "请使用 1–64 位字母、数字、点、横线或下划线，且不能与内置命令重名",
        );
      if (
        rest.some(
          (x) =>
            x.kind === "skill" && x.name.toLowerCase() === e.name.toLowerCase(),
        )
      )
        return notify("同名技能已存在，请更换名称");
    }
    if (!remove) {
      const at = cfg.extensions.findIndex((x) => x.id === e.id);
      rest.splice(at < 0 ? rest.length : at, 0, e);
    }
    await update({ extensions: rest });
    setEditing(undefined);
    setNotice("");
    setSkillUrl("");
  }
  type SkillDraft = { name: string; body: string; source?: string };
  async function importSkill(load: () => Promise<SkillDraft | null>) {
    const original = editing();
    if (!original || importing()) return;
    setImporting(true);
    setNotice("");
    try {
      const result = await load();
      if (!result || editing() !== original) return;
      const suggested = validSkillName(result.name)
        ? result.name
        : `my-${result.name}`;
      change({
        name: original.name || suggested,
        body: result.body,
        enabled: false,
      });
      setNotice(`${result.source || "本地文件"} · 请检查内容后保存并启用`);
    } catch (e) {
      if (editing() === original) setNotice(String(e));
    } finally {
      setImporting(false);
    }
  }
  const note = () =>
    kind() === "flow"
      ? "填写步骤 JSON 或每行一项的「角色: 任务」。在任务正文中用 {{input}} 接收参数。启用后，/check :名称 参数 仅预览，/run :名称 参数 执行。"
      : kind() === "skill"
        ? "导入 SKILL.md 或从 HTTPS 下载 Markdown。下载内容只作为提示词保存，不会执行脚本，默认不启用。"
        : kind() === "mcp"
          ? "使用 stdio 启动本机 MCP 服务。每次工具调用前均需确认。"
          : "工具执行前或执行后运行本地命令，每次运行都需要授权。";
  return (
    <>
      <p>{note()}</p>
      <Show
        when={editing()}
        fallback={
          <>
            <div class="section-head">
              <strong>已配置 · {entries().length}</strong>
              <button
                class="pill primary"
                onClick={() =>
                  setEditing({
                    id: uuid(),
                    kind: kind(),
                    name: "",
                    body: "",
                    enabled: false,
                  })
                }
              >
                <Plus />
                {tr("添加")}
              </button>
            </div>
            <For each={entries()}>
              {(e) => (
                <Row
                  label={e.name}
                  note={`${e.kind === "flow" ? `/run :${e.name}` : e.kind === "before" ? "执行前" : e.kind === "after" ? "执行后" : e.kind} · ${e.project ? index.projects.find((item) => item.id === e.project)?.name || "原项目已移除，不生效" : "全局"}`}
                >
                  <input
                    type="checkbox"
                    checked={e.enabled}
                    onChange={() =>
                      attempt(apply({ ...e, enabled: !e.enabled }))
                    }
                  />
                  <button onClick={() => setEditing({ ...e })}>
                    {tr("编辑")}
                    <ChevronRight />
                  </button>
                </Row>
              )}
            </For>
          </>
        }
      >
        <div class="form">
          <label>
            名称
            <input
              value={editing()!.name}
              onInput={(e) => change({ name: e.currentTarget.value })}
            />
          </label>
          <label>
            生效范围
            <select
              aria-label="扩展生效范围"
              value={editing()!.project || ""}
              onChange={(e) => change({ project: e.currentTarget.value })}
            >
              <option value="">全局 · 所有聊天</option>
              <Show
                when={
                  editing()!.project &&
                  !index.projects.some((item) => item.id === editing()!.project)
                }
              >
                <option disabled value={editing()!.project}>
                  原项目已移除 · 不生效
                </option>
              </Show>
              <For each={index.projects}>
                {(item) => (
                  <option value={item.id}>
                    {item.name} · {item.host || displayPath(item.path)}
                  </option>
                )}
              </For>
            </select>
          </label>
          <Show when={kind() === "before"}>
            <label>
              事件
              <select
                value={editing()!.kind}
                onChange={(e) => change({ kind: e.currentTarget.value })}
              >
                <option value="before">执行工具前</option>
                <option value="after">执行工具后</option>
              </select>
            </label>
          </Show>
          <label>
            {kind() === "flow"
              ? "工作流步骤"
              : kind() === "mcp"
                ? "启动配置 · JSON"
                : kind() === "skill"
                  ? "技能内容"
                  : "命令"}
            <textarea
              rows={8}
              placeholder={
                kind() === "flow"
                  ? `research: 核对 {{input}} 的资料来源
writer: 根据资料撰写初稿
summary: 审校并交付`
                  : kind() === "mcp"
                    ? '{"command":"...", "args":[]}'
                    : ""
              }
              value={editing()!.body}
              onInput={(e) => change({ body: e.currentTarget.value })}
            />
          </label>
          <label class="check">
            <input
              type="checkbox"
              checked={editing()!.enabled}
              onChange={(e) => change({ enabled: e.currentTarget.checked })}
            />
            启用
          </label>
          <Show when={notice()}>
            <pre>{notice()}</pre>
          </Show>
          <div class="row wrap">
            <Show when={kind() === "skill"}>
              <div class="skill-download row">
                <input
                  type="url"
                  placeholder="https://example.com/SKILL.md"
                  aria-label="技能 HTTPS 地址"
                  value={skillUrl()}
                  onInput={(e) => setSkillUrl(e.currentTarget.value)}
                />
                <button
                  class="pill"
                  disabled={importing() || !skillUrl().trim()}
                  onClick={() =>
                    attempt(
                      importSkill(() =>
                        api<SkillDraft>("skill_install", {
                          url: skillUrl().trim(),
                        }),
                      ),
                    )
                  }
                >
                  下载并检查
                </button>
              </div>
              <input
                type="file"
                hidden
                accept=".md,text/markdown"
                ref={skillFile}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  if (!file) return;
                  if (file.size > 128 * 1024) return notify("技能文件过大");
                  attempt(
                    importSkill(async () =>
                      api<SkillDraft>("skill_draft", {
                        body: await file.text(),
                        filename: file.name,
                      }),
                    ),
                  );
                }}
              />
              <button
                class="pill"
                disabled={importing()}
                onClick={() => {
                  if (mobile) return skillFile.click();
                  attempt(importSkill(() => api<SkillDraft | null>("skill")));
                }}
              >
                <Upload />
                {tr("导入")}
              </button>
            </Show>
            <Show when={kind() === "mcp"}>
              <button
                class="pill"
                onClick={() =>
                  attempt(
                    api<string>("list_mcp", { extension: editing() }).then(
                      setNotice,
                    ),
                  )
                }
              >
                启动并列出工具
              </button>
            </Show>
            <Show when={entries().some((x) => x.id === editing()!.id)}>
              <button
                class="danger"
                onClick={() => attempt(apply(editing()!, true))}
              >
                移除
              </button>
            </Show>
            <span class="spacer" />
            <button
              onClick={() => {
                setEditing(undefined);
                setSkillUrl("");
                setNotice("");
              }}
            >
              {tr("取消")}
            </button>
            <button
              class="pill primary"
              disabled={importing()}
              onClick={() => attempt(apply(editing()!))}
            >
              {tr("保存")}
            </button>
          </div>
        </div>
      </Show>
    </>
  );
}
function SwitchRow(p: {
  label: string;
  note: string;
  field:
    | "restore_chat"
    | "show_todos"
    | "smart_teams"
    | "plan_teams"
    | "auto_worktrees"
    | "language_servers"
    | "auto_compact"
    | "sandbox"
    | "files_only"
    | "wrap_code"
    | "line_numbers";
}) {
  return (
    <Row label={p.label} note={p.note}>
      <input
        type="checkbox"
        role="switch"
        aria-label={p.label}
        checked={cfg.prefs[p.field]}
        onChange={(e) =>
          attempt(savePreferences({ [p.field]: e.currentTarget.checked }))
        }
      />
    </Row>
  );
}
function Preference(p: {
  label: string;
  field: "notifications" | "opener" | "locale" | "archive_days";
  choices: Record<string, string>;
  note?: string;
}) {
  return (
    <Row label={p.label} note={p.note}>
      <select
        aria-label={p.label}
        onChange={(e) => {
          const v = e.currentTarget.value;
          attempt(
            savePreferences({
              [p.field]: p.field === "archive_days" ? Number(v) : v,
            }),
          );
        }}
      >
        <For each={Object.entries(p.choices)}>
          {([v, label]) => (
            <option selected={String(cfg.prefs[p.field]) === v} value={v}>
              {tr(label)}
            </option>
          )}
        </For>
      </select>
    </Row>
  );
}
function ToolPermissions() {
  return (
    <>
      <Row
        label={tr("新聊天默认权限")}
        note="不改变当前任务或队列。重新打开已有聊天时，完全访问需重新开启。"
      >
        <select
          aria-label={tr("新聊天默认权限")}
          value={cfg.prefs.permission}
          onChange={(e) => {
            const next = e.currentTarget.value as Permission;
            e.currentTarget.value = cfg.prefs.permission;
            if (next === "full") setPopup("default-full");
            else attempt(savePreferences({ permission: next }));
          }}
        >
          <For each={Object.keys(permissions) as Permission[]}>
            {(mode) => (
              <option value={mode} selected={cfg.prefs.permission === mode}>
                {tr(permissions[mode])}
              </option>
            )}
          </For>
        </select>
      </Row>
      <Show when={!mobile}>
        <Show when={platform.os === "windows"}>
          <SwitchRow
            field="sandbox"
            label="Windows 系统沙箱"
            note="PowerShell 在无网络的临时项目副本中运行，命令改动不回写。内置写入仍可修改原文件。禁用智能体 Git、钩子、MCP、窗口控制和 SSH。"
          />
        </Show>
        <SwitchRow
          field="language_servers"
          label="本地语言服务"
          note="按需启动已安装的语言服务器，查询定义、引用和诊断。仅在信任的项目启用。智能体在只读、仅文件或沙箱模式下无法调用。"
        />
        <SwitchRow
          field="files_only"
          label={tr("智能体仅限项目文件")}
          note="新任务和子任务只能使用项目文件工具，写入仍需遵守权限。关闭命令、Git、MCP 和钩子，不限制手动操作。"
        />
      </Show>
    </>
  );
}
function General() {
  async function folder(clear: boolean) {
    if (
      !clear &&
      !(await ask(
        "为新聊天授权文件夹？",
        "仅新建的项目外聊天可读取所选目录。写入仍按聊天权限确认，不会为它启用命令执行、Git 或 MCP。请选择专用目录。",
        "选择目录",
      ))
    )
      return;
    const path = await api<string | null>("chat_folder", { clear });
    if (path !== null) setCfg("prefs", "standalone_folder", path);
  }
  return (
    <>
      <h2 class="pref-heading">{tr("发送消息")}</h2>
      <Row
        label={tr("发送快捷键")}
        note={
          mobile
            ? "屏幕键盘回车换行，点击箭头发送。"
            : `Shift + Enter 始终换行。${modifier} + Shift + E 展开或收起输入框。`
        }
      >
        <Show when={!mobile} fallback={<span>{modifier} + Enter</span>}>
          <select
            aria-label={tr("发送快捷键")}
            value={cfg.shortcut}
            onChange={(e) =>
              attempt(savePreferences({ shortcut: e.currentTarget.value }))
            }
          >
            <option value="">Enter</option>
            <option value="ctrl">{modifier} + Enter</option>
          </select>
        </Show>
      </Row>
      <Row
        label={tr("任务运行中")}
        note={
          (cfg.prefs.delivery === "now"
            ? "直接发送会中断当前回复，优先处理新消息，原队列保留。"
            : "新消息按顺序排队，不打断当前回复。") +
          (mobile ? "" : `按住 ${modifier} 点击发送，可临时切换方式。`)
        }
      >
        <select
          aria-label={tr("任务运行中")}
          value={cfg.prefs.delivery}
          onChange={(e) =>
            attempt(
              savePreferences({
                delivery: e.currentTarget.value as Preferences["delivery"],
              }),
            )
          }
        >
          <option value="queue">{tr("排队发送")}</option>
          <option value="now">{tr("直接发送")}</option>
        </select>
      </Row>
      <h2 class="pref-heading">{tr("常规")}</h2>
      <Show when={!mobile}>
        <Row
          label={tr("项目外聊天文件夹")}
          note={tr("仅用于新建的独立聊天，不会移动已有文件。")}
        >
          <span
            class="folder-path ellipsis"
            title={cfg.prefs.standalone_folder}
          >
            {displayPath(cfg.prefs.standalone_folder) || "未授权"}
          </span>
          <button class="pill" onClick={() => attempt(folder(false))}>
            {tr("更改")}
          </button>
          <Show when={cfg.prefs.standalone_folder}>
            <button
              aria-label="撤销文件夹授权"
              title="撤销文件夹授权"
              onClick={() => attempt(folder(true))}
            >
              <X />
            </button>
          </Show>
        </Row>
      </Show>
      <Show when={platform.os === "windows"}>
        <Preference
          label={tr("默认文件打开位置")}
          field="opener"
          choices={{ explorer: "文件资源管理器", editor: "记事本" }}
        />
      </Show>
      <Preference
        label={tr("应用语言")}
        field="locale"
        choices={{ auto: "自动检测", zh: "简体中文", en: "English" }}
      />
      <Row label={tr("回复语言")}>
        <select
          aria-label={tr("回复语言")}
          value={cfg.prefs.language}
          onChange={(e) =>
            attempt(savePreferences({ language: e.currentTarget.value }))
          }
        >
          <option value="auto">{tr("跟随对话")}</option>
          <option value="zh">简体中文</option>
          <option value="en">English</option>
          <option value="ja">日本語</option>
        </select>
      </Row>
      <Row
        label={tr("启动界面")}
        note={tr("恢复聊天和草稿，不会自动重放中断的任务。")}
      >
        <select
          aria-label={tr("启动界面")}
          value={cfg.prefs.restore_chat ? "last" : "new"}
          onChange={(e) =>
            attempt(
              savePreferences({
                restore_chat: e.currentTarget.value === "last",
              }),
            )
          }
        >
          <option value="new">{tr("新聊天")}</option>
          <option value="last">{tr("上次打开的聊天")}</option>
        </select>
      </Row>
      <Show when={platform.os === "windows"}>
        <Row label={tr("登录时启动")}>
          <button
            class="pill"
            onClick={() =>
              attempt(api("desktop_settings", { action: "startup" }))
            }
          >
            {tr("打开启动应用")}
          </button>
        </Row>
      </Show>
      <Preference
        field="archive_days"
        label={tr("自动归档不活跃的聊天")}
        note="启动时整理，跳过置顶、未读和待处理的聊天。"
        choices={{ 0: "永不", 7: "7 天", 30: "30 天", 90: "90 天" }}
      />
      <h2 class="pref-heading">{tr("网络")}</h2>
      <Row
        label={tr("网络代理")}
        note={tr("启动时读取代理环境变量和系统代理设置。")}
      >
        <span class="muted">{tr("跟随系统")}</span>
      </Row>
      <Row
        label={tr("断线重试次数")}
        note="对话、子任务和压缩遇到临时网络问题时自动重连。首次请求不计入次数，认证失败不重试。"
      >
        <RetrySettings />
      </Row>
    </>
  );
}
function KeyboardPage() {
  const keys = [
    ["新聊天", "N"],
    ["搜索聊天", "K"],
    ["切换侧栏", "B"],
    ["设置", ","],
    ["在输入框展开 / 收起", "Shift + E"],
    ["循环切换思考强度", "T"],
  ];
  return (
    <>
      <For each={keys}>
        {([name, key]) => (
          <Row label={name}>
            <kbd>
              {modifier} + {key}
            </kbd>
          </Row>
        )}
      </For>
      <Row label={tr("发送消息")}>
        <kbd>{cfg.shortcut === "ctrl" ? `${modifier} + ` : ""}Enter</kbd>
      </Row>
      <Row label="输入换行">
        <kbd>Shift + Enter</kbd>
      </Row>
      <Row label="关闭菜单或返回">
        <kbd>Esc</kbd>
      </Row>
    </>
  );
}
function CodeStyle() {
  return (
    <>
      <h2 class="pref-heading">代码</h2>
      <Row label="代码主题" note="设置代码块、文件编辑器和差异的配色。">
        <select
          aria-label="代码主题"
          value={cfg.prefs.code_theme}
          onChange={(e) =>
            attempt(savePreferences({ code_theme: e.currentTarget.value }))
          }
        >
          <option value="auto">跟随界面</option>
          <option value="light">{tr("浅色")}</option>
          <option value="dark">{tr("深色")}</option>
        </select>
      </Row>
      <Row label="等宽字体" note="未安装所选字体时使用系统等宽字体。">
        <select
          aria-label="等宽字体"
          value={cfg.prefs.code_font}
          onChange={(e) =>
            attempt(savePreferences({ code_font: e.currentTarget.value }))
          }
        >
          <option>Consolas</option>
          <option>Cascadia Code</option>
          <option>Courier New</option>
          <option value="monospace">系统默认</option>
        </select>
      </Row>
      <Row label={tr("代码字号")}>
        <select
          aria-label={tr("代码字号")}
          onChange={(e) =>
            attempt(savePreferences({ code_size: +e.currentTarget.value }))
          }
        >
          <For each={Array.from({ length: 10 }, (_, i) => i + 11)}>
            {(n) => (
              <option selected={cfg.prefs.code_size === n} value={n}>
                {n} px
              </option>
            )}
          </For>
        </select>
      </Row>
      <SwitchRow
        field="line_numbers"
        label="显示行号"
        note="在聊天代码块和差异视图中显示行号。"
      />
      <SwitchRow
        field="wrap_code"
        label="自动换行"
        note="长行在面板内折行显示，不修改文件内容。"
      />
      <pre class="code-preview">
        <span>fn main() {"{"}</span>
        <span>{'    println!("Hello, DH!");'}</span>
        <span>{"}"}</span>
      </pre>
    </>
  );
}
function ContextSettings() {
  return (
    <>
      <SwitchRow
        field="auto_compact"
        label={tr("自动压缩上下文")}
        note="接近模型窗口上限时，先缩短过长的工具结果。若空间仍不足，使用当前模型总结已回答的早期对话，会消耗额外 Token。"
      />
      <Row
        label="触发阈值"
        note="按估算的输入 Token 触发。预留模型输出和安全余量后，可用空间不足时会提前压缩。"
      >
        <select
          aria-label="触发阈值"
          disabled={!cfg.prefs.auto_compact}
          value={cfg.prefs.threshold}
          onChange={(e) =>
            attempt(savePreferences({ threshold: +e.currentTarget.value }))
          }
        >
          <For each={[60, 70, 80, 90]}>
            {(n) => (
              <option selected={cfg.prefs.threshold === n} value={n}>
                {n}%
              </option>
            )}
          </For>
        </select>
      </Row>
      <h2 class="pref-heading">手动压缩</h2>
      <p>
        空闲时在聊天选项中选择「压缩上下文」，或发送 <code>/compact</code>
        。摘要只替代后续请求里的早期对话，原始记录仍可查看。当前未回答的消息不会被摘要替代。
      </p>
    </>
  );
}
export function Settings() {
  const [filter, setFilter] = createSignal("");
  const pages = mainPages.filter(
    ([id]) =>
      !mobile || !["hooks", "mcp", "personalization", "remote"].includes(id),
  );
  let panel!: HTMLElement;
  const results = createMemo(() =>
    pages.filter((x) =>
      `${x[1]} ${tr(x[1])} ${x[3]}`
        .toLowerCase()
        .includes(filter().trim().toLowerCase()),
    ),
  );
  async function pick(id: string) {
    if (id !== settings()) {
      if (!(await leaveFile())) return;
      setSettings(id);
    } else panel.scrollTop = 0;
    const term = filter().trim().toLowerCase();
    if (id === "models" && term && requestSearch.toLowerCase().includes(term)) {
      requestAnimationFrame(() => {
        if (panel.isConnected && settings() === "models")
          panel
            .querySelector<HTMLButtonElement>("button.model-advanced")
            ?.click();
      });
    }
  }
  createEffect(() => {
    settings();
    panel.scrollTop = 0;
  });
  return (
    <div class="settings-view">
      <aside
        aria-label="设置导航"
        class="side settings-side"
        onKeyDown={(e) => {
          if (e.key === "Escape" && filter()) {
            e.stopPropagation();
            setFilter("");
            return;
          }
          if (
            e.isComposing ||
            !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)
          )
            return;
          if (
            e.target instanceof HTMLSelectElement ||
            (e.target instanceof HTMLInputElement && e.key !== "ArrowDown")
          )
            return;
          const rows = Array.from(
            e.currentTarget.querySelectorAll<HTMLButtonElement>(
              ".setting-link",
            ),
          );
          const i = rows.indexOf(e.target as HTMLButtonElement);
          e.preventDefault();
          rows[
            e.key === "End"
              ? rows.length - 1
              : e.key === "Home"
                ? 0
                : (i + (e.key === "ArrowUp" ? -1 : 1) + rows.length) %
                  rows.length
          ]?.focus();
        }}
      >
        <button class="back-app" onClick={() => pick("")}>
          <ArrowLeft />
          {tr("返回应用")}
        </button>
        <Show when={compactLayout()}>
          <select
            aria-label={tr("设置分类")}
            value={settings()}
            onChange={(e) => {
              const id = e.currentTarget.value;
              e.currentTarget.value = settings();
              attempt(pick(id));
            }}
          >
            <For each={pages}>
              {([id, label]) => (
                <option value={id} selected={settings() === id}>
                  {tr(label)}
                </option>
              )}
            </For>
          </select>
        </Show>
        <Show when={!compactLayout()}>
          <div class="search">
            <Search />
            <input
              value={filter()}
              placeholder={tr("搜索设置")}
              aria-label={tr("搜索设置")}
              onKeyDown={(e) => {
                if (!e.isComposing && e.key === "Enter" && results().length) {
                  e.preventDefault();
                  attempt(pick(results()[0][0]));
                }
              }}
              onInput={(e) => setFilter(e.currentTarget.value)}
            />
            <Show when={filter()}>
              <button
                aria-label={tr("清空设置搜索")}
                onClick={() => setFilter("")}
              >
                <X />
              </button>
            </Show>
          </div>
          <For
            each={results()}
            fallback={<p class="empty-text">{tr("没有匹配的设置")}</p>}
          >
            {([id, label, Icon]) => (
              <>
                <Show
                  when={
                    [
                      "models",
                      "skills",
                      "general",
                      "archive",
                      "personalization",
                    ].includes(id) && !filter()
                  }
                >
                  <div class="subhead">
                    {tr(
                      id === "archive"
                        ? "数据与隐私"
                        : id === "models"
                          ? "编码"
                          : id === "personalization"
                            ? "智能体能力"
                            : id === "skills"
                              ? "扩展"
                              : "应用",
                    )}
                  </div>
                </Show>
                <button
                  class="setting-link"
                  aria-current={settings() === id ? "page" : undefined}
                  classList={{ active: settings() === id }}
                  onClick={() => attempt(pick(id))}
                >
                  <Icon />
                  {tr(label)}
                </button>
              </>
            )}
          </For>
        </Show>
      </aside>
      <main class="panel settings-panel" ref={panel}>
        <section
          class="config"
          classList={{ "models-page": settings() === "models" }}
        >
          <h1>{tr(mainPages.find((a) => a[0] === settings())?.[1] || "")}</h1>
          <Show when={settings() === "import"}>
            <ImportChat />
          </Show>
          <Show when={settings() === "usage"}>
            <Usage />
          </Show>
          <Show when={settings() === "notifications"}>
            <Preference
              label={tr("任务完成提醒")}
              field="notifications"
              note="后台任务完成时显示提醒。Windows 任务栏按未读会话计数，打开对应会话后清除。"
              choices={{
                background: "仅后台时",
                always: "始终提醒",
                off: "关闭",
              }}
            />
          </Show>
          <Show when={settings() === "keyboard"}>
            <KeyboardPage />
          </Show>
          <Show when={settings() === "models"}>
            <Models />
          </Show>
          <Show when={!mobile && settings() === "personalization"}>
            <Personalization />
          </Show>
          <Show when={settings() === "permissions"}>
            <ToolPermissions />
          </Show>
          <Show when={settings() === "memory"}>
            <Memory />
          </Show>
          <Show when={settings() === "remote" && !mobile}>
            <RemoteSettings />
          </Show>
          <Show when={settings() === "agents"}>
            <Agents />
          </Show>
          <Show
            keyed
            when={
              ["skills", "mcp", "hooks", "flows"].includes(settings())
                ? settings()
                : ""
            }
          >
            {(kind) => <Extensions kind={kind} />}
          </Show>
          <Show when={settings() === "archive"}>
            <ArchiveList />
          </Show>
          <Show when={settings() === "general"}>
            <General />
          </Show>
          <Show when={settings() === "appearance"}>
            <Appearance>
              <CodeStyle />
            </Appearance>
          </Show>
          <Show when={settings() === "context"}>
            <ContextSettings />
          </Show>
        </section>
      </main>
    </div>
  );
}
