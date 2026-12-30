import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  batch,
  createEffect,
  createSignal,
  onCleanup,
  untrack,
} from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { efforts } from "./models";
import { forgetReply } from "./replyCache";
import {
  mergeSummary,
  snapshotBytes,
  type SummaryUpdate,
} from "./streamSummary";
import { ask } from "./Confirm";
export interface RequestProfile {
  id: string;
  name: string;
  ua: string;
  headers: Record<string, string>;
  parallel_tools: boolean | null;
}
export interface Model {
  connector?: string;
  template?: string;
  model_template?: string;
  provider: string;
  exact_url: boolean;
  id: string;
  name: string;
  model: string;
  protocol: string;
  url: string;
  effort: string;
  output: number;
  limit: number;
  parallel: number;
  legacy: boolean;
  stream: boolean;
  tools: boolean;
  has_key: boolean;
  disabled?: boolean;
  provider_disabled?: boolean;
}
export const enabled = (m: Model) => !m.disabled && !m.provider_disabled;
export function defaultAppearance() {
  return {
    contrast: "system",
    motion: "system",
    accent: "dh",
    ui_font: "system",
    content_font: "inherit",
    content_size: 15,
    full_width: false,
    translucent: false,
    spellcheck: false,
    pointer: true,
    light: ["#ffffff", "#0a0a0a"],
    dark: ["#000000", "#ffffff"],
  };
}
export type AppearancePrefs = ReturnType<typeof defaultAppearance>;
export interface Extension {
  id: string;
  project?: string;
  kind: string;
  name: string;
  body: string;
  enabled: boolean;
}
export const permissions = {
  read: "只读",
  ask: "按需确认",
  full: "完全访问",
} as const;
export type Permission = keyof typeof permissions;
export interface Preferences {
  retries: number;
  templates: { default: string; custom: RequestProfile[] };
  appearance: AppearancePrefs;
  delivery: "queue" | "now";
  permission: Permission;
  language: string;
  restore_chat: boolean;
  locale: string;
  notifications: string;
  archive_days: number;
  opener: string;
  standalone_folder: string;
  computer: boolean;
  browser: boolean;
  files_only: boolean;
  sandbox: boolean;
  smart_teams: boolean;
  plan_teams: boolean;
  auto_worktrees: boolean;
  language_servers: boolean;
  auto_compact: boolean;
  threshold: number;
  ui_size: number;
  code_size: number;
  code_theme: string;
  code_font: string;
  wrap_code: boolean;
  line_numbers: boolean;
}
export interface Config {
  prefs: Preferences;
  models: Model[];
  default: string;
  routes: Record<string, string>;
  delegates: boolean;
  extensions: Extension[];
  theme: string;
  shortcut: string;
  child_limit: number;
}
export interface Project {
  branch?: string | null;
  source?: string | null;
  base?: string | null;
  id: string;
  name: string;
  path: string;
  host: string;
}
export interface Session {
  auto_delegate?: boolean;
  imported?: boolean;
  id: string;
  title: string;
  project: string;
  model: string;
  running: boolean;
  job?: string;
  phase?: string;
  pending: number;
  paused: boolean;
  archived: boolean;
  updated?: number;
  cutoff: number;
  pinned: boolean;
  unread: boolean;
  effort: string | null;
}
export interface Item {
  id: number;
  kind: string;
  body: string;
  parts?: number;
  label: string;
  time: number;
  job?: string;
  activity?: {
    partial?: boolean;
    command?: string;
    description?: string;
    target?: string;
    member?: string | null;
    protocol?: string;
    gateway?: boolean;
    requests?: number;
    retries?: number;
    wait?: number | null;
    elapsed?: number;
    duration?: number;
    summary?: string | null;
    thinking?: boolean;
    streamed?: boolean;
    requestedStream?: boolean;
    name?: string;
    more?: boolean;
    path?: string;
    artifact?: string;
    storage?: "workspace" | "output" | "folder";
    workflow_preview?: string;
    owner?: string;
    bytes?: number;
    project?: string;
    ok?: boolean;
    added?: number;
    removed?: number;
  } | null;
}
export interface QueueItem {
  id: string;
  body: string;
  role: string;
  model: string;
  status: string;
  permission: Permission;
}
export interface Todo {
  id: number;
  planned?: boolean;
  job: string;
  title: string;
  role: string;
  after: number[];
  branch?: string | null;
  tree?: string | null;
  messages?: number;
  status:
    | "pending"
    | "running"
    | "done"
    | "failed"
    | "skipped"
    | "cancelled"
    | "interrupted";
}
interface Page {
  append?: number;
  goal?: {
    text: string;
    state: "active" | "completed";
    updated: number;
  } | null;
  todos?: Todo[];
  items: Item[];
  more: boolean;
  queue: QueueItem[];
}
type PageRefresh = Page | (Pick<Page, "queue" | "todos"> & { unchanged: true });
interface Live {
  frame?: number;
  size?: number;
  summarySize?: number;
  file?: { path: string; excerpt: string; bytes: number; edit: boolean } | null;
  appendStart?: number;
  startedAt?: number;
  command?: string | null;
  elapsed?: number | null;
  summary?: string | null;
  running?: string | null;
  phase: string | null;
  text: string | null;
  revision: number | null;
  requests: {
    id: string;
    title: string;
    detail: string;
    project: string;
    window?: boolean;
    kind?: "ask" | string;
  }[];
  waiting: string[];
}
export const roles: Record<string, string> = {
  general: "通用助手",
  specialist: "领域专家",
  research: "资料调研",
  analyst: "分析研判",
  planner: "方案策划",
  writer: "内容创作",
  explore: "项目探索",
  coder: "代码编写",
  reviewer: "独立复核",
  summary: "结果汇总",
};
export const native = isTauri();
interface Platform {
  output_dir?: string;
  version?: string;
  channel?: string;
  updates?: boolean;
  os: string;
  shell: "PowerShell" | "sh" | null;
}
export const platform: Platform = native
  ? await invoke<Platform>("dh", { cmd: "platform", p: {} })
  : matchMedia("(max-width: 730px), (pointer: coarse)").matches
    ? { os: "preview", shell: null }
    : { os: "preview", shell: "sh" };
