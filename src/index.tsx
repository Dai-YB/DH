import { tr, language } from "./locale";
import { render } from "solid-js/web";
import { watchMenu } from "./menuDismiss";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  lazy,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import {
  Pin,
  PinOff,
  Archive,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FileDiff,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Globe,
  Minus,
  PanelLeft,
  PanelRight,
  PenLine,
  Plus,
  Puzzle,
  Search,
  Server,
  Settings2,
  Smartphone,
  Square,
  SquarePen,
  Trash2,
  X,
  Share as ShareIcon,
  Workflow,
  ListFilter,
} from "lucide-solid";
import {
  addProject,
  api,
  attempt,
  cfg,
  compactLayout,
  hideSidebar,
  mobile,
  platform,
  modifier,
  current,
  drawer,
  index,
  init,
  live,
  native,
  navigate,
  notify,
  pid,
  popup,
  quit,
  refresh,
  setRequestAnswer,
  sessionAction,
  setDrawer,
  setPopup,
  setSettings,
  setPermission,
  savePreferences,
  setSidebar,
  setToast,
  settings,
  sidebar,
  sid,
  toast,
  type Session,
} from "./state";
import { Chat } from "./Chat";
import { SessionMenu } from "./SessionMenu";
import { ReferenceDialog, TaskCopies } from "./References";
import { Updates, UpdateBadge, showUpdates, startUpdates } from "./Updates";
import "@luzixu/harmonyos-sans";
import "./style.css";
import "./conversation.css";
import "./desktop.css";
import "./design.css";
import "./insights.css";
import "./midnight.css";
import { Share } from "./Share";
import { ProjectPicker } from "./Projects";
import { WorkflowForm } from "./Workflow";
import { Recovery } from "./Recovery";
import { CommandHelp } from "./Commands";
import { useAppearance } from "./appearance";
const PhoneControl = lazy(() => import("./PhoneSettings"));
type PhoneState = { active: boolean; paired?: boolean; reconnecting?: boolean };
const [phoneBadge, setPhoneBadge] = createSignal<"" | "online" | "retry">("");
const [phoneRevision, setPhoneRevision] = createSignal(0);
let phoneSnapshot: "retry" | "online" | "pairing" | "off" | undefined;
function updatePhoneBadge(state: PhoneState) {
  // Keep account, codes and pairing links out of shared UI state.
  const snapshot = state.reconnecting
    ? "retry"
    : !state.active
      ? "off"
      : state.paired
        ? "online"
        : "pairing";
  if (phoneSnapshot === snapshot) return false;
  phoneSnapshot = snapshot;
  setPhoneBadge(snapshot === "retry" || snapshot === "online" ? snapshot : "");
  return true;
}
function trackPhone() {
  if (!native || mobile || platform.os !== "windows") return;
  let disposed = false;
  const subscription = listen<PhoneState>("phone-status", ({ payload }) => {
    if (disposed) return;
    if (updatePhoneBadge(payload)) setPhoneRevision((n) => n + 1);
  });
  // Subscribe first, then hydrate once. A late snapshot must not undo an event.
  void subscription
    .catch(() => {})
    .then(async () => {
      if (disposed || phoneSnapshot !== undefined) return;
      const initial = await api<PhoneState>("phone", { action: "status" });
      if (!disposed && phoneSnapshot === undefined && initial)
        updatePhoneBadge(initial);
    })
    .catch(() => {});
  onCleanup(() => {
    disposed = true;
    void subscription.then((unlisten) => unlisten()).catch(() => {});
  });
}
const Settings = lazy(() =>
  import("./Settings").then((m) => ({ default: m.Settings })),
);
const Workspace = lazy(() =>
  import("./Workspace").then((m) => ({ default: m.Workspace })),
);
let requestedPanel = "";
const [chosen, select] = createSignal<Session>(),
  [projectAction, setProjectAction] = createSignal("");
import { leaveFile } from "./state";
import { Confirm, confirming } from "./Confirm";
import { hasBrowser, trackBrowser } from "./browserState";
async function showSettings(id: string) {
  if (!(await leaveFile())) return;
  hideSidebar();
  setPopup("");
  setDrawer("");
  setSettings(id);
}
async function work(id: string) {
  if (!(await leaveFile())) return;
  hideSidebar();
  setPopup("");
  setSettings("");
  if (!pid() && id !== "browser") {
    requestedPanel = id;
    setPopup("projects");
    return;
  }
  setDrawer(drawer() === id ? "" : id);
}
let menuAnchor: DOMRect;
function rowOptions(s: Session, button: HTMLElement) {
  menuAnchor = button.getBoundingClientRect();
  select(s);
  setPopup("session");
}
const activeJobs = () => index.sessions.filter((s) => s.running || s.pending);
const titleNotice = () =>
  !!toast() &&
  !compactLayout() &&
  !settings() &&
  !popup() &&
  !confirming() &&
  toast().length <= 48 &&
  !toast().includes("\n");
