import { tr } from "./locale";
import { describeFailure } from "./requestFailure";
import "./agentActivity.css";
import { EffortControl } from "./EffortControl";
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
  CircleAlert,
  Copy,
  GitBranch,
  RotateCcw,
  CircleStop,
  Route,
} from "lucide-solid";
import {
  api,
  attempt,
  branch,
  sid,
  cfg,
  chooseModel,
  current,
  copyMessage,
  edit,
  effort,
  enabled,
  model,
  modifier,
  hideSidebar,
  leaveFile,
  live,
  setDrawer,
  setSettings,
  page,
  popup,
  selected,
  setPopup,
  type Item,
  sending,
} from "./state";
import { effortName, efforts, groups, modelLabel, providerId } from "./models";

export function EditMessage(p: { item: Item; close: () => void }) {
  let area!: HTMLTextAreaElement;
  const [loading, setLoading] = createSignal(
    !!p.item.activity?.workflow_preview,
  );
  const [text, setText] = createSignal(loading() ? "" : p.item.body);
  const blocked = () =>
    !text().trim() ||
    sending() ||
    !!edit() ||
    !!current()?.running ||
    !!current()?.pending;
  function fit() {
    area.style.height = "auto";
    area.style.height =
      text().length > 32768 ? "12rem" : `${area.scrollHeight + 2}px`;
  }
  onMount(() => {
    let width = area.clientWidth;
    const observer = new ResizeObserver(() => {
      if (area.clientWidth === width) return;
      width = area.clientWidth;
      fit();
    });
    observer.observe(area);
    onCleanup(() => observer.disconnect());
    if (!loading()) return focusEditor();
    const source = sid();
    attempt(
      api<string>("message_part", { sid: source, id: p.item.id, whole: true })
        .then((raw) => {
          if (!area.isConnected || source !== sid()) return;
          setText(raw);
          setLoading(false);
          focusEditor();
        })
        .catch((error) => {
          p.close();
          throw error;
        }),
    );
  });
  function focusEditor() {
    fit();
    area.focus({ preventScroll: true });
    area.setSelectionRange(area.value.length, area.value.length);
    area.closest(".inline-edit")?.scrollIntoView({ block: "nearest" });
  }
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
        aria-label={tr("编辑此消息")}
        disabled={loading()}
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
      <div class="edit-footer">
        <small title={tr("原对话将保留")}>
          <GitBranch />
          {current()?.running || current()?.pending
            ? tr("请先结束任务并处理队列")
            : tr("发送至新分支")}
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
          {tr("重新发送")}
        </button>
      </div>
    </div>
  );
}

async function manageModels() {
  if (!(await leaveFile())) return;
  hideSidebar();
  setPopup("");
  setDrawer("");
  setSettings("models");
}

export function RequestFailure(p: { item: Item }) {
  if (p.item.body === "任务已停止。请核对已执行的操作。")
    return (
      <div class="request-stopped">
        <CircleStop size={16} />
        {tr("任务已停止。请核对已执行的操作。")}
      </div>
    );
  const { status, title, hint, settings } = describeFailure(p.item.body);
  // Never replay a turn containing tool calls, partial output or a folded workflow.
  const prompt = () => {
    const user = page.items.at(-2);
    if (
      !p.item.body.startsWith("模型请求未完成:") ||
      !p.item.job ||
      page.items.at(-1)?.id !== p.item.id ||
      user?.kind !== "user" ||
      user.job !== p.item.job ||
      user.activity?.workflow_preview ||
      user.body.startsWith("/workflow ")
    )
      return;
    return user;
  };
  function retry() {
    const user = prompt(),
      session = current();
    if (user && session)
      attempt(branch(session, { before: user.id, body: user.body }));
  }
  return (
    <div class="request-failure">
      <details open={!hint}>
        <summary
          aria-label={
            tr("错误详情") + " · " + tr(title) + (status ? " HTTP " + status : "")
          }
        >
          <CircleAlert size={17} />
          <strong>{tr(title)}</strong>
          <span>
            {status ? "HTTP " + status : tr("错误详情")}
            <ChevronDown size={14} />
          </span>
        </summary>
        <div class="failure-detail">
          <div>{p.item.body}</div>
          <button onClick={() => attempt(copyMessage(p.item))}>
            <Copy size={14} />
            {tr("复制原因")}
          </button>
        </div>
      </details>
      <Show when={hint}>
        <p>{tr(hint)}</p>
      </Show>
      <div class="failure-actions">
        <Show when={settings}>
          <button onClick={() => attempt(manageModels())}>
            {tr("模型设置")}
          </button>
        </Show>
        <Show
          when={
            prompt() &&
            !current()?.running &&
            !current()?.pending &&
            !live.phase
          }
        >
          <button disabled={sending() || !!edit()} onClick={retry}>
            <RotateCcw size={14} />
            {tr("在新分支重试")}
          </button>
        </Show>
      </div>
    </div>
  );
}

