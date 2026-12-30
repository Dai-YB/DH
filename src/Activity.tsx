import { watchMenu } from "./menuDismiss";
import { language, tr } from "./locale";
import "./agentActivity.css";
import { bindWrittenFile, bindArtifact, commandOutput } from "./links";
import { ActionMenu } from "./ActionMenu";
import {
  artifact,
  canReveal,
  locateOutput,
  onThisComputer,
  openPreview,
  previewable,
} from "./artifacts";
import { Markdown } from "./Markdown";
import { hasBrowser, openBrowser, external } from "./browserState";
import { MessageParts } from "./MessageParts";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import {
  ChevronRight,
  ChevronDown,
  Globe,
  FolderOpen,
  Save,
  CodeXml,
  Image as ImageIcon,
  CircleAlert,
  Copy,
  Ellipsis,
  FileCode2,
  GitBranch,
  Pencil,
  Search,
  SquareTerminal,
  Wrench,
  Sparkles,
  MessageCircle,
  UsersRound,
  Check,
} from "lucide-solid";
import {
  api,
  sid,
  attempt,
  branch,
  copyText,
  current,
  edit,
  live,
  sending,
  pid,
  showWrittenFile,
  type Item,
} from "./state";

interface Turn {
  items: Item[];
  final?: Item;
  elapsed?: number;
}
// Keep the first row stable while tool calls arrive. A history window may start mid-turn.
export function activities(items: Item[]) {
  const groups = new Map<number, Turn>();
  let group: Turn | undefined, prompt: Item | undefined;
  for (const item of items) {
    if (item.kind === "user") {
      prompt = item;
      group = undefined;
      continue;
    }
    if (group && group.items[0].job !== item.job) group = undefined;
    if (item.kind === "tool" && item.activity?.name === "todo_write") continue;
    const step = item.kind === "tool" || item.kind === "progress";
    // Request metadata alone is not work the user can inspect.
    if (!item.activity?.summary?.trim()) {
      if (!step && !group) continue;
      if (
        item.kind === "progress" &&
        (item.parts ?? 1) === 1 &&
        !item.body.trim()
      )
        continue;
    }
    if (!group) {
      group = { items: [] };
      groups.set(item.id, group);
    }
    group.items.push(item);
    if (!step) {
      group.final = item;
      group.elapsed = item.activity?.elapsed;
      if (
        group.elapsed == null &&
        prompt?.job &&
        prompt.job === item.job &&
        item.time >= prompt.time
      )
        group.elapsed = (item.time - prompt.time) * 1000;
      prompt = group = undefined;
    }
  }
  return groups;
}
function duration(ms: number) {
  const en = language() === "en";
  if (ms < 1000) return en ? "<1s" : "不到 1 秒";
  const seconds = Math.floor(ms / 1000);
  return [
    Math.floor(seconds / 3600),
    Math.floor(seconds / 60) % 60,
    seconds % 60,
  ]
    .map((n, i) =>
      n ? `${n}${(en ? ["h", "m", "s"] : [" 小时", " 分", " 秒"])[i]}` : "",
    )
    .filter(Boolean)
    .join(" ");
}
const names: Record<string, string> = {
  code_search: "已搜索代码",
  code_intel: "已查询语言服务",
  team: "已同步团队任务与消息",
  team_read: "已查阅子任务工作树",
  list_files: "已查阅",
  read_workflow: "已查阅步骤原文",
  read_file: "已读取",
  read_lines: "已按行读取",
  edit_file: "已局部编辑",
  write_file: "已编辑",
  save_artifact: "已生成文件",
  shell: "已执行命令",
  git: "已查看 Git",
  delegate: "已委派子任务",
  workflow: "已运行工作流",
  mcp: "已调用 MCP",
  web_search: "已搜索网页",
  web_fetch: "已读取网页正文",
  browser: "已操作网页",
  ask: "已向你提问",
  goal: "已更新本轮目标",
  computer: "已操作授权窗口",
};
function summary(items: Item[]) {
  let reads = 0,
    web = 0,
    team = 0,
    commands = 0,
    errors = 0,
    other = 0;
  const paths = new Set<string>();
  for (const item of items) {
    const a = item.activity;
    if (item.kind !== "tool") continue;
    const kind = category(item);
    if (failed(item)) errors++;
    else if (kind === "read") reads++;
    else if (kind === "web") web++;
    else if (kind === "team") team++;
    else if (kind === "command") commands++;
    else if (
      a?.path &&
      ["write_file", "edit_file", "save_artifact"].includes(a.name || "")
    )
      paths.add(a.path);
    else other++;
  }
  const en = language() === "en";
  return [
    reads && (en ? `Reviewed ${reads}` : `查阅 ${reads} 项`),
    web && (en ? "Web lookups: " + web : "网页查阅 " + web + " 次"),
    team && (en ? "Team updates: " + team : "协作更新 " + team + " 条"),
    commands && (en ? `Commands run: ${commands}` : `执行 ${commands} 个命令`),
    paths.size &&
      (en ? `Files changed: ${paths.size}` : `修改 ${paths.size} 个文件`),
    other && (en ? `Other actions: ${other}` : `${other} 项活动`),
    errors && (en ? `Failed: ${errors}` : `${errors} 项失败`),
  ]
    .filter(Boolean)
    .join(en ? ", " : "，");
}
function FileMark(p: { path: string }) {
  const kind = p.path.split(".").at(-1)?.toLowerCase() || "";
  const icons: Record<string, [string, string]> = {
    ts: ["TS", "#297cc1"],
    tsx: ["⚛", "#1688b6"],
    jsx: ["⚛", "#1688b6"],
    rs: ["RS", "#d26d42"],
    js: ["JS", "#946510"],
    css: ["#", "#8a65c8"],
    py: ["Py", "#4573ab"],
    html: ["<>", "#cf602d"],
    svg: ["SVG", "#9a720d"],
    md: ["M↓", "#77809c"],
    json: ["{}", "#9c7b2d"],
  };
  const symbol = Object.hasOwn(icons, kind) ? icons[kind] : undefined;
  return symbol ? (
    <span
      aria-hidden="true"
      class="file-mark"
      data-ext={kind}
      style={{ color: symbol[1] }}
    >
      {symbol[0]}
    </span>
  ) : (
    <FileCode2 class="file-symbol" />
  );
}
type SearchHit = { title: string; url: string; snippet: string };
function ToolRow(p: { item: Item & { deferred?: boolean } }) {
  const [expanded, setExpanded] = createSignal(false);
  const m = p.item,
    a = m.activity,
    owner = sid();
  const [preview, setPreview] = createSignal<string>(),
    [full, setFull] = createSignal<string | SearchHit[]>(),
    [retry, setRetry] = createSignal(false),
    [reading, setReading] = createSignal(false);
  const output = () => {
    const value = full();
    return typeof value === "string" ? value : (preview() ?? m.body);
  };
  async function load(action: "preview" | "full" | "copy") {
    if (reading() || owner !== sid()) return;
    setReading(true);
    if (action !== "copy") setRetry(false);
    try {
      const row = { sid: owner, id: m.id };
      if (action === "copy") {
        const value =
          typeof full() === "string" || (!m.deferred && !a?.more)
            ? output()
            : await api<string>("tool_output", row);
        if (owner === sid()) await copyText(value);
      } else if (action === "preview") {
        const text = await api<string>("tool_output", { ...row, view: action });
        if (owner === sid()) setPreview(text);
      } else {
        const result = await api<string | SearchHit[]>("tool_output", {
          ...row,
          view: action,
        });
        if (owner === sid() && expanded()) setFull(result);
      }
    } catch (error) {
      if (owner !== sid()) return;
      if (action !== "copy" && m.deferred && preview() === undefined)
        setRetry(true);
      throw error;
    } finally {
      setReading(false);
    }
  }
  const search = createMemo(() => {
    if (!expanded() || a?.name !== "web_search" || !a.ok) return;
    const value = full();
    if (Array.isArray(value)) return value;
    // Older hosts supplied JSON in the message body or as raw full output.
    if (m.deferred || (a.more && value === undefined)) return;
    try {
      const result = JSON.parse(value ?? m.body);
      if (Array.isArray(result.results))
        return result.results.filter(
          (row: unknown) =>
            row &&
            typeof row === "object" &&
            ["url", "title", "snippet"].every(
              (k) => typeof (row as Record<string, unknown>)[k] === "string",
            ),
        ) as SearchHit[];
    } catch {
      /* A long result may only have its first page loaded. */
    }
  });
  const kind = category(m);
  const icon = failed(m) ? (
    <CircleAlert />
  ) : kind === "web" ? (
    <Globe />
  ) : kind === "team" ? (
    <MessageCircle />
  ) : ["write_file", "edit_file", "save_artifact"].includes(a?.name || "") ? (
    <Pencil />
  ) : a?.path != null ? (
    <Search />
  ) : a?.name === "shell" || a?.name === "git" ? (
    <SquareTerminal />
  ) : (
    <Wrench />
  );
  return (
    <details
      class="tool-entry"
      onToggle={(e) => {
        setExpanded(e.currentTarget.open);
        if (!expanded()) {
          if (a?.more) setFull(undefined);
        } else if (
          m.deferred &&
          preview() === undefined &&
          full() === undefined
        )
          attempt(load(a?.more ? "preview" : "full"));
      }}
    >
      <summary
        title={a?.command || a?.path || m.label}
        classList={{ danger: failed(m) }}
      >
        {icon}
        <Show when={a?.command}>
          {(cmd) => (
            <>
              <span class="cmd-state">
                {failed(m) ? "未完成" : kind === "web" ? "已搜索" : "已执行"}
              </span>
              <span class="ellipsis cmd-preview">
                {a?.description || cmd()}
              </span>
            </>
          )}
        </Show>
        <Show when={!a?.command}>
          <span class="ellipsis">
            {failed(m)
              ? `未完成 · ${a?.name || m.label}`
              : a?.description || names[a?.name || ""] || m.label}
          </span>
          <Show when={a?.path}>
            {(path) => (
              <>
                <FileMark path={path()} />
                <Show
                  when={
                    artifact(m) ||
                    (a?.ok &&
                      a.project === pid() &&
                      !!a.project &&
                      (a.name === "write_file" || a.name === "edit_file"))
                  }
                  fallback={
                    <strong class="ellipsis" title={path()}>
                      {path().split(/[\\/]/).pop()}
                    </strong>
                  }
                >
                  <button
                    class="ellipsis"
                    ref={(el) =>
                      artifact(m)
                        ? bindArtifact(el, m)
                        : bindWrittenFile(el, path())
                    }
                  >
                    {path().split(/[\\/]/).pop()}
                  </button>
                </Show>
              </>
            )}
          </Show>
          <Show when={a?.added}>
            <b class="added">+{a?.added}</b>
          </Show>
          <Show when={a?.removed}>
            <b class="removed">−{a?.removed}</b>
          </Show>
        </Show>
        <ChevronRight class="disclose" />
      </summary>
      <Show when={expanded()}>
        <div class="tool-result">
          <div class="row">
            <small class="spacer ellipsis">
              {a?.path || (a?.name === "shell" ? "Shell" : m.label)}
            </small>
            <Show when={a?.duration != null}>
              <span class="action-duration">{duration(a!.duration!)}</span>
            </Show>
            <Show when={retry() || (a?.more && full() === undefined)}>
              <button
                class="small"
                disabled={reading()}
                onClick={() =>
                  attempt(load(retry() && a?.more ? "preview" : "full"))
                }
              >
                {retry() ? tr("重试") : reading() ? "读取中…" : "查看完整输出"}
              </button>
            </Show>
            <button
              disabled={reading()}
              aria-label="复制工具结果"
              title="复制工具结果"
              onClick={() => attempt(load("copy"))}
            >
              <Copy />
            </button>
          </div>
          <Show when={a?.command}>
            <pre class="command-source">{a?.command}</pre>
          </Show>
          <Show
            when={search()?.length}
            fallback={
              <pre>
                {a?.name === "shell" || a?.name === "git"
                  ? commandOutput(output() || "无输出", a.project)
                  : output() ||
                    (retry()
                      ? language() === "en"
                        ? "Read failed"
                        : "读取失败"
                      : reading()
                        ? "读取中…"
                        : "无输出")}
              </pre>
            }
          >
            <For each={search()}>
              {(result) => (
                <section class="search-result">
                  <strong>{result.title}</strong>
                  <button
                    class="ellipsis"
                    title="复制来源地址"
                    onClick={() => attempt(copyText(result.url))}
                  >
                    {result.url} <Copy />
                  </button>
                  <Show when={hasBrowser}>
                    <div class="row">
                      <button
                        onClick={() => attempt(openBrowser(result.url, true))}
                      >
                        在 DH 中打开
                      </button>
                      <button
                        onClick={() => attempt(external(result.url, "system"))}
                      >
                        外部打开
                      </button>
                    </div>
                  </Show>
                  <div>{result.snippet}</div>
                </section>
              )}
            </For>
          </Show>
          <Show when={kind === "command" && a?.ok != null}>
            <div
              class="command-outcome"
              classList={{ danger: a?.ok === false }}
            >
              {a?.ok ? <Check /> : <CircleAlert />}
              {a?.ok ? tr("成功") : tr("失败")}
            </div>
          </Show>
        </div>
      </Show>
    </details>
  );
}
const activeCommand = () =>
  live.command &&
  (live.phase === "执行 shell" ||
    live.phase === "执行 git" ||
    live.phase === "执行 web_search")
    ? live.command
    : "";
