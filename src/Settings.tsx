import { tr } from "./locale";
import { ArchiveList } from "./ArchiveList";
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
import { Row, saveControl } from "./SettingRow";
import { StorageSettings } from "./StorageSettings";
import { Models } from "./Providers";
import { modelLabel } from "./models";
const requestSearch =
  "请求模板 默认请求模板 模板库 高级 UA User-Agent 请求头 Codex Claude Gemini 自定义 Request profiles Advanced headers";
const notificationSearch = "通知 任务完成提醒 后台提醒 notifications";
const fontSearch = "界面字体 内容字体 等宽字体 界面字号 内容字号 代码字号 高级 字体 字号 interface content monospace font size typography";
const storageSearch =
  "本地存储 管理 会话轨迹 轨迹目录 预览轨迹 日志目录 缓存目录 复制路径 引用到输入框 当日日志 清理缓存 JSONL local storage chat trace preview rollout log cache export copy path";
const sshSearch =
  "SSH OpenSSH 远程项目 远程工作区 主机 测试连接 remote workspace host remote project";
const hostSearch =
  "控制此电脑 允许智能体请求操作内置网页 允许智能体请求操作窗口 内置浏览器 截图 点击 填写 滚动 窗口控制 电脑操作 网页操作 控制窗口 browser computer window this computer";
const desktopSearch = "控制其他设备 远程桌面 other devices remote desktop";
const agentAdvanced =
  "高级选项 让主模型规划分工 为编程子任务创建独立工作树 Git worktree plan roles";