export const mobile = platform.shell === null;
export const modifier = ["macos", "ios"].includes(platform.os) ? "⌘" : "Ctrl";
const narrow = matchMedia("(max-width: 730px)");
export const [compactLayout, setCompactLayout] = createSignal(
  narrow.matches || mobile,
);
export function hideSidebar() {
  if (compactLayout()) setSidebar(false);
}
narrow.addEventListener("change", () => {
  setCompactLayout(narrow.matches || mobile);
  changeSidebar(
    !compactLayout() && localStorage.getItem("dh.sidebar") !== "closed",
  );
});
export const [cfg, setCfg] = createStore<Config>({
  prefs: {
    retries: 10,
    templates: { default: "dh", custom: [] },
    appearance: defaultAppearance(),
    delivery: "queue",
    permission: "ask",
    language: "auto",
    restore_chat: false,
    locale: "auto",
    notifications: "background",
    archive_days: 0,
    opener: "explorer",
    standalone_folder: "",
    computer: false,
    browser: false,
    files_only: false,
    sandbox: false,
    auto_compact: true,
    smart_teams: true,
    plan_teams: true,
    auto_worktrees: false,
    language_servers: false,
    threshold: 80,
    ui_size: 14,
    code_size: 13,
    code_theme: "auto",
    code_font: "Consolas",
    wrap_code: false,
    line_numbers: false,
  },
  models: [],
  default: "",
  routes: {},
  delegates: true,
  extensions: [],
  theme: "system",
  shortcut: "",
  child_limit: 3,
});
export const [index, setIndex] = createStore<{
  projects: Project[];
  sessions: Session[];
}>({ projects: [], sessions: [] });
export const [page, setPage] = createStore<Page>({
  items: [],
  queue: [],
  more: false,
  goal: null,
});
export const [live, setLive] = createStore<Live>({
  phase: null,
  text: null,
  revision: 0,
  requests: [],
  waiting: [],
});
export const [sid, setSid] = createSignal(""),
  [pid, setPid] = createSignal(""),
  [model, setModel] = createSignal(""),
  [effortOverride, setEffortOverride] = createSignal(
    localStorage.getItem("dh.effort"),
  ),
  [autoDelegate, setAutoDelegate] = createSignal(true),
  [role, setRole] = createSignal(""),
  [permission, setPermission] = createSignal<Permission>("ask");
export const [settings, setSettings] = createSignal(""),
  [popup, setPopup] = createSignal(""),
  [drawer, setDrawer] = createSignal(""),
  [toast, setToast] = createSignal(""),
  [sidebar, changeSidebar] = createSignal(
    !compactLayout() && localStorage.getItem("dh.sidebar") !== "closed",
  );
export function setSidebar(open: boolean) {
  changeSidebar(open);
  if (!compactLayout())
    localStorage.setItem("dh.sidebar", open ? "open" : "closed");
}
const [dirtyFile, markDirtyFile] = createSignal(false);
export { markDirtyFile };
const [providerEdit, setProviderEdit] = createSignal<"" | "saving" | "dirty">(
  "",
);
export { setProviderEdit };
interface FileTarget {
  path: string;
  directory?: boolean;
  line?: number;
  column?: number;
}
export const [fileRequest, setFileRequest] = createSignal<
  FileTarget & { project: string }
