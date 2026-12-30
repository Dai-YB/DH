import { tr, language } from "./locale";
import { LiveActivity } from "./Activity";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Show,
  onCleanup,
  onMount,
} from "solid-js";
import {
  ArrowUp,
  ArrowUpFromLine,
  ArrowDown,
  Check,
  ChevronDown,
  Folder,
  Laptop,
  Smartphone,
  X,
  Plus,
  Square,
  SquarePen,
  Server,
  ShieldCheck,
  ShieldAlert,
  Shield,
  Copy,
  SlidersHorizontal,
  Workflow,
  Paperclip,
  FileText,
  ScanText,
  ChevronRight,
  Layers3,
  RotateCcw,
  ListChecks,
  MessagesSquare,
} from "lucide-solid";
import { Activity, activities, ArtifactCards, ReplyMenu } from "./Activity";
import { fileReferences } from "./artifacts";
import { TurnRail } from "./TurnRail";
import { Markdown } from "./Markdown";
import { streamReveal } from "./streamReveal";
import { MessageParts } from "./MessageParts";
import { pastedId, referenceCommand, showReference } from "./References";
import { Queue } from "./Queue";
import {
  api,
  attempt,
  cfg,
  copyMessage,
  compactLayout,
  mobile,
  modifier,
  current,
  draft,
  edit,
  input,
  leaveFile,
  live,
  notify,
  boundedItems,
  bindDraftQuote,
  page,
  permission,
  permissions,
  popup,
  pid,
  project,
  queue,
  queuePending,
  requestAnswer as answer,
  setRequestAnswer as setAnswer,
  role,
  roles,
  send,
  sending,
  setPermission,
  setPopup,
  setRole,
  autoDelegate,
  setDispatch,
  setSettings,
  setDrawer,
  sid,
  type Item,
  type Permission,
} from "./state";
import {
  EditMessage,
  RequestFailure,
  ModelButtons,
  ModelPicker,
  modelPanelOpen,
} from "./ChatControls";
import {
  collapsePaste,
  editVisible,
  isLongPaste,
  pasteBody,
  rememberFolds,
  restoreFolds,
  unfoldPaste,
  type PasteView,
} from "./pasteCards";
import "./pasteCards.css";
import { commandPrefix, slashMenu, skillNames } from "./Commands";
import { CrewBoard } from "./Todos";
import { browserOverlay } from "./browserState";
function displayPrompt(body: string, preview = false) {
  if (!body.startsWith("/workflow ")) return body;
  try {
    const steps = JSON.parse(body.slice(10));
    if (!Array.isArray(steps) || !steps.length || steps.length > 12)
      return body;
    if (preview) return `工作流 · ${steps.length} 步 · ${steps[0].prompt}`;
    return [
      "工作流",
      ...steps.map(({ role, prompt, after, scope }, i) => {
        const dependency = after?.length
          ? ` · 依赖步骤 ${after.map((n: number) => n + 1).join("、")}`
          : "";
        return `${i + 1}. ${roles[role] || role}${scope ? ` · ${scope}` : ""}${dependency}\n${prompt}`;
      }),
    ].join("\n\n");
  } catch {
    // Queue previews are limited to 180 characters and may end mid-JSON.
    return preview ? "工作流 · 待执行" : body;
  }
}
function Message(props: {
  item: Item;
  turn?: Item[];
  files?: Item[];
  atTail: boolean;
  pin: () => void;
}) {
  const m = props.item;
  const [full, setFull] = createSignal(false),
    [editing, setEditing] = createSignal(false);
  const requestFailure = m.kind === "error";
  // Keep ordinary code answers intact, including the closing fence and copy action.
  const limit = m.kind === "assistant" ? Infinity : 6000;
  const clipped = () => !full() && m.body.length > limit;
  const content = createMemo(() => {
    const text = m.kind === "user" ? displayPrompt(m.body) : m.body;
    if (!clipped()) return text;
    const preview = text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "");
    return preview + (m.kind === "assistant" ? "" : "…");
  });
  return (
    <article
      data-msg={m.id}
      class={"message " + m.kind}
      classList={{ "editing-message": editing() }}
    >
      <Show
        when={!editing()}
        fallback={<EditMessage item={m} close={() => setEditing(false)} />}
      >
        <Show
          when={
            m.label &&
            m.kind !== "user" &&
            m.kind !== "assistant" &&
            !requestFailure
          }
        >
          <div class="msg-label">{m.label}</div>
        </Show>
        <Show
          when={m.kind === "assistant"}
          fallback={
            <Show when={!requestFailure} fallback={<RequestFailure item={m} />}>
              <div class="plain">
                <Show
                  when={m.kind === "user" && commandPrefix(content())}
                  fallback={content()}
                >
                  {(prefix) => (
                    <>
                      <span class="cmd-token">{prefix()}</span>
                      {content().slice(prefix().length)}
                    </>
                  )}
                </Show>
              </div>
            </Show>
          }
        >
          <Show
            when={(m.parts ?? 1) > 1}
            fallback={
              <Markdown
                text={content()}
                clipped={clipped()}
                turn={props.files ?? props.turn}
              />
            }
          >
            <MessageParts
              item={m}
              turn={props.files ?? props.turn}
              atTail={props.atTail}
              pin={props.pin}
            />
          </Show>
        </Show>
        <Show
          when={
            !requestFailure && (m.parts ?? 1) === 1 && m.body.length > limit
          }
        >
          <button class="small" onClick={() => setFull(!full())}>
            {full() ? "收起" : "展开全文"}
          </button>
        </Show>
        <Show when={m.activity?.partial}>
          <div class="partial-notice">
            输出未完
            <Show
              when={
                !draft() &&
                !edit() &&
                !live.phase &&
                page.items.at(-2)?.id === m.id
              }
            >
              <button
                class="pill"
                onClick={() => {
                  input(
                    "请从上次中断处继续，保留已有内容，不要重复已完成的操作。",
                  );
                  document.getElementById("prompt")?.focus();
                }}
              >
                填写续写要求
              </button>
            </Show>
          </div>
        </Show>
        <Show when={m.kind === "assistant" && props.turn}>
          {(turn) => <ArtifactCards items={turn()} />}
        </Show>
        <Show when={!requestFailure}>
          <div class="msg-tools">
            <button
              title={tr("复制")}
              aria-label={tr("复制消息")}
              onClick={() => attempt(copyMessage(m))}
            >
              <Copy />
            </button>
            <Show when={m.kind === "assistant"}>
              <ReplyMenu id={m.id} />
              <Show when={m.time > 0}>
                <time>{new Date(m.time * 1000).toTimeString().slice(0, 5)}</time>
              </Show>
            </Show>
            <Show when={m.kind === "user"}>
              <button
                title={tr("编辑消息")}
                aria-label={tr("编辑消息")}
                onClick={() => setEditing(true)}
              >
                <SquarePen />
              </button>
            </Show>
          </div>
        </Show>
      </Show>
    </article>
  );
}
function StreamText(p: { beforeReplace: () => void }) {
  let host!: HTMLDivElement, tail!: HTMLSpanElement;
  const [frame, setFrame] = createSignal("");
  const reveal = streamReveal(() => tail);
  let revision: number | null = null,
    target = "",
    timer = 0,
    rich = false,
    inCode = false;

  function reset() {
    clearTimeout(timer);
    reveal.reset();
    timer = 0;
    rich = inCode = false;
  }
  onCleanup(reset);

  function committed(
    source: string,
    root: HTMLElement,
    clean: DocumentFragment,
  ) {
    if (!target.startsWith(source)) return;
    // Retain unchanged paragraphs, selections, and horizontally scrolled tables.
    tail.remove();
    let current = root.firstChild;
    while (current && current.isEqualNode(clean.firstChild)) {
      clean.firstChild!.remove();
      current = current.nextSibling;
    }
    while (current) {
      const next = current.nextSibling;
      current.remove();
      current = next;
    }
    root.append(clean);
    const last = root.lastElementChild;
    let anchor: Element = host;
    inCode = false;
    if (
      last?.matches("pre") &&
      last.lastElementChild?.matches("code") &&
      !/(?:^|\n) {0,3}(?:\x60{3,}|~{3,})[ \t]*\r?\n?$/.test(source)
    ) {
      anchor = last.lastElementChild;
      inCode = true;
      // Marked terminates an unfinished fence with a synthetic line break.
      const end = anchor.lastChild;
      if (
        !source.endsWith("\n") &&
        end instanceof Text &&
        end.data.endsWith("\n")
      )
        end.deleteData(end.length - 1, 1);
    } else if (last && !source.endsWith("\n")) {
      if (last.matches("p,h1,h2,h3,h4,h5,h6")) anchor = last;
      else if (last.matches("ol,ul") && last.lastElementChild)
        anchor = last.lastElementChild;
    }
    // Keep appending on the same line instead of alternating between a
    // formatted paragraph and a separate raw block at every formatter tick.
    reveal.reset(true);
    tail.textContent = target.slice(source.length);
    anchor.append(tail);
  }

  createEffect(() => {
    const text = live.text || "";
    const replacing =
      revision !== live.revision ||
      text.length < target.length ||
      (live.appendStart == null && !text.startsWith(target));
    if (replacing || (!target && text)) p.beforeReplace();
    if (replacing) {
      reset();
      host.append(tail);
      tail.replaceChildren();
      setFrame("");
      revision = live.revision;
      target = "";
    }
    if (target === text) return;
    const from = target.length;
    const delta = text.slice(from);
    const syntax = text.slice(Math.max(0, from - 8));
    target = text;
    // The entire authoritative delta enters the DOM synchronously. Only
    // opacity changes over time, never the text, line breaks or selection.
    const literal = inCode || /[\x60~]{3}|\$\$|\\\[/.test(syntax);
    reveal.append(
      delta,
      !literal && live.appendStart === from && !text.startsWith("…（仅预览"),
    );
    if (timer || text.startsWith("…（仅预览")) return;
    if (inCode && !/[\x60~]{3}/.test(syntax)) return;
    const structural =
      /(^|\n)(?:#{1,6} |[-*+] |\d+\. |>|[|]|~~~)|\x60|\*\*|\]\(|\$\$|\\\[/.test(
        syntax,
      );
    rich ||= structural;
    if (!structural && !(rich && /[\n\x60~|*\])]/.test(delta))) return;
    timer = window.setTimeout(
      () => {
        timer = 0;
        setFrame(target);
      },
      text.length > 8192 ? 180 : 96,
    );
  });
  return (
    <div class="stream-content" ref={host}>
      <Markdown text={frame()} clipped onStreamRender={committed} />
      <span class="plain" ref={tail} />
    </div>
  );
}
interface WindowPage {
  items: Item[];
  more: boolean;
  earlier?: boolean;
}
function History() {
  const source = sid();
  const [past, setPast] = createSignal<WindowPage>(),
    [back, setBack] = createSignal(false),
    [loading, setLoading] = createSignal(false);
  const items = () => past()?.items ?? page.items;
  const lastPrompt = createMemo(
    () => page.items.findLast((m) => m.kind === "user")?.id,
  );
  createEffect((prev: number | undefined) => {
    const next = lastPrompt();
    if (next && prev && next > prev) latest();
    return next;
  });
  const groups = createMemo(() => activities(items()));
  const files = createMemo(() => fileReferences(items()));
  const turns = createMemo(() => {
    const map = new Map<number, Item[]>();
    for (const group of groups().values())
      if (group.final) map.set(group.final.id, group.items);
    return map;
  });
  let scroll!: HTMLDivElement,
    follow = true,
    pinnedTop = -1,
    frame = 0,
    seq = 0;
  function beforeReplace() {
    // A short intermediate preview can clamp scrollTop before either a
    // scroll or resize event fires. Record the actual edge before growing
    // again so the delayed clamp isn't mistaken for a manual scroll up.
    const top = scroll.scrollTop;
    if (scroll.scrollHeight - scroll.clientHeight - top <= 2) {
      pinnedTop = top;
      follow = true;
      setBack(false);
    }
  }
  function pinToBottom() {
    if (!follow || past()) return;
    scroll.scrollTop = scroll.scrollHeight;
    pinnedTop = scroll.scrollTop;
  }
  createEffect(() => {
    if (past()) return;
    page.items.length;
    // ResizeObserver follows actual height changes, including paced text,
    // without forcing a scrollHeight read for every incoming token. Two
    // snapshots can end at the same height within a frame, skipping resize.
    live.revision;
    live.phase;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(pinToBottom);
  });
  onCleanup(() => {
    seq++;
    cancelAnimationFrame(frame);
  });
  onMount(() => {
    // Rendering a Markdown block asynchronously can change the final height.
    const observer = new ResizeObserver(() => {
      // A scroll gesture may precede its scroll event when a newly visible
      // section changes height. Do not drag a reader back to the stream tail.
      if (
        follow &&
        pinnedTop >= 0 &&
        scroll.scrollTop < pinnedTop - 16 &&
        scroll.scrollHeight - scroll.clientHeight > scroll.scrollTop + 80
      ) {
        follow = false;
        setBack(true);
        return;
      }
      pinToBottom();
    });
    observer.observe(scroll);
    observer.observe(scroll.querySelector(".thread")!);
    onCleanup(() => observer.disconnect());
  });
  async function load(forward = false) {
    if (loading() || !items().length) return;
    const request = ++seq;
    const edge = () => (forward ? items().at(-1) : items()[0])?.id;
    const id = edge()!;
    setLoading(true);
    try {
      const next = await api<WindowPage>(forward ? "window" : "page", {
        sid: source,
        ...(forward ? { from: id + 1 } : { before: id }),
      });
      if (request !== seq || source !== sid() || id !== edge()) return;
      const previous = past();
      const merged = forward
        ? [...items(), ...next.items]
        : [...next.items, ...items()];
      const kept = boundedItems(merged, forward);
      const trimmed = kept.length < merged.length;
      // Anchor the shared edge, not scrollHeight: the opposite end may be evicted.
      const anchors = scroll.querySelectorAll<HTMLElement>("article[data-msg]");
      const anchor = anchors[forward ? anchors.length - 1 : 0];
      const top = anchor?.getBoundingClientRect().top;
      follow = false;
      setPast({
        items: kept,
        earlier: forward ? trimmed || !!previous?.earlier : next.more,
        more: forward ? next.more : trimmed || !!previous?.more,
      });
      if (anchor?.isConnected && top != null)
        scroll.scrollTop += anchor.getBoundingClientRect().top - top;
      else scroll.scrollTop = forward ? 0 : scroll.scrollHeight;
    } finally {
      setLoading(false);
    }
  }
  async function jump(id: number) {
    const request = ++seq;
    const el = scroll.querySelector<HTMLElement>(`article[data-msg="${id}"]`);
    follow = false;
    if (!el) {
      if (page.items.some((m) => m.id === id)) setPast(undefined);
      else {
        const windowPage = await api<WindowPage>("window", {
          sid: source,
          from: id,
        });
        if (seq !== request || sid() !== source) return;
        if (!windowPage.items.length) return notify("这条消息已不存在");
        setPast(windowPage);
      }
    }
    const entry =
      el ?? scroll.querySelector<HTMLElement>(`article[data-msg="${id}"]`);
    if (!entry) {
      scroll.scrollTop = 0;
      return;
    }
    const top =
      entry.getBoundingClientRect().top -
      scroll.getBoundingClientRect().top +
      scroll.scrollTop -
      16;
    const animate =
      !!el && !document.documentElement.classList.contains("reduce-motion");
    scroll.scrollTo({ top, behavior: animate ? "smooth" : "instant" });
    if (animate)
      entry
        .querySelector(".plain")
        ?.animate(
          [{ background: "var(--active)" }, { background: "var(--soft)" }],
          { duration: 450 },
        );
    setBack(
      !!past() ||
        scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight > 80,
    );
  }
  function latest() {
    seq++;
    setPast(undefined);
    follow = true;
    setBack(false);
    pinToBottom();
  }
  return (
    <div class="history-frame">
      <div
        class="history"
        ref={scroll}
        onScroll={() => {
          // Chromium can clamp the last pin by a few pixels as the stream
          // relayouts. A delayed event for that clamp is not a scroll away.
          const top = scroll.scrollTop;
          if (follow && pinnedTop >= 0 && Math.abs(top - pinnedTop) <= 8)
            return;
          follow =
            !past() && scroll.scrollHeight - top - scroll.clientHeight < 80;
          setBack(!follow);
        }}
      >
        <section class="thread">
          <Show when={past()?.earlier ?? page.more}>
            <button
              disabled={loading()}
              class="pill earlier"
              onClick={() => attempt(load())}
            >
              加载更早的消息
            </button>
          </Show>
          <For each={items()}>
            {(item) => (
              <>
                <Show when={groups().get(item.id)}>
                  {(group) => <Activity group={group()} />}
                </Show>
                <Show when={item.kind !== "tool" && item.kind !== "progress"}>
                  <Message
                    item={item}
                    turn={turns().get(item.id)}
                    files={files().get(item.id)}
                    atTail={!past() && follow && item === page.items.at(-1)}
                    pin={pinToBottom}
                  />
                </Show>
              </>
            )}
          </For>
          <Show
            when={
              past() &&
              (past()?.more ||
                (items().at(-1)?.id ?? 0) < (page.items.at(-1)?.id ?? 0))
            }
          >
            <button
              class="pill earlier"
              disabled={loading()}
              onClick={() => attempt(load(true))}
            >
              查看后续消息
            </button>
          </Show>
          <Show when={live.phase && !past()}>
            <div class="stream">
              <LiveActivity />
              <StreamText beforeReplace={beforeReplace} />
            </div>
          </Show>
        </section>
      </div>
      <TurnRail scroll={scroll} items={items()} past={!!past()} jump={jump} />
      <Show when={past() || back()}>
        <button
          class="back-bottom circle"
          title="回到底部"
          aria-label="回到底部"
          onClick={latest}
        >
          <ArrowDown />
        </button>
      </Show>
    </div>
  );
}
type LocalWindow = { title: string; pid: number; window: number; born: string };
export function Approval() {
  const [windows, setWindows] = createSignal<LocalWindow[]>([]),
    [target, setTarget] = createSignal<LocalWindow>(),
    [loading, setLoading] = createSignal(false);
  createEffect(() => {
    live.requests[0]?.id;
    setTarget(undefined);
    setWindows([]);
  });
  async function choose(id: string) {
    if (loading()) return;
    setLoading(true);
    setTarget(undefined);
    try {
      const items = await api<LocalWindow[]>("window_choices", {
        sid: sid(),
        id,
      });
      if (live.requests[0]?.id !== id) return;
      setWindows(items);
      if (!items.length) notify("没有可用窗口");
    } finally {
      setLoading(false);
    }
  }
  return (
    <Show when={live.requests[0]}>
      {(q) => (
        <div class="approval">
          <strong>{q().title}</strong>
          <span class="muted"> · {q().project}</span>
          <pre>{q().detail}</pre>
          <Show when={q().kind === "ask"}>
            <textarea
              class="ask-answer"
              aria-label="回复模型的问题"
              placeholder="输入回复后继续本轮任务"
              maxLength={4096}
              value={answer()}
              onInput={(e) => setAnswer(e.currentTarget.value)}
            />
          </Show>
          <Show when={q().window}>
            <div class="row window-picker">
              <button
                disabled={loading()}
                class="pill"
                onClick={() => attempt(choose(q().id))}
              >
                {loading()
                  ? "读取中…"
                  : windows().length
                    ? "刷新窗口"
                    : "选择本机窗口"}
              </button>
              <Show when={windows().length}>
                <select
                  class="spacer"
                  aria-label="授权窗口"
                  value={target()?.window ?? ""}
                  onChange={(e) =>
                    setTarget(
                      windows().find(
                        (w) => String(w.window) === e.currentTarget.value,
                      ),
                    )
                  }
                >
                  <option value="">请选择，仅授权本次</option>
                  <For each={windows()}>
                    {(w) => (
                      <option value={w.window}>
                        {w.title} · {w.pid}
                      </option>
                    )}
                  </For>
                </select>
              </Show>
            </div>
          </Show>
          <div class="row">
            <span class="spacer" />
            <button
              class="pill"
              onClick={() =>
                attempt(
                  api("approve", { sid: sid(), id: q().id, allow: false }),
                )
              }
            >
              {q().kind === "ask" ? "取消问题" : tr("拒绝")}
            </button>
            <button
              class="pill primary"
              disabled={
                q().kind === "ask" ? !answer().trim() : q().window && !target()
              }
              onClick={() =>
                attempt(
                  api("approve", {
                    sid: sid(),
                    id: q().id,
                    allow: true,
                    target:
                      q().kind === "ask"
                        ? { answer: answer().trim() }
                        : q().window
                          ? target()
                          : undefined,
                  }),
                )
              }
            >
              {q().kind === "ask" ? "回复并继续" : tr("允许一次")}
            </button>
          </div>
        </div>
      )}
    </Show>
  );
}
function AccessIcon(p: { mode: Permission }) {
  return (
    <>
      {p.mode === "full" ? (
        <ShieldAlert />
      ) : p.mode === "ask" ? (
        <ShieldCheck />
      ) : (
        <Shield />
      )}
    </>
  );
}
function Composer() {
  let box!: HTMLTextAreaElement,
    file!: HTMLInputElement,
    frame = 0,
    composing = false;
  const scope = () => JSON.stringify([pid(), sid(), edit()]);
  let owner = scope(),
    body = draft();
  const [view, setView] = createSignal(restoreFolds(owner, body));
  const largeDraft = createMemo(() => view().visible.length >= 32768);
  const slash = slashMenu(
    () => view().visible,
    (start, end, prefix) => {
      const old = view();
      const next = editVisible(
        old,
        old.visible.slice(0, start) + old.visible.slice(end),
      );
      if (prefix) {
        next.visible = prefix + next.visible;
        next.cards = next.cards.map((card) => ({
          ...card,
          at: card.at + prefix.length,
        }));
      }
      const ok = commit(next, start + prefix.length);
      if (ok) box.focus({ preventScroll: true });
      return ok;
    },
  );
  const prefix = createMemo(() => commandPrefix(view().visible));
  let overlay!: HTMLSpanElement;
  function alignPrefix() {
    if (overlay)
      overlay.style.transform = "translateY(" + -box.scrollTop + "px)";
  }
  // Programmatic replacement resets native undo. Keep a reversible snapshot.
  let bulk:
    | {
        before: PasteView;
        after: PasteView;
        start: number;
        end: number;
        caret: number;
      }
    | undefined;
  const limit = 1024 * 1024;
  const workflowSource = (value: string) =>
    /^\s*\/(?:workflow|run|run-workflow|check)\s/.test(value);
  function checkDraft(value: string) {
    if (workflowSource(value)) {
      const max = 16 * limit + 16;
      if (value.length > max || new TextEncoder().encode(value).length > max)
        return "工作流超过 16 MiB，请拆分为多次执行";
      return;
    }
    if (value.length > limit || new TextEncoder().encode(value).length > limit)
      return "加入后消息超过 1 MiB，请分段输入";
    // Chromium creates layout objects per line, even for empty lines.
    if (value.length >= 32768 && value.split("\n", 32769).length > 32768)
      return "一次最多加入 32768 行，请分段输入";
  }
  function insertLarge(e: Event, raw?: string | null) {
    if (!raw || composing || !e.cancelable || e.defaultPrevented) return;
    if (raw.length > 2 * limit) {
      const flow = workflowSource(raw) || workflowSource(body);
      if (!flow || raw.length > 32 * limit + 32) {
        e.preventDefault();
        return notify(
          flow
            ? "工作流超过 16 MiB，请拆分为多次执行"
            : "加入后消息超过 1 MiB，请分段输入",
        );
      }
    }
    const text = raw.replace(/\r\n?/g, "\n");
    const { selectionStart: start, selectionEnd: end } = box;
    if (!isLongPaste(text)) {
      if (body.length + text.length > limit / 3) {
        const visible = box.value.slice(0, start) + text + box.value.slice(end);
        const error = checkDraft(pasteBody(editVisible(view(), visible)));
        if (error) {
          e.preventDefault();
          notify(error);
        }
      }
      return;
    }
    e.preventDefault();
    commit(collapsePaste(view(), text, start, end), start);
  }
  function commit(after: PasteView, caret: number) {
    const next = pasteBody(after);
    const error = checkDraft(next);
    if (error) {
      notify(error);
      return false;
    }
    bulk = {
      before: view(),
      after,
      start: box.selectionStart,
      end: box.selectionEnd,
      caret,
    };
    replaceDraft(after, caret, caret, next);
    return true;
  }
  function changeCard(index: number, remove = false) {
    const next = unfoldPaste(view(), index, remove);
    if (commit(next.view, next.caret)) box.focus({ preventScroll: true });
  }
  function replaceDraft(
    value: PasteView,
    start: number,
    end: number,
    next = pasteBody(value),
  ) {
    if (box.value !== value.visible) box.value = value.visible;
    box.setSelectionRange(start, end);
    scrollToEnd = end === value.visible.length;
    updateView(value, next);
    resize();
  }
  function updateView(value: PasteView, next: string) {
    body = next;
    setView(value);
    rememberFolds(owner, value);
    slash.reset(box.selectionStart);
    input(next);
  }
  function typed() {
    const after = editVisible(view(), box.value);
    const next = pasteBody(after);
    if (view().cards.length) {
      const error = checkDraft(next);
      if (error) {
        const caret = Math.max(
          0,
          box.selectionEnd + view().visible.length - box.value.length,
        );
        box.value = view().visible;
        box.setSelectionRange(caret, caret);
        notify(error);
        return false;
      }
    }
    bulk = undefined;
    updateView(after, next);
  }
  const submit = (reverse = false) => {
    // WebView2 automation and IMEs may commit the last character immediately before click.
    if (box.value !== view().visible) {
      if (typed() === false || box.value !== view().visible) return;
    }
    if (!referenceCommand() && !slash.runExact()) attempt(send(reverse));
  };
  const toggle = (name: string) => setPopup(popup() === name ? "" : name);
  let scrollToEnd = false;
  function resize() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const stick =
        scrollToEnd || box.scrollHeight - box.clientHeight - box.scrollTop < 4;
      scrollToEnd = false;
      if (!CSS.supports("field-sizing: content")) {
        box.style.height = "0";
        box.style.height = box.scrollHeight + "px";
      }
      if (stick && box.selectionStart === box.value.length)
        box.scrollTop = box.scrollHeight;
      box
        .closest(".chat")
        ?.classList.toggle(
          "tall",
          box.clientHeight > Math.max(90, window.innerHeight * 0.2),
        );
    });
  }
  onMount(() => {
    const observer = new ResizeObserver(resize);
    observer.observe(box);
    onCleanup(() => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    });
  });
  let initialized = false;
  createEffect(() => {
    const value = draft(),
      key = scope();
    if (!initialized || owner !== key || body !== value) {
      initialized = true;
      const reset = restoreFolds(key, value);
      if (owner === key && !value) rememberFolds(key, reset);
      owner = key;
      body = value;
      bulk = undefined;
      setView(reset);
      box.value = reset.visible;
      box.setSelectionRange(box.value.length, box.value.length);
      slash.reset();
      alignPrefix();
    }
    resize();
  });
  createEffect(() => {
    sid();
    queueMicrotask(() => {
      if (
        box.isConnected &&
        !compactLayout() &&
        !popup() &&
        !document.activeElement?.closest(".approval, .work")
      )
        box.focus({ preventScroll: true });
    });
  });
  const [attaching, setAttaching] = createSignal(false);
  let attachmentEpoch = 0;
  createEffect(() => {
    sid();
    pid();
    edit();
    sending();
    attachmentEpoch++;
    setAttaching(false);
  });
  // Fence even a slash command as data. Keep nested Markdown fences intact.
  function quote(label: string, value?: string) {
    const header = label.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ");
    if (value === undefined) return header;
    const text = value.replace(/\r\n?/g, "\n");
    let width = 3;
    for (const match of text.matchAll(/^ {0,3}(\x60{3,})/gm))
      width = Math.max(width, match[1].length + 1);
    const fence = "\x60".repeat(width);
    return (
      header +
      "\n" +
      fence +
      "\n" +
      text +
      (text.endsWith("\n") ? "" : "\n") +
      fence
    );
  }
  function appendReferences(items: string[]) {
    if (!box.isConnected || composing || sending())
      return notify("请先完成当前输入或发送");
    const before = draft();
    const separator =
      !before || before.endsWith("\n\n")
        ? ""
        : before.endsWith("\n")
          ? "\n"
          : "\n\n";
    const visible = view().visible + separator + items.join("\n\n") + "\n";
    if (!commit(editVisible(view(), visible), visible.length)) return;
    if (!compactLayout()) box.focus({ preventScroll: true });
    notify(
      "已加入草稿" + (items.length > 1 ? " · " + items.length + " 个文件" : ""),
    );
  }
  onMount(() => {
    const unbind = bindDraftQuote((label, text) => {
      if (attaching()) return notify("正在读取附件，请稍后引用");
      if (text && new TextEncoder().encode(text).length > 400000)
        return notify("选区超过 400 KB，请缩小范围");
      appendReferences([quote(label, text)]);
    });
    onCleanup(unbind);
  });
  async function attach(files: File[]) {
    if (!files.length) return;
    if (attaching() || sending() || composing)
      return notify("请先完成当前操作");
    if (files.length > 10) return notify("一次最多添加 10 个文本文件");
    const tooLarge = files.find((f) => f.size > 400000);
    if (tooLarge) return notify(tooLarge.name + " 超过 400 KB，未添加文件");
    const epoch = ++attachmentEpoch;
    const before = draft();
    const current = () => epoch === attachmentEpoch && box.isConnected;
    setAttaching(true);
    try {
      const items: string[] = [];
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let length = before.length;
      for (const file of files) {
        let text: string;
        try {
          text = decoder.decode(await file.arrayBuffer());
        } catch {
          if (current())
            notify(file.name + " 无法读取为 UTF-8 文本，未添加文件");
          return;
        }
        if (!current()) return;
        if (draft() !== before) return notify("草稿已变化，请重新添加文件");
        if (text.includes("\0"))
          return notify(file.name + " 不是文本文件，未添加文件");
        const item = quote("文件：" + file.name, text);
        length += item.length;
        if (length > limit) return notify("加入后消息超过 1 MiB，请分批添加");
        items.push(item);
      }
      appendReferences(items);
    } finally {
      if (current()) setAttaching(false);
    }
  }
  const busy = () => current()?.running || !!live.phase;
  const hasDraft = createMemo(() => !!draft().trim());
  const showStop = () => busy() && !hasDraft() && !edit();
  const stopGeneration = () => {
    setPopup("");
    attempt(
      api("stop", {
        sid: sid(),
        running: live.running ?? current()?.job ?? "",
      }),
    );
  };
  const canSend = () =>
    hasDraft() && !sending() && !attaching() && !queuePending();
  const direct = () =>
    !!live.running && !current()?.paused && cfg.prefs.delivery === "now";
  const label = () =>
    edit()
      ? "保存修改"
      : pastedId()
        ? "预览本机记录"
        : /^\s*\/ref(?:\s|$)/i.test(draft())
          ? "读取本机记录"
          : draft().trim() === "/compact"
            ? "压缩上下文"
            : direct()
              ? "直接发送"
              : busy() || current()?.paused
                ? "加入队列"
                : "发送";
  const limited = () => mobile || cfg.prefs.files_only;
  function keydown(e: KeyboardEvent) {
    if (e.isComposing || composing || e.keyCode === 229 || slash.keydown(e))
      return;
    if (bulk && (e.ctrlKey || e.metaKey) && !e.altKey) {
      const key = e.key.toLowerCase();
      const { before, after, start, end, caret } = bulk;
      if (key === "z" && !e.shiftKey && view() === after) {
        e.preventDefault();
        return replaceDraft(before, start, end);
      }
      if ((key === "y" || (key === "z" && e.shiftKey)) && view() === before) {
        e.preventDefault();
        return replaceDraft(after, caret, caret);
      }
    }
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.altKey &&
      ((!mobile && cfg.shortcut !== "ctrl") || e.ctrlKey || e.metaKey)
    ) {
      e.preventDefault();
      if (!e.repeat && canSend()) submit();
    }
  }
  return (
    <div class="dock">
      <div class="compose-wrap">
        <Show when={!browserOverlay()}>
          <Approval />
        </Show>
        <Queue preview={displayPrompt} />
        <div class="project-bar row">
          <Show when={!sid() && !sending() && !busy() && !page.queue.length}>
            <button onClick={() => setPopup("projects")} title="选择工作区">
              {project()?.host ? (
                <Server />
              ) : mobile ? (
                <Smartphone />
              ) : (
                <Laptop />
              )}
              <span class="ellipsis">
                {project()?.host || (mobile ? "此设备" : "此计算机")}
              </span>
            </button>
            <button
              class="ellipsis"
              onClick={() => setPopup("projects")}
              title="选择项目"
            >
              <Folder />
              <span class="ellipsis">{project()?.name || "选择项目"}</span>
              <ChevronDown size={13} />
            </button>
          </Show>
          <span class="spacer" />
          <Show when={!sid() && !busy() && !sending() && !page.queue.length}>
            <TaskStarts />
          </Show>
          <Show when={page.goal}>
            {(goal) => (
              <div
                class="goal-badge"
                data-state={goal().state}
                title={goal().text}
              >
                <span>
                  {goal().state === "completed" ? "目标完成" : "本轮目标"}
                </span>
                <span class="ellipsis">{goal().text}</span>
              </div>
            )}
          </Show>
          <CrewBoard />
          <Show when={pastedId()}>
            {(id) => (
              <button
                class="reference-hint"
                onClick={() => showReference({ lookup: id() })}
              >
                <FileText />
                读取本机记录
              </button>
            )}
          </Show>
        </div>
        <div
          class="composer"
          onDragOver={(e) => {
            if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
          }}
          onDrop={(e) => {
            if (!e.dataTransfer?.files.length) return;
            e.preventDefault();
            attempt(attach(Array.from(e.dataTransfer.files)));
          }}
        >
          <Show when={edit()}>
            <div class="row editing">
              编辑排队消息 · 保存后回到原位置
              <span class="spacer" />
              <button
                disabled={queuePending() || sending()}
                onClick={() => attempt(queue("release", edit()))}
              >
                取消编辑
              </button>
            </div>
          </Show>
          <Show when={view().cards.length > 0}>
            <div class="paste-cards" role="group" aria-label="已粘贴的文本">
              <For each={view().cards}>
                {(card, index) => (
                  <div class="paste-card">
                    <ScanText size={20} aria-hidden="true" />
                    <div>
                      <span class="paste-title" dir="auto">
                        {card.title}
                      </span>
                      <div class="paste-detail">
                        <button
                          title={`${card.lines.toLocaleString()} 行 · TXT`}
                          onClick={() => changeCard(index())}
                        >
                          在文本框中显示
                          <ChevronRight size={14} />
                        </button>
                      </div>
                    </div>
                    <button
                      class="paste-remove"
                      title="移除粘贴文本"
                      aria-label="移除粘贴文本"
                      onClick={() => changeCard(index(), true)}
                    >
                      <X />
                    </button>
                  </div>
                )}
              </For>
            </div>
          </Show>
          <div class="entry">
            <span class="cmd-overlay" aria-hidden="true">
              <span class="cmd-token" ref={overlay}>
                {prefix()}
              </span>
            </span>
            <textarea
              onScroll={alignPrefix}
              id="prompt"
              readOnly={!!edit() && (sending() || queuePending())}
              classList={{ "large-draft": largeDraft() }}
              ref={box}
              rows={1}
              aria-label={tr("消息")}
              spellcheck={cfg.prefs.appearance.spellcheck}
              placeholder={tr(
                current()?.paused
                  ? "队列已暂停，发送后等待恢复…"
                  : direct()
                    ? "直接发送将中断当前回复…"
                    : busy()
                      ? language() === "en"
                        ? "Queue a follow-up task…"
                        : "补充任务，发送后排队…"
                      : language() === "en"
                        ? "Describe a task or type / for commands"
                        : "描述任务，或输入 / 选择命令",
              )}
              onCompositionStart={() => (composing = true)}
              onCompositionEnd={() => (composing = false)}
              onBlur={slash.hide}
              onClick={() => slash.selection(box)}
              onKeyUp={(e) => {
                if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
                  slash.selection(box);
              }}
              onPaste={(e) =>
                insertLarge(e, e.clipboardData?.getData("text/plain"))
              }
              onBeforeInput={(e) => {
                if (
                  !e.isComposing &&
                  e.inputType === "insertText" &&
                  (e.data?.length ?? 0) > 2
                )
                  insertLarge(e, e.data);
              }}
              onInput={typed}
              onKeyDown={keydown}
            />
          </div>
          <div class="row toolbar">
            <input
              type="file"
              hidden
              multiple
              ref={file}
              onChange={() => {
                if (file.files) attempt(attach(Array.from(file.files)));
                file.value = "";
              }}
            />
            <button
              title="添加文件、技能与工作流"
              aria-label={tr("添加")}
              data-composer-menu="more"
              aria-expanded={popup() === "more"}
              onClick={() => toggle("more")}
            >
              <Plus size={21} />
            </button>
            <button
              class="access"
              classList={{ unrestricted: permission() === "full" }}
              disabled={!!edit()}
              data-composer-menu="permission"
              aria-expanded={popup() === "permission"}
              onClick={() => toggle("permission")}
            >
              <AccessIcon mode={permission()} />
              {tr(permissions[permission()])}
              <ChevronDown size={13} />
            </button>
            <Show when={cfg.delegates && (role() || !autoDelegate())}>
              <button
                title="会话调度"
                disabled={!!edit()}
                data-composer-menu="roles"
                aria-expanded={popup() === "roles"}
                onClick={() => toggle("roles")}
              >
                {roles[role()] || "仅主模型"}
              </button>
            </Show>
            <span class="spacer" />
            <ModelButtons toggle={toggle} />
            <Show
              when={!showStop()}
              fallback={
                <button
                  class="circle stop"
                  title={tr("停止生成")}
                  aria-label={tr("停止生成")}
                  onClick={stopGeneration}
                >
                  <Square size={13} fill="currentColor" />
                </button>
              }
            >
              <button
                class="circle primary"
                disabled={!canSend()}
                aria-label={tr(label())}
                title={
                  live.running &&
                  !current()?.paused &&
                  !edit() &&
                  draft().trim() !== "/compact"
                    ? direct()
                      ? `直接发送并中断当前回复 · ${modifier} + 点击改为排队`
                      : `加入队列 · ${modifier} + 点击改为直接发送并中断当前回复`
                    : label()
                }
                onClick={(e) => submit(e.ctrlKey || e.metaKey)}
              >
                {edit() ? (
                  <Check />
                ) : direct() ? (
                  <ArrowUpFromLine size={20} />
                ) : (
                  <ArrowUp size={20} />
                )}
              </button>
            </Show>
          </div>
          <slash.Panel />
          <Show
            when={
              ["more", "permission", "roles"].includes(popup()) ||
              modelPanelOpen()
            }
          >
            <div class="popover" classList={{ right: modelPanelOpen() }}>
              <Show when={popup() === "more"}>
                <Show when={busy() && !showStop()}>
                  <button onClick={stopGeneration}>
                    <Square size={14} fill="currentColor" />
                    {tr("停止生成")}
                  </button>
                </Show>
                <button
                  title="一次可添加 10 个 UTF-8 文本文件，每个不超过 400 KB"
                  disabled={attaching() || sending()}
                  onClick={() => {
                    setPopup("");
                    file.click();
                  }}
                >
                  <Paperclip />
                  添加文本文件
                </button>
                <button
                  disabled={!!edit()}
                  onClick={() =>
                    showReference(pastedId() ? { lookup: pastedId() } : {})
                  }
                >
                  <FileText />
                  引用会话或任务
                </button>
                <For each={skillNames()}>
                  {(name) => (
                    <button
                      onClick={() => {
                        input("/" + name + " " + draft());
                        setPopup("");
                        box.focus();
                      }}
                    >
                      <FileText />
                      {name}
                    </button>
                  )}
                </For>
                <button
                  onClick={async () => {
                    if (await leaveFile()) {
                      setPopup("");
                      setDrawer("");
                      setSettings("skills");
                    }
                  }}
                >
                  <Layers3 />
                  管理技能
                </button>
                <Show when={cfg.delegates}>
                  <button
                    aria-label="会话调度"
                    disabled={!!edit()}
                    onClick={() => setPopup("roles")}
                  >
                    <SlidersHorizontal />
                    会话调度
                    <small>
                      {roles[role()] ||
                        (!autoDelegate()
                          ? "仅主模型"
                          : cfg.prefs.smart_teams
                            ? "自动"
                            : "手动组队")}
                    </small>
                  </button>
                </Show>
                <button onClick={() => setPopup("workflow")}>
                  <Workflow />
                  编排工作流
                </button>
              </Show>
              <Show when={popup() === "permission"}>
                <For each={Object.keys(permissions) as Permission[]}>
                  {(mode) => (
                    <button
                      class="permission-option"
                      aria-pressed={permission() === mode}
                      onClick={() => {
                        if (mode === "full" && permission() !== mode)
                          return setPopup("full-access");
                        setPermission(mode);
                        setPopup("");
                      }}
                    >
                      <AccessIcon mode={mode} />
                      <span class="spacer">
                        {tr(permissions[mode])}
                        <small class="muted">
                          {
                            {
                              read:
                                limited() || cfg.prefs.sandbox
                                  ? "仅浏览项目文件"
                                  : "仅浏览文件与 Git 信息",
                              ask: limited()
                                ? "写入项目文件前确认"
                                : cfg.prefs.sandbox
                                  ? "写入原项目、执行沙箱命令前确认"
                                  : "写入文件、运行命令等操作前确认",
                              full: limited()
                                ? "写入项目文件无需逐次确认"
                                : cfg.prefs.sandbox
                                  ? "写入原项目与沙箱命令无需逐次确认"
                                  : "允许写入与执行，无需逐次确认",
                            }[mode]
                          }
                        </small>
                      </span>
                      <Show when={permission() === mode}>
                        <Check />
                      </Show>
                    </button>
                  )}
                </For>
              </Show>
              <Show when={popup() === "roles"}>
                <button
                  onClick={() => {
                    setRole("");
                    setPopup("");
                  }}
                >
                  <RotateCcw />
                  主智能体{" "}
                  <small>
                    {autoDelegate()
                      ? cfg.prefs.smart_teams
                        ? "按需调度"
                        : "手动组队"
                      : "不自动委派"}
                  </small>
                </button>
                <button
                  aria-pressed={autoDelegate()}
                  onClick={() => attempt(setDispatch(!autoDelegate()))}
                >
                  <SlidersHorizontal />
                  {cfg.prefs.smart_teams
                    ? "当前会话自动调度"
                    : "允许当前会话组队"}
                  <small>{autoDelegate() ? "开启" : "关闭"}</small>
                </button>
                <For each={Object.keys(roles)}>
                  {(r) => (
                    <button
                      onClick={() => {
                        setRole(r);
                        setPopup("");
                      }}
                    >
                      {roles[r]}{" "}
                      <small>
                        {cfg.models.find((m) => m.id === cfg.routes[r])
                          ?.model || "跟随主模型"}
                      </small>
                    </button>
                  )}
                </For>
              </Show>
              <Show when={modelPanelOpen()}>
                <ModelPicker />
              </Show>
            </div>
          </Show>
        </div>
      </div>
    </div>
  );
}
function TaskStarts() {
  function prepare(command: string) {
    if (draft() || edit() || sid() || sending()) return;
    input(command + " ");
    document.getElementById("prompt")?.focus({ preventScroll: true });
  }
  return (
    <Show when={!draft() && !edit()}>
      <div class="task-starts">
        <button title="/grill-me" onClick={() => prepare("/grill-me")}>
          <MessagesSquare />
          {language() === "en" ? "Clarify requirements" : "梳理需求"}
        </button>
        <button title="/plan" onClick={() => prepare("/plan")}>
          <ListChecks />
          {language() === "en" ? "Create a plan" : "制定计划"}
        </button>
      </div>
    </Show>
  );
}
export function Chat() {
  return (
    <div
      class="chat"
      classList={{
        empty: !sid(),
      }}
    >
      <Show
        keyed
        when={sid()}
        fallback={
          <>
            <div class="welcome">
              <img class="hero-mark" src="/dh.svg" alt="DH" />
              <h1>{tr("我们要构建什么？")}</h1>
            </div>
          </>
        }
      >
        {(_id) => <History />}
      </Show>
      <Composer />
    </div>
  );
}