function CurrentCommand() {
  return (
    <div class="running-command" title={activeCommand()}>
      {live.phase === "执行 web_search" ? <Globe /> : <SquareTerminal />}
      <span class="cmd-state">
        {live.requests.length ? "等待授权" : "执行中"}
      </span>
      <span class="ellipsis">{activeCommand()}</span>
    </div>
  );
}
function failed(m: Item) {
  return m.activity?.ok === false || m.label?.startsWith("失败 子任务 ");
}
function category(m: Item) {
  const name = m.activity?.name || "";
  if (["shell", "git"].includes(name)) return "command";
  if (["web_search", "web_fetch"].includes(name)) return "web";
  if (
    [
      "read_file",
      "read_lines",
      "list_files",
      "code_search",
      "code_intel",
      "team_read",
      "read_workflow",
    ].includes(name)
  )
    return "read";
  if (
    ["team", "delegate", "member_brief"].includes(name) ||
    /^(启动|完成|失败) 子任务 /.test(m.label)
  )
    return "team";
  return "";
}
function ToolGroup(p: { items: Item[] }) {
  const [open, setOpen] = createSignal(false);
  const kind = category(p.items[0]);
  const label = createMemo(() => {
    const count = p.items.length;
    if (language() === "en") return summary(p.items);
    if (kind === "command") return "已运行 " + count + " 条命令";
    if (kind === "team") {
      const messages = p.items.filter(
        (m) =>
          m.activity?.name === "member_brief" ||
          m.activity?.description?.includes("发送消息"),
      ).length;
      return messages === count
        ? "已发送 " + count + " 条协作消息"
        : "协作更新 " + count + " 条";
    }
    return summary(p.items);
  });
  return (
    <details class="tool-group" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {kind === "command" ? (
          <SquareTerminal />
        ) : kind === "web" ? (
          <Globe />
        ) : kind === "team" ? (
          <UsersRound />
        ) : (
          <Search />
        )}
        <span>{label()}</span>
        <ChevronRight class="disclose" />
      </summary>
      <Show when={open()}>
        <div class="tool-rows">
          <For each={p.items}>{(m) => <ToolRow item={m} />}</For>
        </div>
      </Show>
    </details>
  );
}