>();
export function showWrittenFile(project: string, target: FileTarget) {
  if (!project || project !== pid()) return;
  if (dirtyFile()) return notify("请先保存或关闭当前编辑的文件");
  hideSidebar();
  setPopup("");
  setFileRequest({ ...target, project });
  setDrawer("files");
}
// The mounted composer owns draft validation, selection and undo. References
// are handed off synchronously, never queued for a different session.
type QuoteHandler = (label: string, text?: string) => void;
let quoteHandler: QuoteHandler | undefined;
export function bindDraftQuote(handler: QuoteHandler) {
  quoteHandler = handler;
  return () => {
    if (quoteHandler === handler) quoteHandler = undefined;
  };
}
export function quoteProjectFile(
  project: string,
  label: string,
  text?: string,
) {
  if (!project || project !== pid() || !quoteHandler)
    return notify("项目已切换，请重新选择要引用的文件");
  quoteHandler(label, text);
}
export function leaveFile() {
  if (providerEdit() === "saving") {
    notify("正在保存供应商，请稍后再试");
    return false;
  }
  if (providerEdit() === "dirty")
    return ask(
      "放弃供应商修改？",
      "尚未保存的连接信息和模型选择将丢失。",
      "放弃修改",
      true,
    );
  return (
    !dirtyFile() ||
    ask(
      "放弃未保存的修改？",
      "离开后，文件编辑器中的修改将丢失。磁盘文件不会改变。",
      "放弃修改",
      true,
    )
  );
}
export const [requestAnswer, setRequestAnswer] = createSignal("");
export const [draft, setDraft] = createSignal(""),
  [edit, setEdit] = createSignal("");
export const current = () => index.sessions.find((x) => x.id === sid()),
  project = () => index.projects.find((x) => x.id === pid()),
  selected = () => cfg.models.find((x) => enabled(x) && x.id === model());
export const effort = () => {
  const m = selected();
  if (!m) return "";
  const value = effortOverride() || m.effort;
  if (value === "minimal") return "low";
  return efforts(m.protocol).includes(value) ? value : "medium";
};
let copyingMessage = false;
export async function copyMessage(m: Item) {
  if (copyingMessage) return;
  copyingMessage = true;
  try {
    const source = sid();
    const text =
      (m.parts ?? 1) > 1 || m.activity?.workflow_preview
        ? await api<string>("message_part", {
            sid: source,
            id: m.id,
            whole: true,
          })
        : m.body;
    if (source === sid()) await copyText(text);
  } finally {
    copyingMessage = false;
  }
}
export async function copyText(text: string) {
  await navigator.clipboard.writeText(text);
  notify("已复制");
}
export function uuid() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // Some WebKit custom schemes do not expose randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(
    bytes,
    (b, i) =>
      ([4, 6, 8, 10].includes(i) ? "-" : "") + b.toString(16).padStart(2, "0"),
  ).join("");
}
let timer: number;
export function notify(text: unknown) {
  clearTimeout(timer);
  setToast(String(text));
  timer = window.setTimeout(() => setToast(""), 5000);
}
export async function api<T = unknown>(
  cmd: string,
  p: object = {},
): Promise<T> {
  if (!native) throw Error("浏览器仅预览界面，请运行 DH 应用使用本机功能");
  return invoke<T>("dh", { cmd, p });
}
export function attempt<T>(task: Promise<T>) {
  void task.catch(notify);
}
// Preferences and full configurations share one SQLite row. Build each patch after prior writes.
let configSaved = Promise.resolve();
function writeConfig(write: () => Promise<void>) {
  const task = configSaved.then(write);
  configSaved = task.catch(() => {});
  return task;
}
export function savePreferences(
  patch: Partial<Omit<Preferences, "appearance">> & {
    appearance?: Partial<AppearancePrefs>;
  } & Partial<Pick<Config, "theme" | "shortcut">>,
) {
  return writeConfig(async () => {
    const { theme = cfg.theme, shortcut = cfg.shortcut, ...changes } = patch;
    const prefs = {
      ...cfg.prefs,
      ...changes,
      appearance: { ...cfg.prefs.appearance, ...changes.appearance },
    };
    if (native) await api("preferences", { theme, shortcut, prefs });
    setCfg({ theme, shortcut, prefs });
  });
}
export function save(
  patch: Partial<Config> | (() => Partial<Config>),
  keys: Record<string, string> = {},
) {
  return writeConfig(async () => {
    const config = typeof patch === "function" ? patch() : patch;
    const next = await api<Config>("save", {
      settings: {
        ...cfg,
        ...config,
      },
      keys,
    });
    const defaultChanged = cfg.default !== next.default;
    setCfg(reconcile(next));
    if (sid() && !selected()) {
      const fallback =
        next.models.find((m) => enabled(m) && m.id === next.default)?.id ||
        next.models.find(enabled)?.id;
      if (fallback) chooseModel(fallback);
      else {
        setModel("");
      }
    } else if (!sid() && (!selected() || (defaultChanged && !draft()))) {
      setModel(cfg.default);
    }
  });
}
let generation = 0,
  refreshId = 0,
  // A reloaded WebView must supersede subscriptions from the preceding document.
  loadId = Math.floor(performance.timeOrigin * 1000),
  deltaBusy = false,
  deltaNeeded = false;
