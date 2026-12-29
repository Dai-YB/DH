import {
  batch,
  createEffect,
  createSignal,
  createMemo,
  For,
  Show,
  onCleanup,
  onMount,
} from "solid-js";
import { Bookmark } from "lucide-solid";
import { api, attempt, live, page, sid, type Item } from "./state";

interface Turn {
  id: number;
  number?: number;
  label: string;
  saved?: boolean;
}
interface Preview {
  prompt: string;
  reply: string | null;
  running: boolean;
}
const compact = (text: string) => text.replace(/\s+/g, " ").trim();
// Keep the excerpt as text nodes without invoking the full Markdown renderer.
function excerpt(text: string) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    if (i % 2 === 0) return part;
    return part.startsWith("**") ? (
      <strong>{part.slice(2, -2)}</strong>
    ) : (
      part.slice(1, -1)
    );
  });
}
export function TurnRail(props: {
  scroll: HTMLDivElement;
  items: Item[];
  past: boolean;
  jump: (id: number) => Promise<void>;
}) {
  const [turns, setTurns] = createSignal<Turn[]>([]),
    [active, setActive] = createSignal(-1),
    [hint, setHint] = createSignal<{ turn: Turn; index: number; y: number }>(),
    [preview, setPreview] = createSignal<Preview>(),
    [unavailable, setUnavailable] = createSignal(false),
    [saving, setSaving] = createSignal(false),
    [savedChange, setSavedChange] = createSignal(new Map<number, boolean>()),
    [bookmarks, setBookmarks] = createSignal<Turn[]>(),
    [listOpen, setListOpen] = createSignal(false);
  const saved = (turn: Turn) => savedChange().get(turn.id) ?? !!turn.saved;
  // Keep the 256-turn lookup window but only mount nearby controls in WebView2.
  const step = 11,
    buffer = 6;
  const [first, setFirst] = createSignal(0),
    [end, setEnd] = createSignal(0);
  const visible = createMemo(() => turns().slice(first(), end()));
  const source = sid();
  let rail: HTMLElement | undefined,
    card: HTMLDivElement | undefined,
    listTrigger: HTMLButtonElement | undefined,
    frame = 0,
    revision = 0,
    previewTimer = 0,
    closeTimer = 0,
    previewEpoch = 0,
    listEpoch = 0;
  function keepOpen() {
    clearTimeout(closeTimer);
  }
  function hide() {
    keepOpen();
    closeList();
    clearTimeout(previewTimer);
    previewEpoch++;
    setHint(undefined);
    setPreview(undefined);
  }
  function hideSoon() {
    keepOpen();
    if (listOpen()) return;
    closeTimer = window.setTimeout(hide, 180);
  }
  function show(turn: Turn, index: number, anchor: HTMLElement) {
    keepOpen();
    if (listOpen() || hint()?.turn.id === turn.id) return;
    const y =
      anchor.getBoundingClientRect().top -
      props.scroll.getBoundingClientRect().top;
    clearTimeout(previewTimer);
    const epoch = ++previewEpoch;
    setPreview(undefined);
    setUnavailable(false);
    setHint({ turn, index, y });
    previewTimer = window.setTimeout(() => readPreview(turn.id, epoch), 120);
  }
  async function readPreview(id: number, epoch: number) {
    try {
      const value = await api<Preview>("turn_preview", { sid: source, id });
      if (epoch === previewEpoch && sid() === source) setPreview(value);
    } catch {
      if (epoch === previewEpoch && sid() === source) {
        setPreview(undefined);
        setUnavailable(true);
      }
    }
  }
  // Refresh once, even if completion arrived before the initial query resolved.
  let refreshedEpoch = -1;
  createEffect(() => {
    const current = hint();
    if (
      current &&
      preview()?.running &&
      !live.phase &&
      refreshedEpoch !== previewEpoch
    ) {
      refreshedEpoch = previewEpoch;
      void readPreview(current.turn.id, previewEpoch);
    }
  });
  async function toggleSaved(turn: Turn) {
    if (saving()) return;
    setSaving(true);
    try {
      const value = await api<boolean>("turn_bookmark", {
        sid: source,
        id: turn.id,
        saved: !saved(turn),
      });
      if (sid() !== source) return;
      setSavedChange((prev) => {
        const next = new Map(prev);
        next.delete(turn.id);
        if (next.size >= 256) next.delete(next.keys().next().value!);
        return next.set(turn.id, value);
      });
      if (listOpen()) await loadBookmarks();
    } finally {
      setSaving(false);
    }
  }
  async function loadBookmarks() {
    const epoch = ++listEpoch;
    try {
      const rows = await api<Turn[]>("turn_bookmarks", { sid: source });
      if (epoch === listEpoch && sid() === source) setBookmarks(rows);
    } catch (e) {
      if (epoch !== listEpoch || sid() !== source) return;
      closeList();
      throw e;
    }
  }
  function closeList() {
    listEpoch++;
    setListOpen(false);
    setBookmarks(undefined);
  }
  function jump(id: number) {
    hide();
    attempt(props.jump(id));
  }
  function dismissOnBlur(event: FocusEvent) {
    const next = event.relatedTarget;
    if (
      !(next instanceof Node) ||
      (!rail?.contains(next) && !card?.contains(next))
    )
      hideSoon();
  }
  const lastUser = createMemo(() => {
    for (let i = page.items.length - 1; i >= 0; i--)
      if (page.items[i].kind === "user") return page.items[i].id;
  });
  createEffect(() => {
    const anchor = props.past ? props.items[0]?.id : undefined;
    const request = ++revision;
    hide();
    if (anchor == null && lastUser() == null && !page.more) return setTurns([]);
    attempt(
      api<Turn[]>("turns", { sid: source, anchor }).then((rows) => {
        if (request === revision && sid() === source) setTurns(rows);
      }),
    );
  });
  function syncWindow(center?: number) {
    if (!rail?.isConnected) return;
    const height = rail.clientHeight;
    if (center != null) rail.scrollTop = step * (center + 0.5) - height / 2;
    const top = rail.scrollTop;
    batch(() => {
      setFirst(Math.max(0, Math.floor(top / step) - buffer));
      setEnd(Math.ceil((top + height) / step) + buffer);
    });
  }
  function moveFocus(e: KeyboardEvent) {
    if (!rail || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
    const index = Number(
      (e.target as HTMLElement).closest("button")?.dataset.turn,
    );
    if (!Number.isInteger(index)) return;
    if (e.key === "Escape" && hint()) {
      e.stopPropagation();
      hide();
      return;
    }
    if (e.key.toLowerCase() === "b" && turns()[index]) {
      e.preventDefault();
      attempt(toggleSaved(turns()[index]));
      return;
    }
    const last = turns().length - 1;
    const target = new Map([
      ["ArrowUp", Math.max(0, index - 1)],
      ["ArrowDown", Math.min(last, index + 1)],
      ["Home", 0],
      ["End", last],
    ]).get(e.key);
    if (target == null) return;
    e.preventDefault();
    if (target < first() || target >= end()) syncWindow(target);
    rail.querySelector<HTMLButtonElement>(`[data-turn="${target}"]`)?.focus();
  }
  function measure() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const scroll = props.scroll;
      if (!scroll.isConnected || !rail?.isConnected) return;
      const bottom =
        scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 10;
      const list = turns();
      let index = list.length - 1;
      // Following a stream doesn't need layout measurements of earlier turns.
      if (!bottom || props.past) {
        const target =
          scroll.getBoundingClientRect().top + scroll.clientHeight * 0.3;
        let id = props.items[0]?.id || 0;
        for (const el of scroll.querySelectorAll<HTMLElement>("article.user")) {
          if (el.getBoundingClientRect().top > target) break;
          id = Number(el.dataset.msg);
        }
        let lo = 0,
          hi = list.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (list[mid].id <= id) lo = mid + 1;
          else hi = mid;
        }
        index = Math.max(0, lo - 1);
      }
      const center = active() === -1 || !rail.matches(":hover, :focus-within");
      setActive(index);
      syncWindow(center ? index : undefined);
    });
  }
  createEffect(() => {
    turns();
    props.items.length;
    measure();
  });
  onMount(() => {
    const scroll = props.scroll;
    const observer = new ResizeObserver(measure);
    observer.observe(scroll);
    observer.observe(scroll.querySelector(".thread")!);
    scroll.addEventListener("scroll", measure, { passive: true });
    const outside = (event: Event) => {
      if (
        listOpen() &&
        event.target instanceof Node &&
        !card?.contains(event.target)
      )
        hide();
    };
    document.addEventListener("pointerdown", outside);
    // A native or accessibility focus handoff may blur with no related target.
    document.addEventListener("focusin", outside);
    onCleanup(() => {
      observer.disconnect();
      scroll.removeEventListener("scroll", measure);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    });
  });
  onCleanup(() => {
    revision++;
    clearTimeout(previewTimer);
    clearTimeout(closeTimer);
    previewEpoch++;
    listEpoch++;
    cancelAnimationFrame(frame);
  });
  return (
    <Show when={turns().length > 0}>
      <nav
        class="turn-rail"
        ref={rail}
        aria-label="对话导航"
        onPointerLeave={hideSoon}
        onFocusOut={dismissOnBlur}
        onKeyDown={moveFocus}
        onScroll={() => {
          syncWindow();
          const current = hint();
          if (!current) return;
          const anchor = document.activeElement;
          if (
            anchor instanceof HTMLElement &&
            rail?.contains(anchor) &&
            anchor.dataset.turn === String(current.index)
          ) {
            setHint({
              ...current,
              y:
                anchor.getBoundingClientRect().top -
                props.scroll.getBoundingClientRect().top,
            });
          } else hide();
        }}
      >
        <div
          style={{
            height: `${turns().length * step}px`,
            "--turn-step": `${step}px`,
          }}
        >
          <For each={visible()}>
            {(t, i) => {
              const index = () => first() + i();
              const text = `第 ${t.number ?? index() + 1} 轮 · ${compact(t.label)}`;
              return (
                <button
                  style={{ top: `${index() * step}px` }}
                  data-turn={index()}
                  data-distance={
                    hint()
                      ? Math.min(3, Math.abs(hint()!.index - index()))
                      : undefined
                  }
                  aria-label={saved(t) ? `${text} · 已加书签` : text}
                  aria-keyshortcuts="B"
                  data-saved={saved(t) || undefined}
                  tabindex={
                    index() === Math.max(first(), Math.min(active(), end() - 1))
                      ? 0
                      : -1
                  }
                  aria-current={index() === active() ? "step" : undefined}
                  onPointerEnter={(e) => show(t, index(), e.currentTarget)}
                  onFocus={(e) => show(t, index(), e.currentTarget)}
                  onClick={() => jump(t.id)}
                >
                  <span />
                </button>
              );
            }}
          </For>
        </div>
      </nav>
      <Show when={hint()}>
        {(h) => (
          <div
            class="turn-card-position"
            style={{ "--turn-anchor": `${h().y}px` }}
          >
            <div
              class="turn-card"
              ref={card}
              role="region"
              aria-label="轮次预览"
              onPointerEnter={keepOpen}
              onPointerLeave={hideSoon}
              onFocusIn={keepOpen}
              onFocusOut={dismissOnBlur}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.stopPropagation();
                if (listOpen()) {
                  closeList();
                  listTrigger?.focus();
                  return;
                }
                rail
                  ?.querySelector<HTMLButtonElement>(
                    `[data-turn="${h().index}"]`,
                  )
                  ?.focus();
                hide();
              }}
            >
              <div class="turn-card-head">
                <button
                  class="turn-card-prompt ellipsis"
                  title={compact(preview()?.prompt || h().turn.label)}
                  onClick={() => jump(h().turn.id)}
                >
                  {compact(preview()?.prompt || h().turn.label) || "本轮提问"}
                </button>
                <button
                  class="turn-bookmark"
                  aria-pressed={saved(h().turn)}
                  disabled={saving()}
                  aria-label={
                    saved(h().turn) ? "移除本轮书签" : "为本轮添加书签"
                  }
                  title={saved(h().turn) ? "移除书签 (B)" : "添加书签 (B)"}
                  onClick={() => attempt(toggleSaved(h().turn))}
                >
                  <Bookmark />
                </button>
                <button
                  ref={listTrigger}
                  class="turn-bookmarks-toggle"
                  aria-label="对话书签"
                  aria-expanded={listOpen()}
                  onClick={() => {
                    if (listOpen()) return closeList();
                    keepOpen();
                    setListOpen(true);
                    attempt(loadBookmarks());
                  }}
                >
                  全部书签
                </button>
              </div>
              <Show when={!listOpen()}>
                <p>
                  {excerpt(
                    compact(preview()?.reply || "") ||
                      (preview()?.running
                        ? "正在生成回复…"
                        : preview()
                          ? "本轮没有助手回复"
                          : unavailable()
                            ? "未能读取回复预览"
                            : "正在读取回复预览…"),
                  )}
                </p>
              </Show>
              <Show when={listOpen()}>
                <section class="turn-bookmark-list" aria-label="已保存的轮次">
                  <Show
                    when={bookmarks()?.length}
                    fallback={
                      <p>{bookmarks() ? "还没有书签" : "正在读取书签…"}</p>
                    }
                  >
                    <For each={bookmarks()}>
                      {(turn) => (
                        <button
                          class="ellipsis"
                          title={compact(turn.label)}
                          onClick={() => jump(turn.id)}
                        >
                          {compact(turn.label) || "本轮提问"}
                        </button>
                      )}
                    </For>
                  </Show>
                </section>
              </Show>
            </div>
          </div>
        )}
      </Show>
    </Show>
  );
}