// Only the provider's public summary is eligible for a preview. Tool output,
// request metadata and the thinking flag are never used to synthesize one.
function summaryLine(text: string, running = false) {
  const slice = running
    ? text.slice(-240).trimEnd()
    : text.slice(0, 240).trimStart();
  const line = running
    ? slice.slice(slice.lastIndexOf("\n") + 1)
    : slice.split("\n", 1)[0];
  return line
    .replace(/^\s*#{1,6}\s+/, "")
    .replaceAll("**", "")
    .trim();
}
function SavedSummary(p: { text: string; direct: boolean }) {
  const [open, setOpen] = createSignal(p.direct);
  return (
    <details
      class="thought-summary"
      open={open()}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        <Sparkles />
        {tr("思考摘要")}
        <Show when={!open() && summaryLine(p.text)}>
          {(line) => <span class="summary-preview ellipsis">{line()}</span>}
        </Show>
        <ChevronRight class="disclose" />
      </summary>
      <Show when={open()}>
        <Markdown text={p.text} clipped={false} />
      </Show>
    </details>
  );
}

function Timeline(p: { items: Item[]; expanded?: boolean }) {
  // Public narration stays mounted when toggling a finished turn. Never promote
  // a provider summary or a draft awaiting a file write into the reply.
  const visible = createMemo(() =>
    p.expanded === false
      ? p.items.filter((m) => m.kind === "progress" && m.label !== "待写入")
      : p.items,
  );
  // Group adjacent actions of one kind only. Preambles and edits stay in place.
  const tools = createMemo(() => {
    const groups = new Map<number, Item[]>();
    let rows: Item[] | undefined;
    for (const m of visible()) {
      if (m.kind !== "tool") {
        rows = undefined;
        continue;
      }
      const kind = category(m);
      // A failed action is independently inspectable, even during a long
      // burst of successful reads. Never fold it into a success count.
      if (!kind || failed(m)) {
        groups.set(m.id, [m]);
        rows = undefined;
        continue;
      }
      if (!rows || category(rows[0]) !== kind || m.activity?.summary?.trim())
        groups.set(m.id, (rows = []));
      rows.push(m);
    }
    return groups;
  });
  return (
    <div class="timeline">
      <For each={visible()}>
        {(m) => (
          <>
            <Show when={p.expanded !== false && m.activity?.summary?.trim()}>
              {(text) => (
                <SavedSummary
                  text={text()}
                  direct={!!p.expanded && p.items.length === 1}
                />
              )}
            </Show>
            <Show
              when={
                m.kind === "progress" && ((m.parts ?? 1) > 1 || m.body.trim())
              }
            >
              <Show
                when={m.label !== "待写入" || p.expanded}
                fallback={
                  <div class="progress-note">
                    {language() === "en"
                      ? "Preparing file…"
                      : "正在准备写入文件…"}
                  </div>
                }
              >
                <div class="progress-note">
                  <Show
                    when={(m.parts ?? 1) > 1}
                    fallback={<Markdown text={m.body} clipped={false} />}
                  >
                    <MessageParts item={m} progress />
                  </Show>
                </div>
              </Show>
            </Show>
            <Show when={tools().get(m.id)}>
              {(rows) => (
                <Show
                  when={
                    rows().length > 1 ||
                    (p.expanded == null &&
                      category(m) === "command" &&
                      m.activity?.ok === true)
                  }
                  fallback={<ToolRow item={m} />}
                >
                  <ToolGroup items={rows()} />
                </Show>
              )}
            </Show>
          </>
        )}
      </For>
    </div>
  );
}

export function ArtifactCards(p: { items: Item[] }) {
  const targets = createMemo(() => {
    const cards = new Map<string, Item>();
    for (const item of p.items) {
      const a = item.activity;
      if (artifact(item)) cards.set("message:" + item.id, item);
      else if (
        a?.ok &&
        a.project &&
        a.project === pid() &&
        a.path &&
        (a.name === "write_file" || a.name === "edit_file") &&
        previewable(a.path)
      )
        cards.set(a.path, item);
    }
    return Array.from(cards.values());
  });
  return (
    <For each={targets()}>
      {(item) => {
        const a = item.activity!;
        const path = a.path!;
        const local = !!artifact(item);
        const name = path.split(/[\\/]/).pop()!;
        const html = /\.html?$/i.test(name);
        const svg = /\.svg$/i.test(name);
        const type = html
          ? tr("网站") + " · HTML"
          : svg
            ? tr("矢量图") + " · SVG"
            : tr("文件") + " · " + (name.split(".").pop() || "").toUpperCase();
        return (
          <div class="artifact-delivery">
            <button
              class="artifact-card"
              aria-label={tr("打开") + " " + name}
              ref={(el) =>
                local ? bindArtifact(el, item) : bindWrittenFile(el, path)
              }
            >
              <span class="artifact-symbol">
                {html ? <Globe /> : svg ? <ImageIcon /> : <FileCode2 />}
              </span>
              <span class="artifact-meta">
                <strong class="ellipsis">{name}</strong>
                <small class="ellipsis">
                  {onThisComputer()
                    ? tr("已保存到本机")
                    : tr("已保存到远程项目")}{" "}
                  · {type}
                </small>
              </span>
              <span class="artifact-open">{tr("打开")}</span>
            </button>
            <ActionMenu
              label={tr("文件操作") + " " + name}
              icon={<ChevronDown />}
            >
              <Show when={canReveal()}>
                <button
                  onClick={() =>
                    attempt(
                      locateOutput(path, local ? item.id : undefined, true),
                    )
                  }
                >
                  <FolderOpen />
                  {tr("在文件夹中显示")}
                </button>
              </Show>
              <Show when={onThisComputer()}>
                <button
                  onClick={() =>
                    attempt(locateOutput(path, local ? item.id : undefined))
                  }
                >
                  <Copy />
                  {tr("复制路径")}
                </button>
              </Show>
              <Show when={html || svg}>
                <button
                  onClick={() =>
                    attempt(
                      openPreview(
                        path,
                        local ? "" : a.project!,
                        local ? item.id : undefined,
                        true,
                      ),
                    )
                  }
                >
                  <CodeXml />
                  {tr("查看源码")}
                </button>
              </Show>
              <Show when={!local}>
                <button onClick={() => showWrittenFile(a.project!, { path })}>
                  <Pencil />
                  {tr("在项目中编辑")}
                </button>
              </Show>
              <Show when={a.name === "save_artifact"}>
                <button
                  onClick={() =>
                    attempt(
                      api("artifact_export", { sid: sid(), message: item.id }),
                    )
                  }
                >
                  <Save />
                  {tr("另存为")}
                </button>
              </Show>
            </ActionMenu>
          </div>
        );
      }}
    </For>
  );
}

export function Activity(p: { group: Turn }) {
  const [expanded, setExpanded] = createSignal(false);
  const stats = createMemo(() => summary(p.group.items));
  const hasDetails = () =>
    p.group.items.some(
      (m) =>
        m.kind === "tool" ||
        m.label === "待写入" ||
        !!m.activity?.summary?.trim(),
    );
  const files = createMemo(() => {
    const paths = new Set<string>();
    for (const { activity: a } of p.group.items) {
      if (
        a?.ok &&
        (a.name === "write_file" || a.name === "edit_file") &&
        a.project &&
        a.project === pid() &&
        a.path
      )
        if (!previewable(a.path)) paths.add(a.path);
    }
    return [...paths].slice(-4);
  });
  return (
    <Show
      when={p.group.final}
      fallback={
        <div class="turn-activity underway">
          <Timeline items={p.group.items} />
          <ArtifactCards items={p.group.items} />
        </div>
      }
    >
      <div class="turn-activity completed">
        <Show when={hasDetails()}>
          <button
            class="activity-toggle"
            aria-expanded={expanded()}
            onClick={() => setExpanded(!expanded())}
          >
            <Show
              when={p.group.elapsed != null}
              fallback={
                <span class="ellipsis">
                  {stats() ||
                    (p.group.items.some((m) => m.activity?.summary?.trim())
                      ? tr("思考摘要")
                      : tr("工作过程"))}
                </span>
              }
            >
              <span class="action-duration" title={stats() || undefined}>
                {tr("用时")} {duration(p.group.elapsed!)}
              </span>
              <Show
                when={
                  stats() ||
                  (p.group.items.some((m) => m.activity?.summary?.trim()) &&
                    tr("思考摘要"))
                }
              >
                {(title) => <span class="step-count ellipsis">{title()}</span>}
              </Show>
            </Show>
            <ChevronRight class="disclose" />
          </button>
        </Show>
        <Timeline items={p.group.items} expanded={expanded()} />
      </div>
      <Show when={!expanded() && files().length > 0}>
        <div class="written-files">
          <For each={files()}>
            {(path) => (
              <button ref={(el) => bindWrittenFile(el, path)}>
                <span class="ellipsis">{path.split(/[\\/]/).pop()}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </Show>
  );
}

export function ReplyMenu(p: { id: number }) {
  const [open, setOpen] = createSignal(false),
    [above, setAbove] = createSignal(false);
  let button!: HTMLButtonElement;
  const blocked = () =>
    !!(sending() || edit() || current()?.running || current()?.pending);
  let menu!: HTMLDivElement;
  createEffect(() => {
    if (!open()) return;
    watchMenu(
      (node) => menu.contains(node),
      () => setOpen(false),
    );
  });
  return (
    <div
      class="reply-menu"
      ref={menu}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open()) {
          e.stopPropagation();
          setOpen(false);
          button.focus({ preventScroll: true });
        }
      }}
    >
      <button
        ref={button}
        aria-label="更多回复操作"
        title={tr("更多")}
        aria-expanded={open()}
        onClick={() => {
          const edge =
            button.closest(".history")?.getBoundingClientRect().bottom ??
            window.innerHeight;
          setAbove(edge - button.getBoundingClientRect().bottom < 68);
          setOpen(!open());
        }}
      >
        <Ellipsis />
      </button>
      <Show when={open()}>
        <div class="reply-options" classList={{ above: above() }}>
          <button
            disabled={blocked()}
            title={
              blocked()
                ? "请先结束任务并处理队列"
                : "保留截至此回复的对话，不影响原聊天"
            }
            onClick={() => {
              const s = current();
              setOpen(false);
              if (s) attempt(branch(s, { through: p.id }));
            }}
          >
            <GitBranch />
            分支到新聊天
          </button>
        </div>
      </Show>
    </div>
  );
}