export const memoryDrafts = new Map<
  string,
  { base: { text: string | null; path: string }; text: string }
>();
let sidebarVersion: unknown;
export async function refresh() {
  const seq = ++refreshId;
  const next = await api<
    (typeof index & { version?: unknown }) | { phases: [string, string][] }
  >("index", { version: sidebarVersion });
  if (seq !== refreshId) return;
  if ("phases" in next) {
    if (next.phases.length) {
      const phases = new Map(next.phases);
      setIndex(
        "sessions",
        (s) => phases.has(s.id),
        (s) => ({ phase: phases.get(s.id) }),
      );
    }
    return;
  }
  for (const key of memoryDrafts.keys()) {
    if (key && !next.projects.some((project) => project.id === key))
      memoryDrafts.delete(key);
  }
  setIndex(reconcile({ projects: next.projects, sessions: next.sessions }));
  sidebarVersion = next.version;
}
// Anchor elapsed time to the turn, not to when its view was mounted or last refreshed.
function startedAt(state: Pick<Live, "elapsed" | "running">) {
  const start = performance.now() - (state.elapsed ?? 0);
  return live.startedAt != null &&
    state.running != null &&
    state.running === live.running
    ? Math.min(live.startedAt, start)
    : start;
}
function turnTime(delta: Pick<Live, "elapsed" | "running">) {
  return delta.elapsed == null
    ? {}
    : {
        elapsed: delta.elapsed,
        startedAt: startedAt(delta),
        running: delta.running,
      };
}
async function reload() {
  const seq = ++loadId,
    id = sid(),
    gen = generation;
  const [next, state] = await Promise.all([
    id
      ? api<PageRefresh>("page", {
          sid: id,
          last: page.items.at(-1)?.id,
          append: true,
        })
      : null,
    api<Live>("live", { sid: id, watch: seq }).then((state) => ({
      ...state,
      startedAt: state.phase ? startedAt(state) : undefined,
    })),
  ]);
  if (seq !== loadId || gen !== generation) return;
  batch(() => {
    if (next) {
      setPage("queue", reconcile(next.queue));
      setPage("todos", reconcile(next.todos || []));
      if ("goal" in next) setPage("goal", reconcile(next.goal ?? null));
    }
    if (next && "items" in next) {
      // Non-overlapping refreshes can have a gap. Never join two distant pages.
      const overlap =
        next.append != null && next.append === page.items.at(-1)?.id
          ? page.items.length
          : page.items.findIndex((m) => m.id === next.items[0]?.id);
      const older = overlap > 0 ? page.items.slice(0, overlap) : [];
      const merged = [...older, ...next.items];
      const kept = boundedItems(merged, true);
      setPage("items", reconcile(kept));
      setPage(
        "more",
        kept.length < merged.length || (!older.length ? next.more : page.more),
      );
    }
    // A push can arrive between the live snapshot and a slow page read. Do not
    // let stale idle/summary state roll back a newer turn or its elapsed time.
    if (state.revision != null && state.revision < (live.revision ?? 0)) return;
    const bytes = state.size ?? snapshotBytes(state.text);
    const ahead =
      live.phase &&
      state.phase &&
      live.revision === state.revision &&
      ((live.frame ?? 0) > (state.frame ?? 0) ||
        (live.size ?? 0) > bytes ||
        (state.frame == null &&
          (live.file?.bytes ?? 0) > (state.file?.bytes ?? 0)) ||
        (live.summary?.length ?? 0) > (state.summary?.length ?? 0));
    if (ahead)
      setLive({
        running: state.running,
        elapsed: state.elapsed,
        startedAt: state.startedAt,
        requests: state.requests,
        waiting: state.waiting,
      });
    else {
      setLive(
        reconcile({
          ...state,
          size: bytes,
          summarySize: state.summarySize ?? snapshotBytes(state.summary),
          appendStart: undefined,
        }),
      );
    }
  });
  // Native snapshots subscribe before the capture and carry both cursors.
  // Only older backends need a second round trip to catch up.
  if (state.phase && state.size == null) attempt(pull());
}
async function pull() {
  if (deltaBusy) {
    deltaNeeded = true;
    return;
  }
  deltaBusy = true;
  try {
    do {
      deltaNeeded = false;
      const id = sid(),
        gen = generation,
        seq = loadId;
      const delta = await api<{
        frame?: number;
        from: number;
        size: number;
        revision: number;
        part: string;
        phase: string;
        summary?: string;
        summarySize?: number;
        command?: string | null;
        file?: Live["file"];
        elapsed?: number;
        running?: string | null;
      } | null>("delta", {
        sid: id,
        offset: live.size ?? 0,
        revision: live.revision || 0,
      });
      if (
        delta &&
        gen === generation &&
        seq === loadId &&
        delta.revision >= (live.revision || 0) &&
        (delta.revision !== live.revision ||
          (delta.size >= (live.size ?? 0) &&
            (delta.frame ?? 0) >= (live.frame ?? 0)))
      ) {
        // A push may have filled part of the gap during recovery. Resume
        // from its cursor instead of installing an overlapping prefix.
        if (
          delta.from &&
          (delta.revision !== live.revision || delta.from !== live.size)
        ) {
          deltaNeeded ||=
            delta.revision === live.revision && delta.from < (live.size ?? 0);
          continue;
        }
        setLive({
          appendStart: undefined,
          frame: delta.frame,
          size: delta.size,
          phase: delta.phase,
          ...turnTime(delta),
          ...mergeSummary(live, delta),
          command: delta.command ?? null,
          file: delta.file ?? null,
          text: (delta.from ? live.text || "" : "") + delta.part,
          revision: delta.revision,
        });
      }
    } while (deltaNeeded);
  } finally {
    deltaBusy = false;
  }
}
export function boundedItems(rows: Item[], newest: boolean) {
  let units = 0,
    count = 0;
  while (count < rows.length && count < 96) {
    const row = rows[newest ? rows.length - count - 1 : count];
    units += row.body.length + (row.activity?.summary?.length || 0);
    if (count && units > 512 * 1024) break;
    count++;
  }
  return newest ? rows.slice(rows.length - count) : rows.slice(0, count);
}
let pending = 0,
  changed = false;
