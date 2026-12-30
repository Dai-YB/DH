import { watchMenu } from "./menuDismiss";
import { createMemo, createSignal, For, Show } from "solid-js";
import {
  api,
  attempt,
  autoDelegate,
  branch,
  cfg,
  chooseModel,
  compactSession,
  copyText,
  current,
  draft,
  edit,
  effort,
  enabled,
  hideSidebar,
  index,
  input,
  leaveFile,
  live,
  mobile,
  model,
  navigate,
  notify,
  page,
  permission,
  permissions,
  pid,
  popup,
  queue,
  roles,
  selected,
  sending,
  setDispatch,
  setDrawer,
  setPermission,
  setPopup,
  setRole,
  setSettings,
  sid,
} from "./state";
import { effortName, efforts } from "./models";
import { showReference } from "./References";
import { setWorkflowDraft, setWorkflowSource } from "./Workflow";
import { stop as stopMember } from "./Todos";
import { hasBrowser, openBrowser, external } from "./browserState";

// One registry for help, completion, keyboard and the send button. Resolve local
// commands before queueing explicit model tasks.
const commands = [
  ["new", "新建聊天，保留历史"],
  ["model", "切换模型", "[供应商/模型或模型 ID]"],
  ["effort", "选择思考强度", "[low | medium | high | xhigh | max | default]"],
  ["permissions", "切换权限", "[read | ask | full]"],
  ["agent", "当前会话调度或下一条角色", "auto · off · main · 角色名"],
  ["grill-me", "逐项澄清需求，确认验收条件", "目标"],
  ["plan", "只读分析，制定执行计划", "目标，或 /grill-me 目标"],
  [
    "swarm",
    "蜂群协作，自动分工并汇总",
    "目标，或 board · tell 编号 内容 · cancel 编号",
  ],
  ["agents", "设置子智能体与角色模型"],
  ["team", "分配协作任务", "[人数或 auto] 目标 [ | 职责名称: 交付内容 …]"],
  ["workflow", "编排工作流", "[任务描述或步骤 JSON 数组]"],
  ["flows", "管理可复用的工作流模板"],
  ["run", "运行工作流", ":模板名 参数、项目相对路径、目录或粘贴内容"],
  ["check", "预览工作流，不执行", "[:模板名 参数、路径或粘贴内容]"],
  ["crew", "查看本轮团队分工、依赖与进度"],
  ["tell", "向本轮成员补充要求", "编号 补充内容"],
  ["cancel", "仅停止一个成员，保留独立任务", "子任务编号"],
  ["review", "准备只读审查，确认后再发送", "[审查要求]"],
  ["recover", "单独恢复中断、失败或未执行的子任务"],
  ["tasks", "查看后台任务"],
  ["stop", "停止当前运行任务"],
  ["pause", "暂停后续排队消息"],
  ["resume", "恢复队列或打开指定会话", "[会话 ID]"],
  ["ref", "引用会话或任务记录", "[ID] [要求]"],
  ["copy", "复制最新完整回复"],
  ["session", "复制会话 ID"],
  ["log", "预览最近的任务日志"],
  ["fork", "从当前聊天创建分支"],
  ["share", "预览分享副本"],
  ["search", "搜索聊天"],
  ["web", "将网页搜索作为下一条请求的工具", "[搜索要求]"],
  ["browser", "在侧栏打开网页", "[网址或 localhost:端口]"],
  ["open", "在外部浏览器打开网址", "[system | edge | chrome] 网址"],
  ["compact", "压缩上下文 · 确认后请求模型"],
  ["context", "上下文压缩设置"],
  ["memory", "查看和编辑全局记忆、项目记忆"],
  ["status", "查看当前会话状态"],
  ["project", "选择项目"],
  ["files", "浏览项目文件"],
  ["theme", "调整工作区字号与配色"],
  ["git", "查看 Git 状态和差异"],
  ["worktree", "管理独立 Git 工作树"],
  ["skills", "管理技能"],
  ["mcp", "管理 MCP 服务"],
  ["hooks", "管理钩子"],
  ["usage", "查看使用统计"],
  ["settings", "打开设置"],
  ["help", "查看命令说明", "[命令名]"],
] as const;
type Name = (typeof commands)[number][0];
const pages: Partial<Record<Name, string>> = {
  agents: "agents",
  flows: "flows",
  context: "context",
  memory: "memory",
  theme: "appearance",
  skills: "skills",
  mcp: "mcp",
  hooks: "hooks",
  usage: "usage",
  settings: "general",
};
const aliases: Record<string, Name> = {
  clear: "new",
  mode: "permissions",
  diff: "git",
  skill: "skills",
  board: "crew",
  grill: "grill-me",
  "run-workflow": "run",
  stats: "usage",
  compress: "compact",
  commands: "help",
  models: "model",
  sessions: "search",
};
const available = commands.filter(
  ([name]) =>
    (hasBrowser || !["browser", "open"].includes(name)) &&
    (!mobile || !["mcp", "hooks", "git", "worktree"].includes(name)),
);
const builtins = available.map(([name, label]) => ({
  name,
  label,
  skill: false,
}));
const shortNames = Object.entries(aliases).flatMap(([name, target]) => {
  const command = builtins.find((c) => c.name === target);
  return command ? [{ ...command, name }] : [];
});
const groups: Record<string, readonly Name[]> = {
  常用: ["new", "model", "effort", "permissions", "search", "compact", "help"],
  协作: [
    "grill-me",
    "plan",
    "swarm",
    "team",
    "review",
    "agent",
    "agents",
    "crew",
    "tell",
    "cancel",
    "recover",
  ],
  工作流: [
    "workflow",
    "run",
    "check",
    "flows",
    "tasks",
    "pause",
    "resume",
    "stop",
  ],
  会话: [
    "status",
    "copy",
    "session",
    "log",
    "fork",
    "share",
    "ref",
    "context",
    "memory",
  ],
  工作区: ["project", "files", "git", "worktree", "web", "browser", "open"],
  设置: ["skills", "mcp", "hooks", "theme", "usage", "settings"],
};
const moduleOf = (name: string) => {
  const target = Object.hasOwn(aliases, name) ? aliases[name] : name;
  return (
    Object.keys(groups).find((g) => groups[g].includes(target as Name)) ??
    "技能"
  );
};
const modules = Object.keys(groups);
const ordered = modules.flatMap((g) =>
  groups[g].flatMap((name) => builtins.filter((row) => row.name === name)),
);
export function commandPrefix(text: string) {
  const match = /^\/(?:[\p{L}\p{N}_.-]{1,64})(?=\s|$)/u.exec(text);
  if (!match) return "";
  const key = match[0].slice(1);
  return builtins.some((x) => x.name === key) ||
    Object.hasOwn(aliases, key) ||
    skillNames().includes(key)
    ? match[0]
    : "";
}
const [topic, setTopic] = createSignal("");
export function validSkillName(name: string) {
  return (
    /^[\p{L}\p{N}_.-]{1,64}$/u.test(name) &&
    !commands.some(([n]) => n === name.toLowerCase()) &&
    !Object.hasOwn(aliases, name.toLowerCase())
  );
}
export const skillNames = () =>
  cfg.extensions
    .filter(
      (e) =>
        e.kind === "skill" &&
        e.enabled &&
        (!e.project || e.project === pid()) &&
        validSkillName(e.name),
    )
    .map((e) => e.name);
