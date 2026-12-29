import { tr } from "./locale";
import "./agentActivity.css";
import {
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import {
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Route,
  Search,
  X,
} from "lucide-solid";
import {
  attempt,
  branch,
  cfg,
  chooseModel,
  current,
  edit,
  effort,
  enabled,
  model,
  modifier,
  hideSidebar,
  leaveFile,
  setDrawer,
  setSettings,
  popup,
  selected,
  setPopup,
  type Item,
  sending,
} from "./state";
import { effortName, efforts, groups, modelLabel, providerId } from "./models";

export function EditMessage(p: { item: Item; close: () => void }) {
  let area!: HTMLTextAreaElement;
  const [text, setText] = createSignal(p.item.body);
  const blocked = () =>
    !text().trim() ||
    sending() ||
    !!edit() ||
    !!current()?.running ||
    !!current()?.pending;
  function fit() {
    area.style.height = "auto";
    area.style.height = `${area.scrollHeight + 2}px`;
  }
  onMount(() => {
    fit();
    area.focus({ preventScroll: true });
    area.setSelectionRange(area.value.length, area.value.length);
    area.closest(".inline-edit")?.scrollIntoView({ block: "nearest" });
  });
  function submit() {
    const s = current();
    if (s && !blocked())
      attempt(branch(s, { before: p.item.id, body: text() }));
  }
  return (
    <div class="inline-edit">
      <textarea
        rows={1}
        ref={area}
        aria-label="编辑此消息"
        value={text()}
        spellcheck={cfg.prefs.appearance.spellcheck}
        onInput={(e) => {
          setText(e.currentTarget.value);
          fit();
        }}
        onKeyDown={(e) => {
          if (e.isComposing) return;
          if (e.key === "Escape") {
            e.stopPropagation();
            p.close();
          }
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div class="row wrap">
        <small class="spacer">
          {current()?.running || current()?.pending
            ? "请先结束任务并处理队列"
            : "发送将创建分支，原对话保留"}
        </small>
        <button class="pill" disabled={sending()} onClick={p.close}>
          {tr("取消")}
        </button>
        <button
          class="pill primary"
          disabled={blocked()}
          title="Ctrl + Enter"
          onClick={submit}
        >
          重新发送
        </button>
      </div>
    </div>
  );
}

export function ModelButtons(p: { toggle: (name: string) => void }) {
  onMount(() => {
    function cycle(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.shiftKey ||
        e.altKey ||
        !(e.ctrlKey || e.metaKey) ||
        e.key.toLowerCase() !== "t" ||
        edit() ||
        (popup() && popup() !== "models") ||
        document.querySelector('dialog[open], [aria-modal="true"]')
      )
        return;
      const item = selected();
      if (!item) return;
      e.preventDefault();
      if (e.repeat) return;
      const levels = efforts(item.protocol);
      chooseModel(
        item.id,
        levels[(levels.indexOf(effort()) + 1) % levels.length],
        true,
      );
    }
    window.addEventListener("keydown", cycle);
    onCleanup(() => window.removeEventListener("keydown", cycle));
  });
  return (
    <button
      disabled={!!edit()}
      class="model"
      aria-label={tr("选择模型")}
      aria-expanded={popup() === "models"}
      title={selected() ? modelLabel(selected()!) : "选择模型"}
      onClick={() => p.toggle("models")}
    >
      <span class="ellipsis">{selected()?.model || tr("选择模型")}</span>
      <Show when={selected()}>
        <span class="effort-label">{tr(effortName[effort()])}</span>
      </Show>
      <ChevronDown size={13} />
    </button>
  );
}
function EffortSlider() {
  const levels = createMemo(() => efforts(selected()?.protocol || ""));
  const [preview, setPreview] = createSignal<number>();
  const position = () => preview() ?? Math.max(0, levels().indexOf(effort()));
  const label = () => tr(effortName[levels()[position()]]);
  function commit(index: number) {
    setPreview(undefined);
    const value = levels()[index];
    if (value != null && value !== effort()) chooseModel(model(), value, true);
  }
  return (
    <div class="effort-control">
      <div class="row strength-title">
        <span>{tr("思考强度")}</span>
        <kbd>{modifier}+T</kbd>
      </div>
      <div
        class="strength"
        style={{ "--progress": position() / (levels().length - 1) }}
      >
        <div class="strength-track" aria-hidden="true">
          <div />
        </div>
        <div class="strength-stops" aria-hidden="true">
          <For each={levels()}>
            {(_, i) => <i classList={{ filled: i() <= position() }} />}
          </For>
        </div>
        <input
          type="range"
          min="0"
          max={levels().length - 1}
          step="1"
          aria-label={tr("思考强度")}
          aria-valuetext={label()}
          value={position()}
          onInput={(e) => setPreview(e.currentTarget.valueAsNumber)}
          onChange={(e) => commit(e.currentTarget.valueAsNumber)}
          onPointerCancel={() => setPreview(undefined)}
        />
      </div>
      <div class="effort-levels" role="group" aria-label={tr("思考强度")}>
        <For each={levels()}>
          {(level, i) => (
            <button
              type="button"
              aria-pressed={position() === i()}
              onClick={() => commit(i())}
            >
              {tr(effortName[level])}
            </button>
          )}
        </For>
      </div>
    </div>
  );
}

export function ModelPicker() {
  const [query, setQuery] = createSignal("");
  const [provider, setProvider] = createSignal("");
  const [menu, setMenu] = createSignal(false);
  const providers = createMemo(() => groups(cfg.models.filter(enabled)));
  const active = () => selected() && providerId(selected()!);
  const rows = createMemo(
    () =>
      providers().find((g) => providerId(g[0]) === (provider() || active())) ??
      providers()[0],
  );
  const matches = createMemo(() =>
    rows()?.filter((m) =>
      modelLabel(m).toLowerCase().includes(query().trim().toLowerCase()),
    ),
  );
  let panel!: HTMLDivElement,
    trigger!: HTMLButtonElement,
    search!: HTMLInputElement;
  async function manage() {
    if (!(await leaveFile())) return;
    hideSidebar();
    setPopup("");
    setDrawer("");
    setSettings("models");
  }
  function toggleMenu(open: boolean) {
    setMenu(open);
    if (open)
      panel
        .querySelector<HTMLButtonElement>(
          '.provider-flyout [aria-pressed="true"]',
        )
        ?.focus({ preventScroll: true });
    else trigger.focus({ preventScroll: true });
  }
  onMount(() => {
    const close = () => setPopup("");
    const outside = (e: Event) => {
      if (!(e.target instanceof Element) || e.target.closest(".toolbar .model"))
        return;
      if (!panel.contains(e.target)) return close();
      if (!e.target.closest(".provider-flyout, .provider-trigger"))
        setMenu(false);
    };
    const selectedRow = panel.querySelector<HTMLElement>(
      '.provider-options [aria-pressed="true"]',
    );
    selectedRow?.scrollIntoView({ block: "nearest" });
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    window.addEventListener("blur", close);
    onCleanup(() => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      window.removeEventListener("blur", close);
    });
  });
  function move(e: KeyboardEvent) {
    if (
      e.isComposing ||
      (e.target instanceof Element && e.target.closest(".effort-control"))
    )
      return;
    if (menu() && (e.key === "Escape" || e.key === "ArrowRight")) {
      e.preventDefault();
      e.stopPropagation();
      toggleMenu(false);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const buttons = Array.from(
      panel.querySelectorAll<HTMLButtonElement>(
        menu() ? ".provider-flyout button" : ".provider-options button",
      ),
    );
    if (!buttons.length) return;
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0 && e.key !== "ArrowDown") return;
    e.preventDefault();
    buttons[
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? buttons.length - 1
          : (i + buttons.length + (e.key === "ArrowDown" ? 1 : -1)) %
            buttons.length
    ].focus();
  }
  return (
    <div
      class="model-panel"
      role="dialog"
      aria-label="模型与思考强度"
      ref={panel}
      onKeyDown={move}
    >
      <Show
        when={rows()}
        fallback={
          <div class="empty-text" role="status">
            {tr("暂无可用模型")}
          </div>
        }
      >
        {(group) => (
          <>
            <button
              class="provider-trigger"
              ref={trigger}
              aria-label={tr("选择供应商")}
              aria-expanded={menu()}
              title={group()[0].name}
              onClick={() => toggleMenu(!menu())}
            >
              {group()[0].connector === "magpie" ? (
                <Route size={15} />
              ) : (
                <Box size={15} />
              )}
              <span class="ellipsis">{group()[0].name}</span>
              <span class="api-tag">
                {group()[0].connector === "magpie" ? "Magpie" : "API"}
              </span>
              <ChevronRight size={14} />
            </button>
            <Show when={menu()}>
              <div class="provider-flyout">
                <div class="provider-scroll">
                  <For each={providers()}>
                    {(options) => (
                      <button
                        aria-pressed={
                          providerId(options[0]) === providerId(group()[0])
                        }
                        title={options[0].name}
                        onClick={() => {
                          setProvider(providerId(options[0]));
                          setQuery("");
                          setMenu(false);
                          search.focus({ preventScroll: true });
                        }}
                      >
                        {options[0].connector === "magpie" ? (
                          <Route size={15} />
                        ) : (
                          <Box size={15} />
                        )}
                        <span class="ellipsis">{options[0].name}</span>
                        <span class="api-tag">
                          {options[0].connector === "magpie" ? "Magpie" : "API"}
                        </span>
                        {providerId(options[0]) === providerId(group()[0]) && (
                          <Check size={15} />
                        )}
                      </button>
                    )}
                  </For>
                </div>
                <button class="manage-models" onClick={() => attempt(manage())}>
                  {tr("管理模型")}
                </button>
              </div>
            </Show>
            <div class="model-section">
              <div class="row model-search">
                <span>{tr("模型")}</span>
                <Search size={13} />
                <input
                  ref={search}
                  type="text"
                  aria-label={tr("搜索模型")}
                  placeholder={`${tr("搜索模型")}…`}
                  value={query()}
                  onInput={(e) => setQuery(e.currentTarget.value)}
                />
                <Show when={query()}>
                  <button
                    aria-label="清空搜索"
                    onClick={() => {
                      setQuery("");
                      search.focus();
                    }}
                  >
                    <X size={14} />
                  </button>
                </Show>
              </div>
              <div class="picker-list provider-options">
                <For
                  each={matches()}
                  fallback={
                    <div class="empty-text" role="status">
                      {tr("没有匹配的模型")}
                    </div>
                  }
                >
                  {(m) => (
                    <button
                      title={modelLabel(m)}
                      aria-pressed={model() === m.id}
                      onClick={() => {
                        if (m.id !== model()) chooseModel(m.id, null, true);
                      }}
                    >
                      <span class="ellipsis">{m.model}</span>
                      <Show
                        when={
                          m.connector === "magpie" &&
                          /^(group|auto)\//.test(m.model)
                        }
                      >
                        <span class="api-tag">路由组</span>
                      </Show>
                      {model() === m.id && <Check size={14} />}
                    </button>
                  )}
                </For>
              </div>
            </div>
            <Show
              when={
                selected() && active() === providerId(group()[0]) && model()
              }
              keyed
            >
              {(_id) => <EffortSlider />}
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