function schedule(id: string) {
  if (id === sid() || !id) changed = true;
  if (!pending)
    pending = window.setTimeout(() => {
      pending = 0;
      attempt(refresh());
      if (changed) {
        changed = false;
        attempt(reload());
      } else attempt(syncWaiting());
    }, 50);
}
let waitingId = 0;
async function syncWaiting() {
  const seq = ++waitingId,
    load = loadId;
  const data = await api<Live>("live", { sid: "" });
  if (seq === waitingId && load === loadId) setLive("waiting", data.waiting);
}
// A completion can race a focus change or navigation. Order read receipts
// per conversation, leaving unrelated sessions and model calls independent.
const unreadWrites = new Map<string, { value: boolean; done: Promise<void> }>();
function markUnread(id: string, value: boolean) {
  const pending = unreadWrites.get(id);
  if (pending?.value === value) return pending.done;
  if (!pending && !!index.sessions.find((s) => s.id === id)?.unread === value)
    return Promise.resolve();
  const done: Promise<void> = (
    pending?.done.catch(() => {}) ?? Promise.resolve()
  )
    .then(() => api("session", { sid: id, op: "unread", value }))
    .then(refresh)
    .finally(() => {
      if (unreadWrites.get(id)?.done === done) unreadWrites.delete(id);
    });
  unreadWrites.set(id, { value, done });
  return done;
}
const [windowActive, setWindowActive] = createSignal(false);
const visibleSession = () => (windowActive() && !settings() ? sid() : "");
function trackReadState() {
  const sync = () => setWindowActive(!document.hidden && document.hasFocus());
  const blur = () => setWindowActive(false);
  sync();
  window.addEventListener("focus", sync);
  window.addEventListener("blur", blur);
  document.addEventListener("visibilitychange", sync);
  onCleanup(() => {
    window.removeEventListener("focus", sync);
    window.removeEventListener("blur", blur);
    document.removeEventListener("visibilitychange", sync);
  });
  createEffect(() => {
    const id = visibleSession();
    // Only entering or returning to the session clears it. Respect the user's
    // explicit "mark unread" while they are still looking at that session.
    if (id) untrack(() => attempt(markUnread(id, false)));
  });
  if (platform.os !== "windows") return;
  let previous = -1;
  let writes = Promise.resolve();
  createEffect(() => {
    const visible = visibleSession();
    const count =
      cfg.prefs.notifications === "off"
        ? 0
        : index.sessions.reduce(
            (n, s) => n + (s.unread && !s.archived && s.id !== visible ? 1 : 0),
            0,
          );
    if (previous === count) return;
    previous = count;
    writes = writes.then(async () => {
      if (previous !== count) return;
      try {
        await api("taskbar_badge", { count });
      } catch {
        // Explorer may be unavailable. Do not interrupt a task or lose unread state.
        if (previous === count) previous = -1;
      }
    });
  });
}
export async function init() {
  if (!native) return;
  trackReadState();
  await listen<string>("changed", (e) => schedule(e.payload));
  await listen<
    SummaryUpdate & {
      sid: string;
      revision: number;
      from?: number;
      frame?: number;
      size: number;
      part?: string;
      phase: string;
      file?: Live["file"];
      command?: string | null;
      elapsed?: number;
      running?: string | null;
    }
  >("delta", ({ payload: d }) => {
    if (d.sid !== sid() || !d.sid) return;
    if (d.revision < (live.revision ?? 0)) return;
    if (
      d.revision === live.revision &&
      d.frame != null &&
      d.frame <= (live.frame ?? 0)
    )
      return;
    // A missed frame can contain only a file hint, with neither text
    // cursor moving. Recover it before accepting later text in the turn.
    if (
      d.revision === live.revision &&
      d.frame != null &&
      live.frame != null &&
      d.frame > live.frame + 1
    ) {
      attempt(pull());
      return;
    }
    const summary = mergeSummary(live, d);
    if (
      summary &&
      d.part !== undefined &&
      d.from === (d.revision === live.revision ? (live.size ?? 0) : 0)
    ) {
      setLive({
        appendStart: d.from ? (live.text?.length ?? 0) : 0,
        frame: d.frame,
        size: d.size,
        phase: d.phase,
        command:
          d.command === undefined && d.revision === live.revision
            ? live.command
            : (d.command ?? null),
        ...turnTime(d),
        ...summary,
        file:
          d.file === undefined && d.revision === live.revision
            ? live.file
            : (d.file ?? null),
        revision: d.revision,
        text: (d.from ? live.text || "" : "") + d.part,
      });
    } else attempt(pull());
  });
  await listen<{ sid: string; ok: boolean }>(
    "task-completed",
    ({ payload }) => {
      const choice = cfg.prefs.notifications;
      const background = visibleSession() !== payload.sid;
      if (choice === "off" || (choice === "background" && !background)) return;
      if (background) attempt(markUnread(payload.sid, true));
      const name = index.sessions.find((s) => s.id === payload.sid)?.title;
      notify(
        [payload.ok ? "任务已完成" : "任务未完成", name]
          .filter(Boolean)
          .join(" · "),
      );
      if (!windowActive() && !mobile) attempt(api("attention"));
    },
  );
  await listen<string>("failure", (e) => notify(e.payload));
  const loaded = await api<Config>("config");
  // Upgrade only the complete legacy DH palette. Custom colors stay untouched.
  const appearance = loaded.prefs?.appearance;
  if (
    appearance?.accent === "dh" &&
    appearance.light?.join() === "#ffffff,#202123" &&
    ["#222325,#f3f3f3", "#060607,#f3f3f3"].includes(appearance.dark?.join())
  ) {
    const { light, dark } = defaultAppearance();
    Object.assign(appearance, { light, dark });
  }
  setCfg(reconcile({ ...loaded, prefs: { ...cfg.prefs, ...loaded.prefs } }));
  setModel(cfg.default);
  await refresh();
  if (generation || draft()) return;
  const last = cfg.prefs.restore_chat && localStorage.getItem("dh.lastChat");
  const restored =
    last && index.sessions.find((s) => s.id === last && !s.archived);
  if (restored) navigate(restored);
  else {
    setPermission(cfg.prefs.permission);
    setDraft(localStorage.getItem(draftKey()) || "");
    await reload();
  }
}
const draftKey = () => `dh.draft.${sid() || "new:" + pid()}`;
let editBackup = "",
  draftTimer = 0;