const phases: Record<string, string> = {
  code_search: "正在搜索代码",
  code_intel: "正在查询语言服务",
  team: "正在同步团队任务",
  team_read: "正在查阅子任务工作树",
  list_files: "正在浏览目录",
  read_workflow: "正在查阅步骤原文",
  read_file: "正在读取文件",
  read_lines: "正在按行读取",
  edit_file: "正在局部编辑",
  write_file: "正在写入文件",
  save_artifact: "正在保存文件",
  shell: "正在执行命令",
  git: "正在查看 Git",
  mcp: "正在调用 MCP",
  web_search: "正在搜索网页",
  web_fetch: "正在读取网页正文",
  browser: "等待网页操作授权",
  ask: "等待你的回复",
  goal: "正在更新目标",
  workflow: "正在执行工作流",
  computer: "等待窗口操作授权",
};
// Two small dot rings rotate as units, with no per-frame JS or per-dot timers.
function WorkingMark() {
  return (
    <svg
      class="working-mark"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <g class="orbit">
        <For each={Array.from({ length: 16 }, (_, i) => i)}>
          {(i) => (
            <circle
              cx="12"
              cy="2.2"
              r={0.55 + i * 0.029}
              opacity={0.28 + i * 0.047}
              transform={`rotate(${i * 22.5} 12 12)`}
            />
          )}
        </For>
      </g>
      <g class="orbit inner">
        <For each={Array.from({ length: 9 }, (_, i) => i)}>
          {(i) => (
            <circle
              cx="12"
              cy="6.2"
              r={i % 3 === 0 ? 1 : 0.78}
              opacity={1 - i * 0.08}
              transform={`rotate(${i * 40} 12 12)`}
            />
          )}
        </For>
      </g>
      <circle cx="12" cy="12" r="1.05" />
    </svg>
  );
}
function WorkClock(p: { visible: boolean }) {
  const [seconds, setSeconds] = createSignal(0);
  const mounted = performance.now();
  createEffect(() => {
    if (!p.visible) return;
    const start = live.startedAt ?? mounted;
    let timer = 0;
    function tick() {
      const elapsed = Math.max(0, performance.now() - start);
      setSeconds(Math.floor(elapsed / 1000));
      timer = window.setTimeout(tick, 1000 - (elapsed % 1000) + 5);
    }
    tick();
    onCleanup(() => clearTimeout(timer));
  });
  return (
    <Show when={seconds() > 0}>
      <span class="work-clock" role="timer" aria-live="off">
        {duration(seconds() * 1000)}
      </span>
    </Show>
  );
}
// Keep the streaming summary text-only. Render inline emphasis without
// invoking the Markdown worker again for each token.
function LiveSummary() {
  const lines = createMemo(() => (live.summary || "").trim().split(/\n\s*\n/g));
  return (
    <For each={lines()}>
      {(line) => (
        <p>
          <For each={line.split("**")}>
            {(part, i) => (i() % 2 ? <strong>{part}</strong> : part)}
          </For>
        </p>
      )}
    </For>
  );
}
function FileProgress() {
  const name = () => live.file?.path?.split(/[\\/]/).pop();
  const sample = createMemo(
    () => live.file?.excerpt?.trimEnd().split("\n").slice(-4).join("\n") || "",
  );
  return (
    <section
      class="draft-file"
      aria-label={language() === "en" ? "File in progress" : "文件生成预览"}
    >
      <div class="draft-file-title">
        <Pencil size={14} />
        <strong class="ellipsis" title={live.file?.path}>
          {name() || (language() === "en" ? "File" : "文件")}
        </strong>
        <small>{language() === "en" ? "Draft" : "草稿"}</small>
      </div>
      <Show when={sample()}>
        <pre dir="ltr">{sample()}</pre>
      </Show>
    </section>
  );
}

