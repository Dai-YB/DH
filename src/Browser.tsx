import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import {
  ArrowLeft,
  ArrowRight,
  BookOpenText,
  Compass,
  ArrowUpRight,
  Monitor,
  ShieldCheck,
  Shield,
  LoaderCircle,
  Camera,
  Copy,
  ExternalLink,
  Globe,
  Maximize2,
  Minimize2,
  Plus,
  RefreshCw,
  Square,
  X,
} from "lucide-solid";
import {
  api,
  attempt,
  cfg,
  compactLayout,
  copyText,
  notify,
  pid,
  popup,
  savePreferences,
  sidebar,
  sid,
} from "./state";
import { confirming } from "./Confirm";
import { Approval } from "./Chat";
import {
  addTab,
  address,
  browserOverlay,
  setBrowserOverlay,
  closeTab,
  currentTab,
  external,
  here,
  requestedUrl,
  requestUrl,
  selectTab,
  tabLabel,
  tabs,
  view,
  type WebTab,
} from "./browserState";
import "./browser.css";

export function Browser(p: { resizing: boolean }) {
  let space!: HTMLDivElement, bar!: HTMLInputElement;
  const [value, setValue] = createSignal("");
  const [blank, setBlank] = createSignal(!currentTab());
  const [target, setTarget] = createSignal("system");
  const [image, setImage] = createSignal("");
  const [reader, setReader] = createSignal<{
    title: string;
    url: string;
    text: string;
    truncated: boolean;
  }>();
  const [busy, setBusy] = createSignal(false);
  const [wide, setWide] = createSignal(false);
  const narrow = matchMedia("(max-width: 1050px)");
  const [overlay, setOverlay] = createSignal(narrow.matches);
  createEffect(() => setBrowserOverlay(overlay() || wide()));
  onCleanup(() => setBrowserOverlay(false));
  const selected = createMemo(() => (blank() ? undefined : currentTab()));
  const blocked = () =>
    // A native WebView sits above HTML, including pointer-capturing overlays.
    p.resizing ||
    popup() ||
    confirming() ||
    (compactLayout() && sidebar()) ||
    image() ||
    reader();
  let previousOwner = sid(),
    previousProject = pid();
  let active: WebTab | undefined,
    layout = "",
    frame = 0,
    disposed = false,
    revision = 0;
  function bounds() {
    const r = space.getBoundingClientRect(),
      scale = window.devicePixelRatio || 1;
    return {
      x: Math.max(0, Math.round(r.x * scale)),
      y: Math.max(0, Math.round(r.y * scale)),
      width: Math.max(1, Math.round(r.width * scale)),
      height: Math.max(1, Math.round(r.height * scale)),
    };
  }
  function hide() {
    if (active) {
      const current = tabs().find((t) => t.id === active?.id);
      if (current) attempt(view(current, "hide"));
    }
    active = undefined;
    layout = "";
  }
  function sync() {
    frame = 0;
    const t = selected();
    if (
      !t ||
      disposed ||
      blocked() ||
      !space.isConnected ||
      space.clientWidth < 2 ||
      space.clientHeight < 2 ||
      document.hidden
    )
      return hide();
    const r = bounds(),
      key = [t.id, t.sid, r.x, r.y, r.width, r.height].join(":");
    if (key === layout) return;
    layout = key;
    active = t;
    attempt(
      view(t, "show", r).catch((err) => {
        if (!disposed && layout === key) {
          layout = "";
          notify(err);
        }
      }),
    );
  }
  function resize() {
    if (!frame && !disposed) frame = requestAnimationFrame(sync);
  }
  function resetPreview() {
    revision++;
    setImage("");
    setReader(undefined);
    setBusy(false);
  }
  function newTab() {
    resetPreview();
    setBlank(true);
    setValue("");
    bar.focus();
  }
  function localAddress() {
    setValue("http://localhost:");
    bar.focus();
    bar.setSelectionRange(value().length, value().length);
  }
  function choose(t: WebTab) {
    resetPreview();
    selectTab(t.id);
    setBlank(false);
    setValue(t.url);
  }
  function remove(t: WebTab) {
    if (selected()?.id === t.id) {
      resetPreview();
      active = undefined;
      layout = "";
    }
    closeTab(t);
    if (!currentTab()) newTab();
  }
  async function go(raw: string, fresh = false) {
    const url = address(raw),
      tab = selected();
    resetPreview();
    bar.blur();
    setValue(url);
    if (!tab || fresh) {
      const created = addTab(url, bounds());
      setBlank(false);
      try {
        await created;
      } finally {
        if (!currentTab() && !disposed) setBlank(true);
      }
    } else {
      await view(tab, "go", { url });
    }
    resize();
  }
  async function capture(read: boolean) {
    const tab = selected();
    if (!tab || busy()) return;
    const current = ++revision;
    setBusy(true);
    try {
      if (read) {
        const text = await api<{
          title: string;
          url: string;
          text: string;
          truncated: boolean;
        }>("web_fetch", { url: tab.url });
        if (current === revision && selected()?.id === tab.id) setReader(text);
      } else {
        const { jpeg } = await view<{ jpeg: string }>(tab, "screenshot");
        if (current === revision && selected()?.id === tab.id)
          setImage("data:image/jpeg;base64," + jpeg);
      }
    } finally {
      if (current === revision) setBusy(false);
    }
  }
  createEffect(() => {
    const owner = sid(),
      project = pid();
    if (previousOwner === owner && previousProject === project) return;
    previousOwner = owner;
    previousProject = project;
    resetPreview();
    const tab = untrack(currentTab);
    setBlank(!tab);
    setValue(tab?.url || "");
  });
  createEffect(() => {
    const t = selected();
    if (t && !disposed && document.activeElement !== bar) setValue(t.url);
  });
  createEffect(() => {
    const t = selected();
    if (blocked() || !t || (active && active.id !== t.id)) hide();
    sidebar();
    wide();
    resize();
  });
  createEffect(() => {
    const request = requestedUrl();
    if (request && request.sid === sid() && request.project === pid()) {
      requestUrl(undefined);
      untrack(() => attempt(go(request.url, true)));
    }
  });
  createEffect(() => {
    const wideMode = wide();
    space.closest(".work")?.classList.toggle("web-wide", wideMode);
    resize();
  });
  onMount(() => {
    const parent = space.closest(".work");
    const mediaChanged = () => setOverlay(narrow.matches);
    narrow.addEventListener("change", mediaChanged);
    const observer = new ResizeObserver(resize);
    observer.observe(space);
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", resize);
    const focusAddress = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "l" &&
        !blocked()
      ) {
        e.preventDefault();
        bar.focus();
        bar.select();
      }
    };
    window.addEventListener("keydown", focusAddress);
    if (blank()) bar.focus();
    onCleanup(() => {
      disposed = true;
      narrow.removeEventListener("change", mediaChanged);
      revision++;
      hide();
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("keydown", focusAddress);
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", resize);
      parent?.classList.remove("web-wide");
    });
  });
  return (
    <div class="web-panel" aria-label="网页工作区">
      <div class="row web-tabs">
        <div class="row web-pages">
          <Show when={blank()}>
            <div class="row web-tab web-new active">
              <Globe />
              新标签页
            </div>
          </Show>
          <For each={tabs().filter(here)}>
            {(t) => (
              <div
                class="row web-tab"
                classList={{ active: t.id === selected()?.id }}
              >
                <button
                  class="ellipsis"
                  title={t.url}
                  aria-pressed={t.id === selected()?.id}
                  onClick={() => choose(t)}
                >
                  <Show when={t.loading} fallback={<Globe />}>
                    <LoaderCircle class="web-spin" />
                  </Show>
                  <span class="ellipsis">{tabLabel(t)}</span>
                </button>
                <button
                  aria-label={`关闭网页 ${tabLabel(t)}`}
                  onClick={() => remove(t)}
                >
                  <X />
                </button>
              </div>
            )}
          </For>
        </div>
        <button title="新建网页" aria-label="新建网页" onClick={newTab}>
          <Plus />
        </button>
        <button
          title={wide() ? "恢复分栏" : "展开网页"}
          aria-label={wide() ? "恢复分栏" : "展开网页"}
          onClick={() => setWide(!wide())}
        >
          {wide() ? <Minimize2 /> : <Maximize2 />}
        </button>
      </div>
      <form
        class="row web-nav"
        onSubmit={(e) => {
          e.preventDefault();
          attempt(go(value()));
        }}
      >
        <For
          each={
            [
              ["back", "后退", ArrowLeft],
              ["forward", "前进", ArrowRight],
            ] as const
          }
        >
          {([op, label, Icon]) => (
            <button
              type="button"
              aria-label={label}
              title={label}
              disabled={!selected()}
              onClick={() => {
                const t = selected();
                if (t) {
                  resetPreview();
                  attempt(view(t, op));
                }
              }}
            >
              <Icon />
            </button>
          )}
        </For>
        <button
          type="button"
          disabled={!selected()}
          aria-label={selected()?.loading ? "停止加载" : "刷新网页"}
          title={selected()?.loading ? "停止加载" : "刷新网页"}
          onClick={() => {
            const t = selected();
            if (!t) return;
            resetPreview();
            attempt(view(t, t.loading ? "stop" : "reload"));
          }}
        >
          <Show when={selected()?.loading} fallback={<RefreshCw />}>
            <Square />
          </Show>
        </button>
        <div class="web-address">
          <input
            ref={bar}
            aria-label="网页地址"
            placeholder="输入网址或本地地址"
            title="网页地址 · Ctrl+L"
            spellcheck={false}
            autocomplete="off"
            value={value()}
            onInput={(e) => setValue(e.currentTarget.value)}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setValue(selected()?.url || "");
                bar.blur();
              }
            }}
          />
          <button
            type="submit"
            aria-label="访问网页"
            title="访问网页"
            disabled={!value().trim()}
          >
            <ArrowUpRight />
          </button>
        </div>
      </form>
      <div
        ref={space}
        class="web-space"
        classList={{ "is-loading": !!selected()?.loading }}
      >
        <Show when={!selected()}>
          <div class="web-empty">
            <div class="web-compass" aria-hidden="true">
              <Compass />
            </div>
            <strong>浏览网页</strong>
            <p>在地址栏输入网址，或预览本地项目。</p>
            <button class="web-local" onClick={localAddress}>
              <Monitor />
              输入本地端口
            </button>
            <small>
              按 <kbd>Ctrl</kbd> + <kbd>L</kbd> 定位地址栏
            </small>
          </div>
        </Show>
        <Show when={reader() || image()}>
          <div class="web-preview">
            <div class="row">
              <strong>{image() ? "截图预览 · 仅本机" : "网页正文"}</strong>
              <span class="spacer" />
              <Show when={reader()}>
                {(data) => (
                  <button
                    title="复制正文和来源"
                    onClick={() =>
                      attempt(copyText(data().text + "\n\n来源：" + data().url))
                    }
                  >
                    <Copy />
                  </button>
                )}
              </Show>
              <button onClick={resetPreview}>返回网页</button>
            </div>
            <Show when={image()}>
              {(src) => <img src={src()} alt="当前网页截图" />}
            </Show>
            <Show when={reader()}>
              {(data) => (
                <article>
                  <h3>{data().title}</h3>
                  <small>{data().url}</small>
                  <p>{data().text}</p>
                  {data().truncated && <small>正文已节选</small>}
                </article>
              )}
            </Show>
          </div>
        </Show>
      </div>
      <Show when={browserOverlay()}>
        <Approval />
      </Show>
      <div class="row web-actions">
        <div class="row web-external">
          <select
            aria-label="外部浏览器"
            value={target()}
            onChange={(e) => setTarget(e.currentTarget.value)}
          >
            <option value="system">系统默认</option>
            <option value="edge">Edge</option>
            <option value="chrome">Chrome</option>
          </select>
          <button
            disabled={!value().trim()}
            title="用外部浏览器打开"
            aria-label="用外部浏览器打开"
            onClick={() => attempt(external(value(), target()))}
          >
            <ExternalLink />
          </button>
        </div>
        <button
          aria-label="正文"
          disabled={!selected() || busy()}
          onClick={() => attempt(capture(true))}
          title="匿名读取公共网页，不使用登录信息"
        >
          <BookOpenText />
          <span>正文</span>
        </button>
        <button
          disabled={!selected() || busy()}
          aria-label="截取网页"
          title="仅在本机预览，不发给模型"
          onClick={() => attempt(capture(false))}
        >
          <Camera />
        </button>
        <span class="spacer" />
        <button
          class="web-grant"
          aria-pressed={cfg.prefs.browser}
          onClick={() =>
            attempt(savePreferences({ browser: !cfg.prefs.browser }))
          }
          title="开启后主模型可以提出网页操作请求，每次仍需确认"
        >
          <Show when={cfg.prefs.browser} fallback={<Shield />}>
            <ShieldCheck />
          </Show>
          {cfg.prefs.browser ? "逐次授权" : "仅手动"}
        </button>
      </div>
    </div>
  );
}