async function flushBeforeExit() {
  await configSaved;
  if (sending() || edit()) throw Error("请先完成消息发送或队列编辑");
  persist();
  if (draft() && localStorage.getItem(draftKey()) !== draft())
    throw Error("草稿尚未保存");
}
export async function quit() {
  if (!(await leaveFile())) return;
  await flushBeforeExit();
  await api("exit_app");
}
export async function prepareRestart() {
  if (dirtyFile() || settings()) throw Error("请先保存编辑内容并退出设置");
  if (index.sessions.some((s) => s.pending || s.running) || live.phase)
    throw Error("请先结束任务并处理待发队列");
  await flushBeforeExit();
}
function persist() {
  clearTimeout(draftTimer);
  if (edit()) return;
  try {
    if (draft()) localStorage.setItem(draftKey(), draft());
    else localStorage.removeItem(draftKey());
    return true;
  } catch {
    notify("本地草稿空间不足，请先复制或缩短当前草稿");
    return false;
  }
}
function rememberChat(id: string) {
  try {
    localStorage.setItem("dh.lastChat", id);
  } catch {
    // A full draft store must not turn an accepted send into a failed send.
    notify("本地空间不足，未能记住最近打开的聊天");
  }
}
export function input(value: string) {
  setDraft(value);
  clearTimeout(draftTimer);
  draftTimer = window.setTimeout(persist, 450);
}
window.addEventListener("pagehide", persist);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) persist();
  else if (native) schedule("");
});
export async function navigate(session?: Session, projectId = "", panel = "") {
  if (edit()) return notify("请先保存或取消队列编辑");
  if (!(await leaveFile())) return;
  openChat(session, projectId, panel);
}
function openChat(session?: Session, projectId = "", panel = "") {
  if (!persist()) return;
  generation++;
  batch(() => {
    hideSidebar();
    setSid(session?.id || "");
    setPid(session?.project || projectId);
    const available =
      session && cfg.models.some((m) => enabled(m) && m.id === session.model);
    setModel(available ? session.model : cfg.default);
    setRole("");
    setAutoDelegate(session?.auto_delegate ?? true);
    setPermission(
      session && cfg.prefs.permission === "full" ? "ask" : cfg.prefs.permission,
    );
    if (session) rememberChat(session.id);
    setPopup("");
    setSettings("");
    setFileRequest(undefined);
    setDrawer(panel);
    setDraft(localStorage.getItem(draftKey()) || "");
    setPage({ items: [], more: false, queue: [], todos: [], goal: null });
    setLive({
      running: null,
      frame: 0,
      size: 0,
      summarySize: 0,
      command: null,
      startedAt: undefined,
      elapsed: null,
      summary: null,
      file: null,
      text: null,
      phase: null,
      revision: 0,
      appendStart: undefined,
      requests: [],
    });
  });
  if (session && visibleSession() === session.id)
    attempt(markUnread(session.id, false));
  if (native) attempt(reload());
}
export const [queuePending, setQueuePending] = createSignal(false);
export async function queue(op: string, id = "", extra: object = {}) {
  const source = sid();
  if (
    queuePending() ||
    (edit() && !["save", "release", "pause", "resume"].includes(op))
  )
    throw Error("请先完成队列编辑");
  if (op === "hold" && sending()) return;
  setQueuePending(true);
  try {
    const value = await api<string>("queue", {
      op,
      id,
      sid: source,
      running: live.running,
      ...extra,
    });
    if (op === "hold") {
      if (source !== sid() || edit() || !persist()) {
        await api("queue", { sid: source, id, op: "release" });
        return;
      }
      editBackup = draft();
      batch(() => {
        setEdit(id);
        setDraft(value);
      });
      document
        .querySelector<HTMLTextAreaElement>("#prompt")
        ?.focus({ preventScroll: true });
    } else if ((op === "release" || op === "save") && edit() === id) {
      batch(() => {
        setEdit("");
        setDraft(editBackup);
      });
      editBackup = "";
    }
    if (source === sid()) await reload();
  } finally {
    setQueuePending(false);
  }
}
export const [sending, setSending] = createSignal(false);
export async function setDispatch(auto: boolean) {
  const session = current(),
    source = sid();
  if (session) await sessionAction(session, "dispatch", { value: auto });
  if (source === sid()) {
    setAutoDelegate(auto);
    setRole("");
    setPopup("");
  }
}
export async function compactSession(id: string) {
  if (!id) throw Error("当前聊天还没有可压缩的历史");
  if (
    !(await ask(
      "压缩上下文？",
      "将使用此聊天的模型生成摘要并消耗额外 Token，原始消息仍会保留。",
      "开始压缩",
    ))
  )
    return false;
  const message = await api<string>("session", { sid: id, op: "compact" });
  notify(message);
  await refresh();
  return true;
}
export async function send(reverse = false, workflow?: string) {
  if (sending() || queuePending() || (!workflow && !draft().trim())) return;
  if (workflow && edit()) throw Error("请先完成队列编辑");
  const body = workflow ?? draft(),
    gen = generation,
    source = sid();
  if (!edit() && body.trim() === "/compact") {
    if (!(await compactSession(source))) return;
    if (gen === generation && body === draft()) input("");
    return;
  }
  setSending(true);
  try {
    if (edit()) {
      await queue("save", edit(), { body });
      return;
    }
    if (!selected())
      return notify(cfg.models.some(enabled) ? "请先选择模型" : "暂无可用模型");
    const sentDraft = draftKey(),
      target = source || uuid();
    const explicitFlow =
      !!workflow ||
      /^\/(workflow|run|run-workflow|team|swarm|grill-me|grill|plan)\s/.test(
        body.trimStart(),
      );
    const now =
      !explicitFlow &&
      !!live.running &&
      !current()?.paused &&
      reverse !== (cfg.prefs.delivery === "now");
    await api("send", {
      id: uuid(),
      sid: target,
      watch: ++loadId,
      project: pid(),
      model: model(),
      effort: effort(),
      role: explicitFlow ? "" : role(),
      auto_delegate: autoDelegate(),
      permission: permission(),
      delivery: now ? "now" : "queue",
      running: live.running,
      body,
    });
    if (gen === generation) {
      if (!workflow && body === draft()) setDraft("");
      if (!source) localStorage.removeItem(draftKey());
      if (!source)
        window.dispatchEvent(
          new CustomEvent("dh-first-turn", { detail: target }),
        );
      setSid(target);
      persist();
      rememberChat(target);
      if (!workflow) setRole("");
      setPopup("");
      await Promise.all([refresh(), reload()]);
    } else {
      // Navigation persisted the old input while the send was in flight. Only
      // clear that exact accepted draft; never touch a replacement typed later.
      if (!workflow && localStorage.getItem(sentDraft) === body) {
        localStorage.removeItem(sentDraft);
        if (draftKey() === sentDraft && draft() === body) setDraft("");
      }
      await refresh();
    }
  } finally {
    setSending(false);
  }
}
export async function deleteArchived(
  rows: Session[],
  project: string | null,
  label: string,
) {
  const ids = rows.map((s) => s.id);
  if (!ids.length || rows.some((s) => !s.archived)) return;
  if (
    !(await ask(
      "删除归档聊天？",
      `将永久删除${label}的聊天记录、草稿和专属生成文件。保留项目文件、另存副本和其他聊天引用的文件。`,
      "永久删除",
      true,
    ))
  )
    return;
  await api("delete_archived", { ids, project });
  for (const id of ids) {
    forgetReply(id);
    window.dispatchEvent(new CustomEvent("dh-close-session", { detail: id }));
    localStorage.removeItem(`dh.draft.${id}`);
  }
  if (ids.includes(localStorage.getItem("dh.lastChat") || ""))
    localStorage.removeItem("dh.lastChat");
  await refresh();
  notify(`已删除 ${ids.length} 个归档聊天`);
}
export async function sessionAction(
  s: Session,
  op: string,
  extra: object = {},
) {
  if (op === "unread" && "value" in extra && typeof extra.value === "boolean")
    return markUnread(s.id, extra.value);
  const closing = op === "archive" || op === "delete";
  if (
    op === "delete" &&
    !(await ask(
      "删除聊天？",
      `「${s.title}」的消息、草稿和专属生成文件将被永久删除。保留项目文件、另存副本和其他聊天引用的文件。`,
      "永久删除",
      true,
    ))
  )
    return;
  if (closing && sid() === s.id) {
    if (edit() || sending()) throw Error("请先结束编辑或等待发送完成");
    if (!(await leaveFile()) || (op === "archive" && !persist())) return;
  }
  const gen = generation;
  await api("session", { sid: s.id, op, ...extra });
  if (closing) {
    forgetReply(s.id);
    window.dispatchEvent(new CustomEvent("dh-close-session", { detail: s.id }));
    if (sid() === s.id && gen === generation) {
      if (op === "delete") setDraft("");
      openChat(undefined, s.project);
    }
    if (localStorage.getItem("dh.lastChat") === s.id)
      localStorage.removeItem("dh.lastChat");
    if (op === "delete") localStorage.removeItem(`dh.draft.${s.id}`);
    notify(op === "delete" ? "聊天已删除" : "已归档，可从设置中恢复");
  }
  await refresh();
}
export async function addProject(item: Partial<Project> = {}, panel = "") {
  const next = await api<Project | null>("project", { item });
  if (next) {
    await refresh();
    await navigate(undefined, next.id, panel);
  }
}
// A manual effort selection belongs to this desktop profile. Queue entries
// still snapshot the effective value at send time. Only explicit reset clears it.
let selectionSaved = Promise.resolve(),
  selectionRevision = 0;