const agentRoles = "角色模型 领域专家 写作 资料调研 方案策划 role models";
const match = (text: string, term: string) => {
  const haystack = text.toLowerCase();
  return term
    .toLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
};
const mainPages = [
  [
    "general",
    "常规",
    Settings2,
    "发送消息 任务运行中 队列 排队发送 直接发送 发送快捷键 应用语言 回复语言 启动界面 聊天 网络代理 断线重试次数 重连 自动归档不活跃的聊天 language shortcut queue send startup proxy retries reconnect archive " +
      notificationSearch +
      " " +
      (!mobile
        ? "项目外聊天文件夹 默认输出目录 保存位置 standalone folder "
        : "") +
      (platform.os === "windows"
        ? "登录时启动 开机 默认文件打开位置 文件资源管理器 记事本 程序目录 会话与设置目录 app folder settings folder " +
          storageSearch
        : ""),
  ],
  [
    "appearance",
    "外观",
    Palette,
    fontSearch +
      " 主题 深色 浅色 代码 行号 换行 高对比度 颜色 强调色 背景 前景 动态效果 全宽 半透明 侧边栏 拼写检查 指针 appearance theme dark light contrast code",
  ],
  [
    "keyboard",
    "键盘快捷键",
    Keyboard,
    "快捷键 键盘 命令 换行 keyboard shortcuts",
  ],
  ["archive", "已归档的聊天", Archive, "恢复"],
  ["import", "导入", Upload, "导入聊天 JSON Claude Code Codex"],
  [
    "usage",
    "使用统计",
    ChartNoAxesCombined,
    "用量 Token 趋势 模型 活动 usage",
  ],
  [
    "models",
    "模型设置",
    Cpu,
    "服务商 模型与 API 地址 Key 供应商 思考强度 流式输出 测试连接 测试工具 上下文窗口 最大输出 Magpie provider streaming reasoning effort " +
      requestSearch,
  ],
  [
    "remote",
    "连接",
    Server,
    sshSearch +
      (platform.os === "windows" ? " " + hostSearch + " " + desktopSearch : ""),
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
    "新聊天默认权限 只读 按需确认 完全访问 文件写入 permissions read only ask first full access " +
      (!mobile
        ? "本地语言服务 智能体仅限项目文件 language servers LSP files only "
        : "") +
      (platform.os === "windows" ? "Windows 系统沙箱 PowerShell sandbox" : ""),
  ],
  ["memory", "记忆", FileText, "全局记忆 项目记忆 Markdown memory"],
  [
    "agents",
    "子智能体",
    Bot,
    "启用子智能体与工作流 调度 按任务自动组队 协作 subagents team " +
      agentAdvanced +
      " " +
      agentRoles,
  ],
  [
    "context",
    "上下文压缩",
    Layers,
    "自动压缩上下文 手动压缩 摘要 触发阈值 token compact threshold",
  ],
  ["skills", "Skills · 技能", FileText, ""],
  ["flows", "工作流模板", Workflow, "复用 流程 参数 /run /check"],
  ["mcp", "MCP 服务", Unplug, ""],
  ["hooks", "Hooks · 钩子", Workflow, ""],
] as const;
function update(patch: Partial<Config>) {
  return save(() => ({ ...patch, routes: { ...cfg.routes, ...patch.routes } }));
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
            const delegates = e.currentTarget.checked;
            saveControl(
              e.currentTarget,
              update({ delegates }).then(() => {
                if (!delegates) setRole("");
              }),
              () => cfg.delegates,
            );
          }}
        />
      </Row>
      <Show when={cfg.delegates}>
        <SwitchRow
          field="smart_teams"
          label={tr("按任务自动组队")}
          note={tr(
            "小改直接处理，跨模块任务按依赖分工。关闭后可用 /team 组队。",
          )}
        />
      </Show>
      <Show when={!mobile || cfg.delegates}>
        <details data-setting="agent-advanced">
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
      <details data-setting="agent-roles">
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
                  saveControl(
                    e.currentTarget,
                    update({ routes: { [r]: e.currentTarget.value } }),
                    () => cfg.routes[r] || "",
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
    const original = editing();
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
        cfg.extensions.some(
          (x) =>
            x.id !== e.id &&
            x.kind === "skill" &&
            x.name.toLowerCase() === e.name.toLowerCase(),
        )
      )
        return notify("同名技能已存在，请更换名称");
    }
    // Resolve the list after earlier configuration changes have committed.
    await save(() => {
      const extensions = cfg.extensions.slice();
      const at = extensions.findIndex((x) => x.id === e.id);
      if (remove) {
        if (at >= 0) extensions.splice(at, 1);
      } else if (at < 0) extensions.push(e);
      else extensions[at] = e;
      return { extensions };
    });
    if (editing() !== original) return;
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
          ? tr(
              "使用 stdio 启动本机 MCP 服务。完全访问时智能体可直接调用，「按需确认」模式下逐次确认。",
            )
          : tr(
              "在本地项目的工具执行前后运行命令。完全访问时直接执行，「按需确认」模式下逐次确认。",
            );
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
                    aria-label={e.name}
                    onChange={(event) =>
                      saveControl(
                        event.currentTarget,
                        apply({ ...e, enabled: event.currentTarget.checked }),
                        () =>
                          !!cfg.extensions.find((x) => x.id === e.id)?.enabled,
                      )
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
          saveControl(
            e.currentTarget,
            savePreferences({ [p.field]: e.currentTarget.checked }),
            () => cfg.prefs[p.field],
          )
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
          saveControl(
            e.currentTarget,
            savePreferences({
              [p.field]: p.field === "archive_days" ? Number(v) : v,
            }),
            () => String(cfg.prefs[p.field]),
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
        note={tr(
          "不改变当前任务或队列。重新打开已有聊天时，完全访问需重新开启。",
        )}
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
            label={tr("Windows 系统沙箱")}
            note={tr(
              "仅用于 Windows 本地任务。PowerShell 在无网络的临时副本中运行，改动不回写。内置写入仍可修改原文件。",
            )}
          />
        </Show>
        <SwitchRow
          field="language_servers"
          label={tr("本地语言服务")}
          note={tr(
            cfg.prefs.files_only || cfg.prefs.sandbox
              ? "当前受工具权限限制，智能体无法启动语言服务。"
              : "仅在受信任的本地项目启用。智能体可按需启动已安装的语言服务器，只读任务不可用。",
          )}
        />
        <SwitchRow
          field="files_only"
          label={tr("智能体仅限项目文件")}
          note={tr(
            "关闭智能体命令、联网搜索、Git、MCP、钩子和电脑操作。文件写入仍遵循权限，不限制手动操作。",
          )}
        />
      </Show>
    </>
  );
}
function General() {
  const outputPath = () =>
    displayPath(
      cfg.prefs.standalone_folder || platform.output_dir || tr("默认输出目录"),
    );
  async function folder(clear: boolean) {
    if (
      clear &&
      !(await ask(
        tr("恢复默认目录？"),
        tr("原目录中的文件会保留。恢复后，旧聊天将无法再访问原授权目录。"),
        tr("恢复默认"),
      ))
    )
      return;
    if (
      !clear &&
      !(await ask(
        "为新聊天授权文件夹？",
        "新建的独立聊天可读取所选文件夹，写入仍按聊天权限确认。请选择专用目录。" +
          (cfg.prefs.standalone_folder
            ? "更改后旧聊天将无法再访问原授权目录，已有文件不会移动。"
            : ""),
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
            : tr("Shift + Enter 始终换行。")
        }
      >
        <Show when={!mobile} fallback={<span>{modifier} + Enter</span>}>
          <select
            aria-label={tr("发送快捷键")}
            value={cfg.shortcut}
            onChange={(e) =>
              saveControl(
                e.currentTarget,
                savePreferences({ shortcut: e.currentTarget.value }),
                () => String(cfg.shortcut),
              )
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
            saveControl(
              e.currentTarget,
              savePreferences({
                delivery: e.currentTarget.value as Preferences["delivery"],
              }),
              () => cfg.prefs.delivery,
            )
          }
        >
          <option value="queue">{tr("排队发送")}</option>
          <option value="now">{tr("直接发送")}</option>
        </select>
      </Row>
      <h2 class="pref-heading">{tr("常规")}</h2>
      <Preference
        label={tr("任务完成提醒")}
        field="notifications"
        choices={{ background: "仅后台时", always: "始终提醒", off: "关闭" }}
      />
      <Show when={!mobile}>
        <Row label={tr("项目外聊天文件夹")} note={outputPath()}>
          <Show when={platform.os === "windows"}>
            <button
              title={tr("打开保存位置")}
              aria-label={tr("打开保存位置")}
              onClick={() =>
                attempt(api("desktop_settings", { action: "outputs" }))
              }
            >
              <Folder />
            </button>
          </Show>
          <button class="pill" onClick={() => attempt(folder(false))}>
            {tr("更改")}
          </button>
          <Show when={cfg.prefs.standalone_folder}>
            <button class="pill" onClick={() => attempt(folder(true))}>
              {tr("恢复默认")}
            </button>
          </Show>
        </Row>
      </Show>
      <Show when={platform.os === "windows"}>
        <StorageSettings />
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
            saveControl(
              e.currentTarget,
              savePreferences({ language: e.currentTarget.value }),
              () => String(cfg.prefs.language),
            )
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
            saveControl(
              e.currentTarget,
              savePreferences({
                restore_chat: e.currentTarget.value === "last",
              }),
              () => (cfg.prefs.restore_chat ? "last" : "new"),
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
        <kbd>
          {mobile || cfg.shortcut === "ctrl" ? `${modifier} + ` : ""}Enter
        </kbd>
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
            saveControl(
              e.currentTarget,
              savePreferences({ code_theme: e.currentTarget.value }),
              () => String(cfg.prefs.code_theme),
            )
          }
        >
          <option value="auto">跟随界面</option>
          <option value="light">{tr("浅色")}</option>
          <option value="dark">{tr("深色")}</option>
        </select>
      </Row>
      <Row label={tr("等宽字体")} note="未安装所选字体时使用系统等宽字体。">
        <select
          aria-label={tr("等宽字体")}
          value={cfg.prefs.code_font}
          onChange={(e) =>
            saveControl(
              e.currentTarget,
              savePreferences({ code_font: e.currentTarget.value }),
              () => String(cfg.prefs.code_font),
            )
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
            saveControl(
              e.currentTarget,
              savePreferences({ code_size: +e.currentTarget.value }),
              () => String(cfg.prefs.code_size),
            )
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
            saveControl(
              e.currentTarget,
              savePreferences({ threshold: +e.currentTarget.value }),
              () => String(cfg.prefs.threshold),
              () => !cfg.prefs.auto_compact,
            )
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
  const results = createMemo(() => {
    const term = filter().trim().toLowerCase();
    const hits = pages.filter(([id, label, , keywords]) =>
      match([id, label, tr(label), keywords].join(" "), term),
    );
    if (!term) return hits;
    const rank = ([id, label]: (typeof pages)[number]) =>
      [id, label, tr(label)].some((v) => v.toLowerCase() === term)
        ? 0
        : [label, tr(label)].some((v) => v.toLowerCase().includes(term))
          ? 1
          : 2;
    return hits.sort((a, b) => rank(a) - rank(b));
  });
  async function pick(id: string) {
    const term = filter().trim();
    if (id !== settings()) {
      if (!(await leaveFile())) return;
      setSettings(id);
    } else panel.scrollTop = 0;
    if (!term || compactLayout()) return;
    requestAnimationFrame(() => {
      if (!panel.isConnected || settings() !== id || filter().trim() !== term)
        return;
      let target: HTMLElement | null = null;
      if (id === "models" && match(requestSearch, term)) {
        panel
          .querySelector<HTMLButtonElement>("button.model-advanced")
          ?.click();
        return;
      }
      if (id === "general" && match(notificationSearch, term)) {
        target = panel.querySelector('[aria-label="' + tr("任务完成提醒") + '"]');
      } else if (id === "general" && match(storageSearch, term)) {
        target = panel.querySelector(".storage-manage");
        if (target?.getAttribute("aria-expanded") === "false") target.click();
      } else if (id === "remote") {
        const tab =
          term !== "连接" && match(sshSearch, term)
            ? "ssh"
            : match(desktopSearch, term)
              ? "connect"
              : "host";
        panel
          .querySelector<HTMLButtonElement>('[data-connection="' + tab + '"]')
          ?.click();
      } else if (id === "agents") {
        const key = match(agentAdvanced, term)
          ? "agent-advanced"
          : match(agentRoles, term)
            ? "agent-roles"
            : "";
        const details = panel.querySelector<HTMLDetailsElement>(
          '[data-setting="' + key + '"]',
        );
        if (details) {
          details.open = true;
          target = details;
        }
      }
      target ??=
        [...panel.querySelectorAll<HTMLElement>(".setting-row")].find((row) =>
          match(row.querySelector("strong")?.textContent || "", term),
        ) || null;
      if (id === "appearance") {
        const advanced = panel.querySelector<HTMLDetailsElement>(".appearance-advanced");
        if (advanced && (advanced.contains(target) || match(fontSearch, term))) {
          advanced.open = true;
          target ??= advanced.querySelector("summary");
        }
      }
      target?.scrollIntoView({ block: "center" });
    });
  }
  createEffect(() => {
    settings();
    panel.scrollTop = 0;
  });
  return (
    <div class="settings-view">
      <aside
        aria-label={tr("设置导航")}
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