function Notice() {
  return (
    <button
      class="toast"
      title={toast()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => setToast("")}
    >
      <span aria-live="polite">{toast()}</span>
      <X />
    </button>
  );
}
function Titlebar() {
  const [menu, setMenu] = createSignal("");
  createEffect(() => {
    if (!menu()) return;
    const close = () => setMenu("");
    watchMenu((el) => !!el.closest(".titlebar .menu:has(.popover)"), close);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", escape, true);
    onCleanup(() => window.removeEventListener("keydown", escape, true));
  });
  const win =
    native && !mobile && platform.os !== "macos" ? getCurrentWindow() : null;
  const trayOnClose = !!win && platform.os === "windows";
  let closing = false;
  function requestExit() {
    if (closing || confirming()) return;
    closing = true;
    attempt(
      quit().finally(() => {
        closing = false;
      }),
    );
  }
  if (win && trayOnClose) {
    attempt(
      win.onCloseRequested((event) => {
        event.preventDefault();
        requestExit();
      }),
    );
  }
  const options: Record<string, [string, () => void][]> = {
    文件: [
      [`新聊天  ${modifier} + N`, () => navigate()],
      ["打开项目", () => attempt(addProject())],
      [`设置  ${modifier} + ,`, () => showSettings("general")],
    ],
    编辑: [[`搜索聊天  ${modifier} + K`, () => setPopup("search")]],
    视图: [
      [
        "显示 / 隐藏侧栏",
        async () => {
          if (settings() && !(await leaveFile())) return;
          setSettings("");
          setSidebar(!sidebar());
        },
      ],
      ["项目文件", () => work("files")],
      ["后台任务", () => setPopup("tasks")],
      ["代码审查", () => work("git")],
      ["使用统计", () => showSettings("usage")],
    ],
    帮助: [
      ["发送与快捷键", () => showSettings("general")],
      ["键盘快捷键", () => showSettings("keyboard")],
      ["外观", () => showSettings("appearance")],
    ],
  };
  if (platform.updates) options.帮助.push(["检查更新", showUpdates]);
  options.帮助.push(
    ["关于 DH", () => setPopup("about")],
  );
  if (trayOnClose) options.文件.push(["退出 DH", requestExit]);
  return (
    <Show
      when={!compactLayout()}
      fallback={
        <Show when={!settings()}>
          <header class="phone-header row">
            <button
              aria-label={tr("切换侧栏")}
              aria-expanded={sidebar()}
              onClick={() => setSidebar(!sidebar())}
            >
              <PanelLeft />
            </button>
            <button
              class="spacer ellipsis"
              disabled={!current()}
              onClick={(e) => {
                const s = current();
                if (s) rowOptions(s, e.currentTarget);
              }}
            >
              {current()?.title || "DH"}
            </button>
            <button aria-label={tr("项目文件")} onClick={() => work("files")}>
              <PanelRight />
            </button>
            <button aria-label={tr("新聊天")} onClick={() => navigate()}>
              <SquarePen />
            </button>
          </header>
        </Show>
      }
    >
      <header class="titlebar" data-tauri-drag-region>
        <Show when={!settings()}>
          <button
            title={tr("切换侧栏")}
            aria-expanded={sidebar()}
            onClick={() => setSidebar(!sidebar())}
          >
            <PanelLeft />
          </button>
        </Show>
        <UpdateBadge />
        <For each={Object.keys(options)}>
          {(name) => (
            <div class="menu">
              <button
                aria-expanded={menu() === name}
                onClick={() => setMenu(menu() === name ? "" : name)}
              >
                {tr(name)}
              </button>
              <Show when={menu() === name}>
                <div class="dismiss" onClick={() => setMenu("")} />
                <div class="popover">
                  <For each={options[name]}>
                    {([label, action]) => (
                      <button
                        onClick={() => {
                          setMenu("");
                          action();
                        }}
                      >
                        {tr(label)}
                      </button>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          )}
        </For>
        <span class="spacer ellipsis title-notice" data-tauri-drag-region>
          <Show when={titleNotice()}>
            <Notice />
          </Show>
        </span>
        <Show when={win}>
          <div class="row windows">
            <button title={tr("最小化")} onClick={() => win?.minimize()}>
              <Minus />
            </button>
            <button
              title={tr("最大化或还原")}
              onClick={() => win?.toggleMaximize()}
            >
              <Square size={13} />
            </button>
            <button
              title={tr(trayOnClose ? "最小化到系统托盘" : "关闭")}
              onClick={() =>
                trayOnClose ? attempt(api("hide_to_tray")) : win?.close()
              }
            >
              <X />
            </button>
          </div>
        </Show>
      </header>
    </Show>
  );
}
function SessionRow(p: { item: Session }) {
  const s = p.item;
  return (
    <div
      class="session-line row"
      classList={{ active: s.id === sid() }}
      onContextMenu={(e) => {
        e.preventDefault();
        menuAnchor = new DOMRect(e.clientX, e.clientY, 0, 0);
        select(s);
        setPopup("session");
      }}
      onKeyDown={(e) => {
        if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
          e.preventDefault();
          rowOptions(s, e.currentTarget);
        }
      }}
    >
      <button
        class="spacer"
        aria-current={s.id === sid() ? "page" : undefined}
        title={s.title}
        aria-keyshortcuts="Shift+F10"
        onClick={() => {
          if (sid() === s.id) {
            hideSidebar();
            setPopup("");
          } else attempt(navigate(s));
        }}
      >
        <Show when={s.pinned}>
          <Pin size={13} />
        </Show>
        <Show when={s.unread}>
          <span class="dot" title="未读" />
        </Show>
        <span class="ellipsis">{s.title}</span>
        <Show
          when={live.waiting.includes(s.id)}
          fallback={
            <Show when={s.running || s.pending}>
              <span
                class="session-progress"
                role="img"
                aria-label={tr("进行中")}
              />
            </Show>
          }
        >
          <span class="wait">待确认</span>
        </Show>
      </button>
      <div class="session-quick">
        <button
          title={tr(s.pinned ? "取消置顶" : "置顶聊天")}
          aria-pressed={!!s.pinned}
          onClick={() => attempt(sessionAction(s, "pin", { value: !s.pinned }))}
        >
          <Show when={s.pinned} fallback={<Pin />}>
            <PinOff />
          </Show>
        </button>
        <button
          title={tr("归档聊天")}
          disabled={
            !!(s.running || s.pending || (sid() === s.id && live.phase))
          }
          onClick={() => attempt(sessionAction(s, "archive"))}
        >
          <Archive />
        </button>
      </div>
      <button
        class="session-more"
        title={tr("聊天选项")}
        onClick={(e) => rowOptions(s, e.currentTarget)}
      >
        <Ellipsis />
      </button>
    </div>
  );
}
function storedIds() {
  try {
    const ids = JSON.parse(localStorage.getItem("dh.folded") || "[]");
    if (Array.isArray(ids))
      return ids.filter((x): x is string => typeof x === "string");
  } catch {
    /* Ignore an invalid local preference. */
  }
  return [];
}
const [closed, setClosed] = createSignal<string[]>(storedIds()),
  [showProjects, setShowProjects] = createSignal(
    localStorage.getItem("dh.projects") !== "closed",
  ),
  [showRecent, setShowRecent] = createSignal(
    localStorage.getItem("dh.recent") !== "closed",
  ),
  [expandedProjects, setExpandedProjects] = createSignal<string[]>([]),
  [tasksOnly, setTasksOnly] = createSignal(false),
  [filterOpen, setFilterOpen] = createSignal(false),
  [scope, setScope] = createSignal(""),
  [status, setStatus] = createSignal("all"),
  [limit, setLimit] = createSignal(60);
function Side() {
  createEffect(() => {
    localStorage.setItem("dh.folded", JSON.stringify(closed()));
    localStorage.setItem("dh.projects", showProjects() ? "open" : "closed");
    localStorage.setItem("dh.recent", showRecent() ? "open" : "closed");
  });
  createEffect(() => {
    if (
      scope() &&
      scope() !== "*" &&
      !index.projects.some((p) => p.id === scope())
    )
      setScope("");
  });
  const statuses: Record<string, string> = {
    all: "全部状态",
    unread: "未读",
    pinned: "已置顶",
    busy: "进行中",
    waiting: "待确认",
    paused: "已暂停",
  };
  const filtered = () => status() !== "all" || scope() !== "" || tasksOnly();
  const list = createMemo(() =>
    index.sessions.filter(
      (s) => !s.archived && (!tasksOnly() || s.running || s.pending),
    ),
  );
  const recent = createMemo(() =>
    list().filter((s) => {
      if (scope() !== "*" && s.project !== scope()) return false;
      switch (status()) {
        case "unread":
          return s.unread;
        case "pinned":
          return s.pinned;
        case "busy":
          return s.running || s.pending;
        case "waiting":
          return live.waiting.includes(s.id);
        case "paused":
          return s.paused;
        default:
          return true;
      }
    }),
  );
  const grouped = createMemo(() => {
    const by = new Map<string, Session[]>();
    for (const s of list()) {
      const arr = by.get(s.project) || [];
      arr.push(s);
      by.set(s.project, arr);
    }
    return by;
  });
  return (
    <aside class="side">
      <div class="row brand">
        <button title={tr("关于 DH")} onClick={() => setPopup("about")}>
          <img src="/dh.svg" alt="" />
          DH
        </button>
        <div class="spacer" />
        <button
          title="只显示有任务的聊天"
          classList={{ active: tasksOnly() }}
          aria-pressed={tasksOnly()}
          onClick={() => {
            setTasksOnly(!tasksOnly());
            setStatus("all");
          }}
        >
          <ListFilter />
        </button>
        <button
          title={`搜索聊天 (${modifier}+K)`}
          onClick={() => setPopup("search")}
        >
          <Search />
        </button>
      </div>
      <nav>
        <button
          classList={{ active: !sid() && !pid() }}
          onClick={() => navigate()}
        >
          <SquarePen />
          {tr("新聊天")}
        </button>
        <Show when={!mobile}>
          <button onClick={() => work("git")}>
            <FileDiff />
            {tr("代码审查")}
          </button>
        </Show>
        <button onClick={() => showSettings("skills")}>
          <Puzzle />
          {tr("技能")}
        </button>
        <button onClick={() => setPopup("workflow")}>
          <Workflow />
          {tr("工作流")}
        </button>
      </nav>
      <div class="scrollside">
        <div class="subhead row">
          <button
            class="spacer section-toggle"
            aria-expanded={showProjects()}
            onClick={() => setShowProjects(!showProjects())}
          >
            {tr("项目")}
            <ChevronDown />
          </button>
          <button
            title={tr("添加项目")}
            onClick={() => {
              setShowProjects(true);
              if (mobile) setPopup("projects");
              else attempt(addProject());
            }}
          >
            <FolderPlus />
          </button>
        </div>
        <Show when={showProjects()}>
          <For
            each={index.projects}
            fallback={
              <button
                class="muted"
                onClick={() =>
                  mobile ? setPopup("projects") : attempt(addProject())
                }
              >
                <Plus />
                {tr("添加项目")}
              </button>
            }
          >
            {(p) => {
              const folded = () => closed().includes(p.id);
              return (
                <div class="project-row">
                  <div class="row">
                    <button
                      class="spacer"
                      title={p.path}
                      aria-expanded={!folded()}
                      onClick={() =>
                        setClosed(
                          folded()
                            ? closed().filter((v) => v !== p.id)
                            : [...closed(), p.id],
                        )
                      }
                    >
                      {p.host ? (
                        <Server />
                      ) : folded() ? (
                        <Folder />
                      ) : (
                        <FolderOpen />
                      )}
                      <span class="ellipsis">{p.name}</span>
                    </button>
                    <button
                      class="appear"
                      title="项目选项"
                      onClick={() => {
                        setProjectAction(p.id);
                        setPopup("project-action");
                      }}
                    >
                      <Ellipsis />
                    </button>
                    <button
                      class="appear"
                      title="新建项目聊天"
                      onClick={() => navigate(undefined, p.id)}
                    >
                      <SquarePen />
                    </button>
                  </div>
                  <Show when={!folded()}>
                    <div class="nested">
                      <For
                        each={(grouped().get(p.id) || []).slice(
                          0,
                          expandedProjects().includes(p.id) ? undefined : 8,
                        )}
                        fallback={
                          <button
                            class="muted"
                            onClick={() => navigate(undefined, p.id)}
                          >
                            新建聊天
                          </button>
                        }
                      >
                        {(s) => <SessionRow item={s} />}
                      </For>
                      <Show when={(grouped().get(p.id)?.length || 0) > 8}>
                        <button
                          class="small"
                          onClick={() =>
                            setExpandedProjects((ids) =>
                              ids.includes(p.id)
                                ? ids.filter((id) => id !== p.id)
                                : [...ids, p.id],
                            )
                          }
                        >
                          {expandedProjects().includes(p.id)
                            ? "收起"
                            : `查看全部 (${grouped().get(p.id)?.length})`}
                        </button>
                      </Show>
                    </div>
                  </Show>
                </div>
              );
            }}
          </For>
        </Show>
        <div class="subhead row">
          <button
            class="spacer section-toggle"
            aria-expanded={showRecent()}
            onClick={() => setShowRecent(!showRecent())}
          >
            {tr("最近")}
            {tasksOnly()
              ? " · 进行中"
              : status() !== "all"
                ? ` · ${statuses[status()]}`
                : ""}
            <Show when={scope()}>
              <span class="ellipsis">
                {" "}
                ·{" "}
                {scope() === "*"
                  ? "全部"
                  : index.projects.find((p) => p.id === scope())?.name}
              </span>
            </Show>
            <ChevronDown />
          </button>
          <Show when={filtered()}>
            <button
              title="清除筛选"
              onClick={() => {
                setScope("");
                setStatus("all");
                setTasksOnly(false);
                setLimit(60);
              }}
            >
              <X size={14} />
            </button>
          </Show>
          <button
            title="筛选最近聊天"
            aria-expanded={showRecent() && filterOpen()}
            classList={{ active: filtered() || (showRecent() && filterOpen()) }}
            onClick={() => {
              setFilterOpen(!showRecent() || !filterOpen());
              setShowRecent(true);
            }}
          >
            <ListFilter />
          </button>
        </div>
        <Show when={showRecent()}>
          <Show when={filterOpen()}>
            <div class="recent-filter">
              <select
                aria-label="最近聊天的项目"
                value={scope()}
                onChange={(e) => {
                  setScope(e.currentTarget.value);
                  setLimit(60);
                }}
              >
                <option value="">{tr("独立会话")}</option>
                <option value="*">全部项目与会话</option>
                <For each={index.projects}>
                  {(p) => (
                    <option value={p.id}>
                      {p.name}
                      {p.host && ` · ${p.host}`}
                    </option>
                  )}
                </For>
              </select>
              <select
                aria-label="最近聊天的状态"
                value={status()}
                onChange={(e) => {
                  setStatus(e.currentTarget.value);
                  setTasksOnly(false);
                  setLimit(60);
                }}
              >
                <For each={Object.entries(statuses)}>
                  {([value, name]) => <option value={value}>{name}</option>}
                </For>
              </select>
            </div>
          </Show>
          <For
            each={recent().slice(0, limit())}
            fallback={
              <p class="empty-text">
                {filtered() || tasksOnly() ? "没有符合条件的聊天" : "暂无聊天"}
              </p>
            }
          >
            {(s) => <SessionRow item={s} />}
          </For>
          <Show when={recent().length > limit()}>
            <button onClick={() => setLimit(limit() + 60)}>加载更多</button>
          </Show>
        </Show>
      </div>
      <Show when={platform.os === "windows" && !mobile}>
        <button
          class="bottom-settings phone-entry"
          aria-label={tr("手机控制")}
          aria-describedby={phoneBadge() ? "phone-indicator" : undefined}
          aria-haspopup="dialog"
          aria-expanded={popup() === "phone"}
          onClick={() => setPopup("phone")}
        >
          <Smartphone />
          <span class="ellipsis">{tr("手机控制")}</span>
          <Show when={phoneBadge()}>
            <span
              id="phone-indicator"
              class="phone-badge"
              data-state={phoneBadge()}
              role="status"
            >
              {language() === "en"
                ? phoneBadge() === "retry"
                  ? "Retrying"
                  : "Online"
                : phoneBadge() === "retry"
                  ? "重连中"
                  : "已连接"}
            </span>
          </Show>
        </button>
      </Show>
      <button class="bottom-settings" onClick={() => showSettings("general")}>
        <Settings2 />
        {tr("设置")}
      </button>
    </aside>
  );
}
function Modal() {
  let panel!: HTMLElement;
  const previous = document.activeElement;
  onMount(() => {
    const close = panel.querySelector<HTMLButtonElement>(".close")!;
    const field = panel.querySelector<HTMLElement>(
      "[autofocus]:not(:disabled)",
    );
    (field ?? close).focus({ preventScroll: true });
    function cycle(e: KeyboardEvent) {
      if (e.key !== "Tab" || e.defaultPrevented || confirming()) return;
      const buttons = [
        ...panel.querySelectorAll<HTMLElement>(
          "button, input, select, textarea, summary, a[href], [tabindex]",
        ),
      ].filter(
        (el) =>
          el.tabIndex >= 0 &&
          !el.matches(":disabled") &&
          el.getClientRects().length,
      );
      const first = buttons[0] ?? close,
        last = buttons.at(-1) ?? close;
      if (
        !panel.contains(document.activeElement) ||
        document.activeElement === (e.shiftKey ? first : last)
      ) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    }
    window.addEventListener("keydown", cycle);
    onCleanup(() => {
      window.removeEventListener("keydown", cycle);
      if (
        previous instanceof HTMLElement &&
        previous.isConnected &&
        (panel.contains(document.activeElement) ||
          document.activeElement === document.body)
      )
        previous.focus({ preventScroll: true });
    });
  });
  const [query, setQuery] = createSignal(""),
    [title, setTitle] = createSignal(chosen()?.title || ""),
    [hits, setHits] = createSignal(new Set<string>()),
    [searching, setSearching] = createSignal(false),
    [limit, setLimit] = createSignal(100);
  let searchId = 0,
    timer = 0,
    scanning = false,
    ready = false;
  onCleanup(() => {
    clearTimeout(timer);
    ready = false;
    searchId++;
  });
  async function scan() {
    if (scanning) return;
    scanning = true;
    try {
      while (ready) {
        ready = false;
        const seq = searchId;
        try {
          const results = await api<string[]>("search", { term: query() });
          if (seq === searchId) setHits(new Set(results));
        } catch (e) {
          if (seq === searchId) notify(e);
        } finally {
          if (seq === searchId) setSearching(false);
        }
      }
    } finally {
      scanning = false;
    }
  }
  function search(value: string) {
    const term = value.trim();
    if (term === query()) return;
    clearTimeout(timer);
    searchId++;
    ready = false;
    setQuery(term);
    setLimit(100);
    setHits(new Set<string>());
    setSearching(!!term && native);
    if (searching())
      timer = window.setTimeout(() => {
        ready = true;
        attempt(scan());
      }, 230);
  }
  const tasks = createMemo(() => {
    if (popup() === "tasks") return activeJobs();
    if (popup() !== "search") return [];
    const term = query().toLowerCase(),
      matches = hits();
    return index.sessions.filter(
      (x) =>
        !x.archived &&
        (!term || matches.has(x.id) || x.title.toLowerCase().includes(term)),
    );
  });
  return (
    <div
      class="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setPopup("");
      }}
    >
      <section
        ref={panel}
        class="modal"
        classList={{
          "workflow-modal": popup() === "workflow",
          "share-modal": popup() === "share",
          "trajectory-dialog": popup() === "reference",
        }}
        role="dialog"
        aria-modal="true"
      >
        <button
          class="close"
          aria-label="关闭弹窗"
          onClick={() => setPopup("")}
        >
          <X />
        </button>
        <Show when={popup() === "share"}>
          <Share />
        </Show>
        <Show when={popup() === "full-access" || popup() === "default-full"}>
          <h2>启用完全访问？</h2>
          <p>
            {mobile || cfg.prefs.files_only
              ? "智能体可以不经逐次确认写入当前项目的文件。仅限项目文件模式下不会开放命令执行、Git、MCP 和钩子。"
              : cfg.prefs.sandbox
                ? "智能体可直接写入原项目文件。PowerShell 命令只在临时副本中运行，改动不会回写。Git、MCP、钩子和窗口控制均不开放。"
                : "智能体将无需逐次确认即可写入文件、执行命令、调用 MCP 和运行已启用的钩子。命令可能影响项目以外的文件和网络。"}
          </p>
          <p>
            {popup() === "default-full"
              ? "此设置会保留到下次启动，并应用于此后所有新聊天。"
              : "仅用于当前聊天接下来发送的消息。已排队和运行中的任务权限不变。"}
          </p>
          <div class="row">
            <span class="spacer" />
            <button onClick={() => setPopup("")}>{tr("取消")}</button>
            <button
              class="primary pill"
              onClick={() => {
                if (popup() === "default-full")
                  attempt(savePreferences({ permission: "full" }));
                else setPermission("full");
                setPopup("");
              }}
            >
              启用完全访问
            </button>
          </div>
        </Show>
        <Show when={popup() === "project-action"}>
          <h2>项目选项</h2>
          <p>
            移除「{index.projects.find((p) => p.id === projectAction())?.name}
            」会解除聊天关联并删除该项目的记忆文件。保留项目源文件、历史聊天和全局记忆。
          </p>
          <button
            class="danger pill"
            onClick={() =>
              attempt(
                api("unpin", { project: projectAction() }).then(async () => {
                  await refresh();
                  if (pid() === projectAction()) navigate();
                  setPopup("");
                }),
              )
            }
          >
            从工作台移除
          </button>
        </Show>
        <Show when={["tasks", "search"].includes(popup())}>
          <h2>{popup() === "tasks" ? "后台任务" : "搜索聊天"}</h2>
          <Show when={popup() === "search"}>
            <input
              autofocus
              placeholder="搜索标题和聊天内容"
              aria-label="搜索标题和聊天内容"
              maxlength={512}
              onInput={(e) => search(e.currentTarget.value)}
            />
            <Show when={searching()}>
              <small class="muted" role="status">
                正在搜索聊天内容…
              </small>
            </Show>
          </Show>
          <div class="choices" aria-busy={searching()}>
            <For
              each={tasks().slice(0, limit())}
              fallback={
                <Show when={!searching()}>
                  <p>
                    {popup() === "tasks"
                      ? "当前没有正在运行或排队的任务。"
                      : "没有找到聊天。"}
                  </p>
                </Show>
              }
            >
              {(s) => (
                <div class="row task-line">
                  <button class="spacer" onClick={() => navigate(s)}>
                    <span class="spacer">
                      <span class="ellipsis">{s.title}</span>
                      <small class="muted ellipsis">
                        {index.projects.find((p) => p.id === s.project)?.name ||
                          "独立会话"}
                        {live.waiting.includes(s.id)
                          ? " · 待确认"
                          : s.running
                            ? ` · ${(sid() === s.id && live.phase) || s.phase || "运行中"}`
                            : ""}
                        {s.paused ? " · 已暂停" : ""}
                        {s.pending ? " · 排队 " + s.pending : ""}
                      </small>
                    </span>
                    <ChevronRight />
                  </button>
                  <Show when={popup() === "tasks"}>
                    <Show when={s.pending}>
                      <button
                        title={s.paused ? "恢复队列" : "暂停队列"}
                        onClick={() =>
                          attempt(
                            api("queue", {
                              sid: s.id,
                              id: "",
                              op: s.paused ? "resume" : "pause",
                            }).then(refresh),
                          )
                        }
                      >
                        {s.paused ? "恢复" : "暂停"}
                      </button>
                    </Show>
                    <Show when={s.running && s.job}>
                      <TaskCopies sid={s.id} job={s.job!} />
                    </Show>
                    <Show when={s.running && s.job != null}>
                      <button
                        title="停止当前任务"
                        class="delete-action"
                        onClick={() =>
                          attempt(api("stop", { sid: s.id, running: s.job }))
                        }
                      >
                        <Square size={14} />
                      </button>
                    </Show>
                  </Show>
                </div>
              )}
            </For>
            <Show when={tasks().length > limit()}>
              <button onClick={() => setLimit(limit() + 100)}>加载更多</button>
            </Show>
          </div>
        </Show>
        <Show when={popup() === "reference"}>
          <ReferenceDialog />
        </Show>

        <Show when={popup() === "rename" && chosen()}>
          {(s) => (
            <>
              <h2>重命名聊天</h2>
              <form
                class="row"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (title().trim())
                    attempt(
                      sessionAction(s(), "rename", {
                        title: title().trim(),
                      }).then(() => setPopup("")),
                    );
                }}
              >
                <input
                  autofocus
                  aria-label="聊天标题"
                  value={title()}
                  onInput={(e) => setTitle(e.currentTarget.value)}
                />
                <button
                  class="pill primary"
                  type="submit"
                  disabled={!title().trim()}
                >
                  {tr("保存")}
                </button>
              </form>
            </>
          )}
        </Show>
        <Show when={popup() === "recover"}>
          <Recovery />
        </Show>
        <Show when={popup() === "commands"}>
          <CommandHelp />
        </Show>
        <Show when={popup() === "workflow"}>
          <WorkflowForm configure={() => attempt(showSettings("agents"))} />
        </Show>
        <Show when={popup() === "about"}>
          <div class="about">
            <img src="/dh.svg" alt="" />
            <div>
              <h2>DH</h2>
              <p>{tr("桌面编程智能体")}</p>
            </div>
          </div>
          <Updates />
        </Show>
      </section>
    </div>
  );
}
function App() {
  if (hasBrowser) trackBrowser();
  createEffect(() => {
    document.documentElement.lang = language() === "en" ? "en" : "zh-CN";
  });
  onMount(() => {
    attempt(init());
    trackPhone();
    startUpdates();
    const viewport = window.visualViewport;
    if (!viewport) return;
    // WKWebView can shrink only the visual viewport when the keyboard opens.
    const syncViewport = () => {
      const root = document.documentElement.style;
      if (viewport.scale !== 1) return;
      // CSS handles rotation and split-screen. Only override it for keyboards
      // that shrink the visual viewport without resizing the layout viewport.
      if (viewport.height >= window.innerHeight - 1) {
        root.removeProperty("--visible-height");
        root.removeProperty("--visible-top");
      } else {
        root.setProperty("--visible-height", `${viewport.height}px`);
        root.setProperty("--visible-top", `${viewport.offsetTop}px`);
      }
    };
    syncViewport();
    window.addEventListener("resize", syncViewport);
    viewport.addEventListener("resize", syncViewport);
    viewport.addEventListener("scroll", syncViewport);
  });
  createEffect(() => {
    if (popup() || settings()) hideSidebar();
    if (popup() !== "projects") requestedPanel = "";
  });
  // Modal editors and confirmation dialogs own their own dismissal policy.
  const menuScopes: Record<string, string> = {
    more: ".composer > .popover, [data-composer-menu=more]",
    permission: ".composer > .popover, [data-composer-menu=permission]",
    roles: ".composer > .popover, [data-composer-menu=roles]",
    models: ".composer > .popover, .toolbar .model",
    "model-list": ".composer > .popover, .toolbar .model",
    todos: ".todo-anchor, .todo-sheet",
    session: ".session-actions",
  };
  createEffect(() => {
    const name = popup();
    const scope = menuScopes[name];
    if (!scope) return;
    watchMenu(
      (el) => !!el.closest(scope),
      () => {
        if (popup() === name) setPopup("");
      },
    );
  });
  useAppearance();
  const questionId = createMemo(() => live.requests[0]?.id);
  createEffect(() => {
    sid();
    questionId();
    setRequestAnswer("");
  });
  window.addEventListener("keydown", async (e) => {
    if (
      e.isComposing ||
      confirming() ||
      e.defaultPrevented ||
      document.querySelector("dialog:is(.profile-dialog,.table-dialog,.phone-login)[open]")
    )
      return;
    if (e.key === "Escape") {
      // The WebView consumes Escape after keydown to dismiss the native picker.
      if (
        CSS.supports("selector(select:open)") &&
        document.querySelector("select:open")
      )
        return;
      if (popup()) setPopup("");
      else if (compactLayout() && sidebar()) hideSidebar();
      else if (settings()) {
        if (await leaveFile()) setSettings("");
      } else if (drawer() && (await leaveFile())) setDrawer("");
      return;
    }
    if (!e.ctrlKey && !e.metaKey) return;
    switch (e.key.toLowerCase()) {
      case "k":
        setPopup("search");
        break;
      case "n":
        navigate();
        break;
      case ",":
        showSettings("general");
        break;
      case "b":
        if (settings()) return;
        setSidebar(!sidebar());
        break;
      default:
        return;
    }
    e.preventDefault();
  });
  return (
    <div
      class="app"
      classList={{
        collapsed: !sidebar(),
        compact: compactLayout(),
      }}
    >
      <Titlebar />
      <Confirm />
      <Show when={!settings()} fallback={<Settings />}>
        <div class="layout">
          <Show when={compactLayout() && sidebar()}>
            <button
              class="side-scrim"
              aria-label="收起侧栏"
              onClick={hideSidebar}
            />
          </Show>
          <Side />
          <main class="panel" inert={compactLayout() && sidebar()}>
            <div class="chat-column">
              <Show when={!compactLayout()}>
                <div class="row chat-head">
                  <Show when={current()}>
                    {(s) => (
                      <button
                        class="ellipsis"
                        title={tr("聊天选项")}
                        onClick={(e) => rowOptions(s(), e.currentTarget)}
                      >
                        {s().title}
                      </button>
                    )}
                  </Show>
                  <span class="spacer" />
                  <Show when={!mobile}>
                    <Show when={current()}>
                      <button
                        title="分享对话"
                        aria-label="分享对话"
                        onClick={() => setPopup("share")}
                      >
                        <ShareIcon />
                      </button>
                    </Show>
                    <Show when={hasBrowser}>
                      <button
                        title="内置浏览器"
                        aria-label="内置浏览器"
                        aria-pressed={drawer() === "browser"}
                        onClick={() => work("browser")}
                      >
                        <Globe />
                      </button>
                    </Show>
                    <button title="Git" onClick={() => work("git")}>
                      <GitBranch />
                    </button>
                  </Show>
                  <button
                    title={tr("项目文件")}
                    aria-label={tr("项目文件")}
                    onClick={() => work("files")}
                  >
                    <PanelRight />
                  </button>
                </div>
              </Show>
              <Chat />
            </div>
            <Show
              keyed
              when={
                drawer() &&
                (pid() || drawer() === "browser" || drawer() === "artifact")
              }
            >
              {(_project) => <Workspace />}
            </Show>
          </main>
        </div>
      </Show>
      <Show when={popup() === "phone"}>
        <PhoneControl
          revision={phoneRevision()}
          onStatus={updatePhoneBadge}
          onDismiss={() => setPopup("")}
        />
      </Show>
      <Show when={popup() === "projects"}>
        <ProjectPicker
          panel={requestedPanel}
          anchor={
            requestedPanel || compactLayout()
              ? undefined
              : document.querySelector<HTMLElement>(
                  ".project-bar button.ellipsis",
                ) || undefined
          }
        />
      </Show>
      <Show when={popup() === "session" && chosen()}>
        {(s) => <SessionMenu session={s()} anchor={menuAnchor} />}
      </Show>
      <Show when={["more", "permission", "roles", "todos"].includes(popup())}>
        <div class="dismiss" onClick={() => setPopup("")} />
      </Show>
      <Show
        keyed
        when={
          [
            "project-action",
            "full-access",
            "default-full",
            "search",
            "tasks",
            "workflow",
            "commands",
            "recover",
            "rename",
            "reference",
            "share",
            "about",
          ].includes(popup())
            ? popup()
            : ""
        }
      >
        {(_mode) => <Modal />}
      </Show>
      <Show when={toast() && !titleNotice()}>
        <Notice />
      </Show>
    </div>
  );
}
render(() => <App />, document.getElementById("root")!);