export function chooseModel(
  id: string,
  level?: string | null,
  keepOpen = false,
) {
  const s = current();
  const previous = model();
  const revision = ++selectionRevision;
  if (level !== undefined) {
    setEffortOverride(level);
    try {
      if (level === null) localStorage.removeItem("dh.effort");
      else localStorage.setItem("dh.effort", level);
    } catch {
      notify("未能保存思考强度，本次运行期间仍然有效");
    }
  }
  setModel(id);
  const value = effort();
  if (!keepOpen) setPopup("");
  if (s)
    selectionSaved = selectionSaved
      .then(() => sessionAction(s, "model", { model: id, effort: value }))
      .catch((e) => {
        if (revision === selectionRevision && s.id === sid() && model() === id)
          setModel(previous);
        notify(e);
      });
}
export async function branch(
  s: Session,
  change?: { before: number; body: string } | { through: number },
) {
  if (sending() || edit() || s.running || s.pending)
    throw Error("请先结束任务并处理队列");
  if (change && (sid() !== s.id || ("before" in change && !selected())))
    throw Error("请先选择当前会话的模型");
  if (!(await leaveFile())) return;
  setSending(true);
  const gen = generation;
  try {
    let target = uuid();
    await selectionSaved;
    if (gen !== generation) return;
    if (change && "before" in change) {
      await api("send", {
        ...change,
        id: uuid(),
        sid: target,
        source: s.id,
        project: s.project,
        model: model(),
        effort: effort(),
        permission: permission(),
        role: "",
        auto_delegate: autoDelegate(),
        delivery: "queue",
      });
    } else
      target = await api<string>("session", {
        sid: s.id,
        op: "fork",
        ...change,
      });
    await refresh();
    const created = index.sessions.find((x) => x.id === target);
    if (gen === generation && created) openChat(created);
    else notify("已在侧栏创建分支");
  } finally {
    setSending(false);
  }
}