// Follow appended public updates until the reader scrolls up. No scroll
// listener or scheduled layout work is needed while the disclosure is shut.
function LiveDetails() {
  let body!: HTMLDivElement;
  let follow = true;
  createEffect(() => {
    if (!live.summary || !follow) return;
    const frame = requestAnimationFrame(() => {
      if (follow) body.scrollTop = body.scrollHeight;
    });
    onCleanup(() => cancelAnimationFrame(frame));
  });
  return (
    <div
      ref={body}
      class="summary-body"
      onScroll={() => {
        follow = body.scrollHeight - body.clientHeight - body.scrollTop <= 12;
      }}
    >
      <Show when={!!live.summary?.trim()}>
        <LiveSummary />
      </Show>
      <Show when={live.file}>
        <FileProgress />
      </Show>
      <Show when={activeCommand()}>
        <CurrentCommand />
      </Show>
    </div>
  );
}

export function LiveActivity() {
  let line!: HTMLDivElement;
  const [visible, setVisible] = createSignal(!document.hidden);
  onMount(() => {
    let intersecting = true;
    const update = () => setVisible(intersecting && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      intersecting = entry.isIntersecting;
      update();
    });
    observer.observe(line);
    document.addEventListener("visibilitychange", update);
    onCleanup(() => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
    });
  });
  const phase = createMemo(() => {
    if (live.requests.length)
      return live.requests[0].kind === "ask" ? "等待你的回复" : "等待授权";
    const label = live.phase || "";
    if (/^正在(生成|编辑)文件/.test(label))
      return language() === "en"
        ? label
            .replace("正在生成文件", "Preparing file")
            .replace("正在编辑文件", "Editing file")
        : label;
    if (live.text) return "正在生成";
    if (
      label === "正在思考" ||
      (live.summary && ["等待模型", "正在响应"].includes(label))
    )
      return "正在思考";
    if (["等待模型", "正在响应"].includes(label)) return "工作中";
    return label.startsWith("执行 ") ? phases[label.slice(3)] || label : label;
  });
  const [expanded, setExpanded] = createSignal(false);
  const filename = () => live.file?.path?.split(/[\\/]/).pop();
  const inspectable = createMemo(
    () => !!(live.file || activeCommand() || /\S/.test(live.summary || "")),
  );
  // A new response can carry its first summary in the reset event itself.
  // Do not inherit the old disclosure state when there is no empty frame.
  createEffect(
    on([() => live.running, () => live.revision, inspectable], () =>
      setExpanded(false),
    ),
  );
  const preview = createMemo(() => {
    if (expanded() || live.file || activeCommand() || !live.summary) return "";
    return summaryLine(live.summary, true);
  });
  return (
    <div
      class="turn-activity live-activity"
      classList={{ "writing-file": !!live.file }}
    >
      <div
        class="activity-line"
        ref={line}
        classList={{ paused: !visible() || !!live.requests.length }}
      >
        <WorkingMark />
        <Show
          when={inspectable()}
          fallback={
            <span class="running-label" role="status">
              {tr(phase())}
            </span>
          }
        >
          <details
            class="live-summary"
            open={expanded()}
            onToggle={(e) => setExpanded(e.currentTarget.open)}
          >
            <summary>
              <span class="running-label" role="status">
                {tr(phase())}
              </span>
              <Show when={preview()}>
                {(text) => (
                  <span class="summary-preview">
                    <span class="preview-tail">{text()}</span>
                  </span>
                )}
              </Show>
              <Show when={filename()}>
                <span class="ellipsis live-path">{filename()}</span>
              </Show>
              <ChevronRight class="disclose" />
            </summary>
            <Show when={expanded()}>
              <LiveDetails />
            </Show>
          </details>
        </Show>
        <WorkClock visible={visible()} />
      </div>
    </div>
  );
}