export function CommandHelp() {
  const [filter, change] = createSignal(topic());
  const [group, setGroup] = createSignal("全部");
  const shown = createMemo(() => {
    const q = filter().trim().replace(/^\//, "").toLowerCase();
    const names = groups[group()];
    const rows = names
      ? available
          .filter(([name]) => names.includes(name))
          .sort(([a], [b]) => names.indexOf(a) - names.indexOf(b))
      : available;
    return rows.filter(
      ([name, label]) =>
        name.includes(q) ||
        label.toLowerCase().includes(q) ||
        (Object.hasOwn(aliases, q) && aliases[q] === name),
    );
  });
  return (
    <>
      <h2>快捷命令</h2>
      <input
        aria-label="筛选命令"
        placeholder="搜索命令或功能"
        value={filter()}
        onInput={(e) => {
          change(e.currentTarget.value);
          setGroup("全部");
        }}
      />
      <div class="command-filters">
        <For each={["全部", ...Object.keys(groups)]}>
          {(key) => (
            <button
              aria-pressed={group() === key}
              onClick={() => setGroup(key)}
            >
              {key}
            </button>
          )}
        </For>
        <small>点击填入 · Tab 补全</small>
      </div>
      <div class="command-list">
        <For each={shown()} fallback={<p>没有匹配的命令</p>}>
          {(row) => (
            <button
              onClick={() => {
                setPopup("");
                input("/" + row[0] + (row[2] || draft() ? " " : "") + draft());
                document.getElementById("prompt")?.focus();
              }}
            >
              <strong>/{row[0]}</strong>
              <span>{row[1]}</span>
              <Show when={row[2]}>
                <small>{row[2]}</small>
              </Show>
            </button>
          )}
        </For>
      </div>
    </>
  );
}
export function slashMenu(
  visible: () => string,
  replace: (start: number, end: number, prefix: string) => boolean,
) {
  const [caret, move] = createSignal<number>();
  const token = createMemo(() => {
    if (edit()) return;
    const value = visible(),
      end = caret() ?? value.length;
    if (
      end < 1 ||
      end > value.length ||
      (end < value.length && !/\s/.test(value[end]))
    )
      return;
    // Inspect only the word at the caret, never folded attachments, URLs or path separators.
    const left = Math.max(0, end - 80);
    const start = left + value.slice(left, end).lastIndexOf("/");
    if (
      start < left ||
      end - start > 80 ||
      (start && !/\s/.test(value[start - 1]))
    )
      return;
    const word = value.slice(start + 1, end);
    if (/\s/.test(word)) return;
    return {
      start,
      end,
      q: word.toLowerCase(),
      inline: start > 0 || end < value.length || value !== draft(),
    };
  });
  const [hidden, hide] = createSignal(false),
    [cursor, select] = createSignal(0);
  const reset = (at?: number) => {
    move(at);
    hide(false);
    select(0);
  };
  const skills = createMemo(() =>
    skillNames().map((name) => ({
      name,
      label: "技能 · 填入后再发送",
      skill: true,
    })),
  );
  const items = createMemo(() => {
    const word = token();
    if (!word) return [];
    const { q } = word;
    return [
      ...ordered,
      ...skills(),
      ...shortNames.filter(
        (c) =>
          q &&
          c.name.startsWith(q) &&
          (c.name === q || !aliases[c.name].startsWith(q)),
      ),
    ]
      .filter((c) => c.name.toLowerCase().startsWith(q) || c.label.includes(q))
      .sort((a, b) => Number(b.name === q) - Number(a.name === q));
  });
  const section = (name: string) => moduleOf(name);
  const open = () => !hidden() && !popup() && !!items().length;
  let executing = false;
  async function execute(name: Name, arg = "", retain = false) {
    if (executing || sending() || edit()) return;
    executing = true;
    try {
      const s = current(),
        source = sid(),
        original = draft();
      const unchanged = () => source === sid() && draft() === original;
      const clear = () => {
        if (!unchanged()) return false;
        if (!retain) input("");
        reset();
        if (retain) hide(true);
        return true;
      };
      const def = available.find((row) => row[0] === name);
      if (!def) return notify("当前设备不支持此命令");
      if (arg && !def[2])
        return notify(`/${name} 不接受参数，输入 /help ${name} 查看用法`);
      if (
        [
          "recover",
          "stop",
          "pause",
          "resume",
          "copy",
          "fork",
          "share",
          "log",
          "compact",
          "session",
        ].includes(name) &&
        !s &&
        !(name === "resume" && arg)
      )
        return notify("请先打开一条聊天");
      const settings = pages[name];
      if (settings) {
        if ((await leaveFile()) && clear()) {
          hideSidebar();
          setDrawer("");
          setSettings(settings);
        }
        return;
      }
      switch (name) {
        case "help":
          setTopic(arg.replace(/^\//, ""));
          if (clear()) setPopup("commands");
          return;
        case "new":
          if (clear()) await navigate(undefined, pid());
          return;
        case "ref":
          showReference();
          return;
        case "log":
          if (clear()) showReference({ sid: source, latest: true });
          return;
        case "model": {
          if (!arg || arg === "list") {
            if (clear()) {
              setPopup("model-list");
            }
            return;
          }
          const matches = cfg.models.filter(
            (m) =>
              enabled(m) && [m.model, `${m.name}/${m.model}`].includes(arg),
          );
          if (matches.length !== 1)
            return notify(
              matches.length
                ? "模型重名，请指定供应商/模型"
                : "未找到已启用的模型",
            );
          if (clear()) chooseModel(matches[0].id);
          return;
        }
        case "effort": {
          const m = selected();
          if (!m) return notify("请先选择模型");
          if (!arg || arg === "list") {
            if (clear()) {
              setPopup("models");
            }
            return;
          }
          const level = arg.toLowerCase();
          if (level !== "default" && !efforts(m.protocol).includes(level))
            return notify(
              "支持 " + efforts(m.protocol).join("、") + "、default",
            );
          if (clear()) chooseModel(model(), level === "default" ? null : level);
          return;
        }
        case "permissions":
          if (!arg) {
            if (clear()) {
              setPopup("permission");
            }
            return;
          }
          if (arg !== "read" && arg !== "ask" && arg !== "full")
            return notify("请选择 read、ask 或 full");
          if (clear()) {
            if (arg === "full") setPopup("full-access");
            else setPermission(arg);
          }
          return;
        case "agent":
        case "review": {
          if (!cfg.delegates) return notify("请先在 /agents 中启用子智能体");
          if (name === "review") {
            if (clear()) {
              setRole("reviewer");
              input(arg);
              document.getElementById("prompt")?.focus();
            }
            return;
          }
          if (!arg) {
            if (clear()) {
              setPopup("roles");
            }
            return;
          }
          if (arg === "off" || arg === "auto")
            await setDispatch(arg === "auto");
          else if (arg === "main" || Object.hasOwn(roles, arg))
            setRole(arg === "main" ? "" : arg);
          else return notify("未知角色，输入 /help agent 查看用法");
          break;
        }
        case "swarm":
        case "grill-me":
        case "plan":
          if (clear()) input("/" + name + " ");
          return;
        case "team":
          if (clear()) input("/team auto ");
          return;
        case "check":
        case "run":
        case "workflow":
          if (clear()) {
            if (name === "workflow") setWorkflowDraft(arg);
            else setWorkflowSource(arg);
            setPopup("workflow");
          }
          return;
        case "tell": {
          const first = arg.trim().split(/\s+/)[0];
          const message = arg.trim().slice(first.length).trim();
          const t = page.todos?.find(
            (t) =>
              t.role &&
              String(t.id) === first &&
              ["running", "pending"].includes(t.status),
          );
          if (!t || !message)
            return notify("用法：/tell 成员编号 补充要求。用 /crew 查看编号");
          await api("member_brief", {
            sid: source,
            job: t.job,
            idx: t.id,
            message,
          });
          if (clear()) notify(`已投递给成员 #${first}，将在下次请求时处理`);
          return;
        }
        case "cancel": {
          const member = page.todos?.find(
            (t) =>
              t.role &&
              String(t.id) === arg &&
              (t.status === "pending" || t.status === "running"),
          );
          if (!member) return notify("请用 /crew 查看待执行或运行中的成员编号");
          if (clear()) await stopMember(member);
          return;
        }
        case "crew":
          if (!page.todos?.some((t) => t.role))
            return notify("本轮暂无协作成员");
          if (clear()) setPopup("todos");
          return;
        case "files":
        case "git":
        case "worktree":
          if (!pid()) return notify("请先用 /project 选择项目");
          if ((await leaveFile()) && clear()) {
            hideSidebar();
            setDrawer(name === "worktree" ? "git" : name);
          }
          return;
        case "copy": {
          const reply = await api<string>("latest_reply", { sid: source });
          if (unchanged()) await copyText(reply);
          break;
        }
        case "session":
          await copyText(source);
          break;
        case "compact":
          if (!(await compactSession(source))) return;
          break;
        case "stop": {
          const running = live.running || s?.job;
          if (!running) return notify("没有正在运行的任务");
          await api("stop", { sid: source, running });
          break;
        }
        case "pause":
        case "resume": {
          if (arg) {
            const match = index.sessions.find(
              (x) => x.id === arg && !x.archived,
            );
            if (!match) return notify("会话不存在或已归档");
            if (clear()) await navigate(match);
            return;
          }
          if (!!s?.paused === (name === "pause"))
            return notify(s?.paused ? "队列已暂停" : "队列未暂停");
          await queue(name);
          break;
        }
        case "status":
          notify(
            [
              selected()?.model || "未选择模型",
              effortName[effort()],
              permissions[permission()],
              cfg.delegates && autoDelegate()
                ? cfg.prefs.smart_teams
                  ? "按需调度"
                  : "手动组队"
                : "仅主模型",
              live.phase || (s?.paused ? "队列已暂停" : "空闲"),
              `待发 ${s?.pending || 0}`,
            ].join(" · "),
          );
          break;
        case "fork":
          if (s?.running || s?.pending) return notify("请先结束任务并处理队列");
          if (clear()) await branch(s!);
          return;
        case "browser":
          if (await openBrowser(arg)) clear();
          return;
        case "open": {
          const match = /^(?:(system|edge|chrome)\s+)?(.+)$/.exec(arg.trim());
          if (!match)
            return notify("用法：/open [system | edge | chrome] 网址");
          if (await external(match[2], match[1] || "system")) clear();
          return;
        }
        case "web":
          if (!arg.trim()) return notify("请输入网页搜索要求");
          if (clear()) input(`请先使用 web_search 工具搜索网页：${arg.trim()}`);
          return;
        case "recover":
        case "project":
        case "search":
        case "tasks":
        case "share":
          if (clear()) setPopup(name === "project" ? "projects" : name);
          return;
      }
      clear();
    } finally {
      executing = false;
    }
  }
  function runExact() {
    if (edit() || !draft().trimStart().startsWith("/")) return false;
    const match = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(draft().trim());
    if (!match) {
      if (draft().trim() === "/") {
        attempt(execute("help"));
        return true;
      }
      return false;
    }
    const [, raw, arg = ""] = match,
      name = raw.toLowerCase();
    if (name === "team" && arg === "auto") {
      notify("请在 /team auto 后输入任务");
      return true;
    }
    if (!arg && skillNames().includes(raw)) {
      input("/" + raw + " ");
      document.getElementById("prompt")?.focus();
      return true;
    }
    if (name === "grill" && arg === "me") {
      attempt(execute("grill-me"));
      return true;
    }
    if (name === "swarm" && arg) {
      const local = /^(board|status|tell|cancel)(?:\s+([\s\S]*))?$/i.exec(arg);
      if (local) {
        const sub = local[1].toLowerCase();
        attempt(
          execute(
            sub === "tell" || sub === "cancel" ? sub : "crew",
            local[2] || "",
          ),
        );
        return true;
      }
    }
    if (
      arg &&
      [
        "team",
        "swarm",
        "run",
        "run-workflow",
        "grill-me",
        "grill",
        "plan",
      ].includes(name)
    ) {
      if (
        !draft().startsWith("/" + name + " ") &&
        !draft().startsWith("/" + name + "\n")
      ) {
        notify(`请以 /${name} 开头，后接空格或换行`);
        return true;
      }
      const team = name === "team" || name === "swarm";
      if (
        (team && !autoDelegate()) ||
        ((team || name === "run" || name === "run-workflow") && !cfg.delegates)
      ) {
        notify("调度已关闭，请检查 /agents 和 /agent auto");
        return true;
      }
      return false;
    }
    if (name === "workflow" && (arg.startsWith("[") || arg.startsWith("@"))) {
      if (!draft().startsWith("/workflow ")) {
        notify("步骤数组请使用 /workflow 后跟空格和 JSON");
        return true;
      }
      return false;
    }
    const cmd =
      available.find(([n]) => n === name)?.[0] ||
      (Object.hasOwn(aliases, name) ? aliases[name] : undefined);
    if (cmd) attempt(execute(cmd, arg));
    else if (skillNames().includes(raw)) return false;
    else notify("没有这个命令或技能，请输入 /help 查看。未发送给模型。");
    return true;
  }
  function pick(i: number, complete = false) {
    const item = items()[i];
    const word = token();
    if (!item || !word) return;
    if (word.inline) {
      const name = Object.hasOwn(aliases, item.name)
        ? aliases[item.name]
        : (item.name as Name);
      // The agent and skill parsers expect a leading command. Keep the entire
      // task and wait for an explicit send. Local UI actions keep the draft.
      const task =
        complete ||
        item.skill ||
        [
          "team",
          "swarm",
          "plan",
          "grill-me",
          "review",
          "workflow",
          "run",
          "check",
          "web",
          "ref",
          "tell",
          "cancel",
          "open",
        ].includes(name);
      const prefix = task
        ? name === "team"
          ? "/team auto "
          : "/" + item.name + " "
        : "";
      if (!replace(word.start, word.end, prefix)) return;
      hide(true);
      if (!task) attempt(execute(name, "", true));
      return;
    }
    if (item.skill || complete) {
      input("/" + item.name + (item.skill ? " " : ""));
      reset();
      document.getElementById("prompt")?.focus();
    } else
      attempt(
        execute(
          Object.hasOwn(aliases, item.name)
            ? aliases[item.name]
            : (item.name as Name),
        ),
      );
  }
  function keydown(e: KeyboardEvent) {
    if (
      !open() ||
      e.shiftKey ||
      e.altKey ||
      !["Escape", "ArrowUp", "ArrowDown", "Enter", "Tab"].includes(e.key)
    )
      return false;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") hide(true);
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      select(
        (cursor() + (e.key === "ArrowUp" ? -1 : 1) + items().length) %
          items().length,
      );
      document
        .querySelector(".slash-menu .active")
        ?.scrollIntoView({ block: "nearest" });
    } else if (!e.repeat) {
      const word = token();
      if (e.key === "Enter" && word && !word.q && !cursor()) {
        if (!word.inline || replace(word.start, word.end, ""))
          attempt(execute("help", "", word.inline));
      } else pick(cursor(), e.key === "Tab");
    }
    return true;
  }
  function Panel() {
    return (
      <Show when={open()}>
        <div
          class="popover slash-menu"
          ref={(menu) =>
            watchMenu(
              (node) => node.id === "prompt" || menu.contains(node),
              () => hide(true),
              false,
            )
          }
          aria-label="快捷命令"
          onMouseDown={(e) => e.preventDefault()}
        >
          <For each={items()}>
            {(row, i) => (
              <>
                <Show
                  when={
                    i() === 0 ||
                    section(items()[i() - 1]?.name) !== section(row.name)
                  }
                >
                  <div class="slash-section">{section(row.name)}</div>
                </Show>
                <button
                  classList={{ active: cursor() === i() }}
                  onClick={() => pick(i())}
                >
                  <span>/{row.name}</span>
                  <small>{row.label}</small>
                </button>
              </>
            )}
          </For>
        </div>
      </Show>
    );
  }
  return {
    Panel,
    reset,
    runExact,
    keydown,
    items,
    hide: () => hide(true),
    selection(box: HTMLTextAreaElement) {
      if (box.selectionStart !== box.selectionEnd) return hide(true);
      if (box.selectionStart !== (caret() ?? visible().length))
        reset(box.selectionStart);
    },
  };
}