export const modelPanelOpen = () =>
  popup() === "models" || popup() === "model-list";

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
        (popup() && !modelPanelOpen()) ||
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
      aria-expanded={modelPanelOpen()}
      title={selected() ? modelLabel(selected()!) : "选择模型"}
      onClick={() =>
        p.toggle(popup() === "model-list" ? "model-list" : "models")
      }
    >
      <span class="ellipsis">{selected()?.model || tr("选择模型")}</span>
      <Show when={selected()}>
        <span class="effort-label">{tr(effortName[effort()])}</span>
      </Show>
      <ChevronDown size={13} />
    </button>
  );
}
export function ModelPicker() {
  const [expanded, setExpanded] = createSignal(popup() === "model-list");
  const [provider, setProvider] = createSignal("");
  const [menu, setMenu] = createSignal(false);
  const providers = createMemo(() => groups(cfg.models.filter(enabled)));
  const active = () => selected() && providerId(selected()!);
  const rows = createMemo(
    () =>
      providers().find((g) => providerId(g[0]) === (provider() || active())) ??
      providers()[0],
  );
  let panel!: HTMLDivElement, trigger!: HTMLButtonElement;
  function focusModel() {
    const row =
      panel.querySelector<HTMLButtonElement>(
        '.provider-options [aria-pressed="true"]',
      ) ?? panel.querySelector<HTMLButtonElement>(".provider-options button");
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
  }
  function showModels(open: boolean) {
    setMenu(false);
    setProvider("");
    setExpanded(open);
    if (open) focusModel();
    else
      panel
        .querySelector<HTMLButtonElement>(".effort-current")
        ?.focus({ preventScroll: true });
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
    if (expanded()) focusModel();
    else
      panel
        .querySelector<HTMLInputElement>('input[type="range"]')
        ?.focus({ preventScroll: true });
  });
  function dismissProvider(e: Event) {
    if (
      menu() &&
      e.target instanceof Element &&
      !e.target.closest(".provider-flyout, .provider-trigger")
    )
      setMenu(false);
  }
  function move(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (menu() && (e.key === "Escape" || e.key === "ArrowRight")) {
      e.preventDefault();
      e.stopPropagation();
      toggleMenu(false);
      return;
    }
    if (e.key === "Escape" && expanded() && selected()) {
      e.preventDefault();
      e.stopPropagation();
      showModels(false);
      return;
    }
    if (e.target instanceof Element && e.target.closest(".effort-control"))
      return;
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
      onPointerDown={dismissProvider}
      onFocusIn={dismissProvider}
    >
      <Show
        when={rows()}
        fallback={
          <div class="empty-text" role="status">
            {tr("暂无可用模型")}
            <button
              class="manage-models"
              onClick={() => attempt(manageModels())}
            >
              {tr("管理模型")}
            </button>
          </div>
        }
      >
        {(group) => (
          <>
            <Show when={expanded() || !selected()}>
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
                            setMenu(false);
                            focusModel();
                          }}
                        >
                          {options[0].connector === "magpie" ? (
                            <Route size={15} />
                          ) : (
                            <Box size={15} />
                          )}
                          <span class="ellipsis">{options[0].name}</span>
                          <span class="api-tag">
                            {options[0].connector === "magpie"
                              ? "Magpie"
                              : "API"}
                          </span>
                          {providerId(options[0]) ===
                            providerId(group()[0]) && <Check size={15} />}
                        </button>
                      )}
                    </For>
                  </div>
                  <button
                    class="manage-models"
                    onClick={() => attempt(manageModels())}
                  >
                    {tr("管理模型")}
                  </button>
                </div>
              </Show>
              <div class="model-section">
                <div class="picker-list provider-options">
                  <For each={group()}>
                    {(m) => (
                      <button
                        title={modelLabel(m)}
                        aria-pressed={model() === m.id}
                        onClick={() => {
                          if (m.id !== model())
                            chooseModel(m.id, undefined, true);
                          showModels(false);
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
            </Show>
            <Show when={selected() && model()} keyed>
              {(id) => (
                <EffortControl
                  model={selected()!.model}
                  protocol={selected()!.protocol}
                  value={effort()}
                  shortcut={modifier + "+T"}
                  change={(value) => chooseModel(id, value, true)}
                  expanded={expanded()}
                  locate={() => showModels(!expanded())}
                />
              )}
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
