import { tr } from "./locale";
import { createSignal, For, onMount, Show, type JSX } from "solid-js";
import { Copy, Trash2, Check } from "lucide-solid";
import {
  api,
  attempt,
  cfg,
  native,
  notify,
  savePreferences,
  uuid,
  type RequestProfile,
} from "./state";
import { Row } from "./SettingRow";
import { ask } from "./Confirm";

const counts = [0, 5, 10, 20];
export function RetrySettings() {
  const [custom, setCustom] = createSignal(!counts.includes(cfg.prefs.retries)),
    [text, setText] = createSignal(String(cfg.prefs.retries));
  const valid = () => /^\d{1,3}$/.test(text()) && +text() <= 100;
  return (
    <div class="retry-options row wrap">
      <select
        aria-label={tr("断线重试次数")}
        value={custom() ? "custom" : String(cfg.prefs.retries)}
        onChange={(e) => {
          const v = e.currentTarget.value;
          setCustom(v === "custom");
          if (v === "custom") setText(String(cfg.prefs.retries));
          else attempt(savePreferences({ retries: +v }));
        }}
      >
        <For each={counts}>
          {(n) => (
            <option value={n} selected={!custom() && cfg.prefs.retries === n}>
              {n ? `${n} 次` : "不重试"}
            </option>
          )}
        </For>
        <option value="custom" selected={custom()}>
          自定义
        </option>
      </select>
      <Show when={custom()}>
        <form
          class="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid())
              attempt(
                savePreferences({ retries: +text() }).then(() =>
                  notify("重试次数已保存"),
                ),
              );
          }}
        >
          <input
            type="number"
            aria-label="自定义重试次数"
            title="0 至 100 次"
            min="0"
            max="100"
            required
            value={text()}
            onInput={(e) => setText(e.currentTarget.value)}
          />
          <button
            class="pill"
            title="保存重试次数"
            aria-label="保存重试次数"
            disabled={!valid() || +text() === cfg.prefs.retries}
          >
            <Check />
          </button>
        </form>
        <Show when={!valid()}>
          <small role="alert">请输入 0 到 100 的整数</small>
        </Show>
      </Show>
    </div>
  );
}
const names: Record<string, string> = {
  dh: "DH",
  auto: "自动匹配协议",
  codex: "Codex CLI",
  claude: "Claude Code",
  "claude-vscode": "Claude Code · VS Code",
  gemini: "Gemini CLI",
  antigravity: "Antigravity CLI",
};
const [presets, setPresets] = createSignal<RequestProfile[]>([]);
let fetching = false;
function ensurePresets() {
  if (!native || fetching || presets().length) return;
  fetching = true;
  attempt(
    api<RequestProfile[]>("request_presets")
      .then(setPresets)
      .finally(() => {
        fetching = false;
      }),
  );
}
function templateLabel(id: string, name: string) {
  if (id === "auto" || id === "dh") return name;
  const version = presets()
    .find((t) => t.id === id)
    ?.ua.match(/\/(\d+\.\d+\.\d+)$/)?.[1];
  return version ? `${name} · ${version}` : name;
}
export function TemplateSelect(p: {
  label: string;
  value: string;
  inherit?: string;
  change: (id: string) => void;
  disabled?: boolean;
}) {
  onMount(ensurePresets);
  return (
    <select
      aria-label={p.label}
      disabled={p.disabled}
      value={p.value}
      onChange={(e) => p.change(e.currentTarget.value)}
    >
      <Show when={p.inherit}>
        <option value="" selected={!p.value}>
          {p.inherit}
        </option>
      </Show>
      <For each={Object.entries(names)}>
        {([id, name]) => (
          <option value={id} selected={p.value === id}>
            {templateLabel(id, name)}
          </option>
        )}
      </For>
      <For each={cfg.prefs.templates.custom}>
        {(t) => (
          <option value={t.id} selected={p.value === t.id}>
            {t.name}
          </option>
        )}
      </For>
    </select>
  );
}
function headerText(t: RequestProfile) {
  return Object.entries(t.headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}
export function RequestSettings(p: { children: JSX.Element }) {
  const [draft, setDraft] = createSignal<RequestProfile>(),
    [headers, setHeaders] = createSignal(""),
    [busy, setBusy] = createSignal(false),
    [error, setError] = createSignal("");
  const templates = () => cfg.prefs.templates;
  const all = () => [...presets(), ...templates().custom];
  const current = () => templates().default || "dh";
  const used = (id: string) =>
    current() === id ||
    cfg.models.some((m) => m.template === id || m.model_template === id);

  function copy(t: RequestProfile) {
    setError("");
    setHeaders(headerText(t));
    setDraft({ ...t, name: t.name + " · 副本", id: uuid() });
  }
  async function persist(id: string, custom = templates().custom) {
    if (busy()) return;
    setBusy(true);
    setError("");
    try {
      await savePreferences({ templates: { default: id, custom } });
      notify("请求模板已保存");
    } finally {
      setBusy(false);
    }
  }
  async function remove(t: RequestProfile) {
    if (used(t.id)) return notify("请先解除模板绑定");
    if (await ask("删除请求模板？", t.name, "删除", true))
      await persist(
        current(),
        templates().custom.filter((x) => x.id !== t.id),
      );
  }
  async function submit() {
    const t = draft();
    if (!t || busy()) return;
    try {
      const extra: Record<string, string> = {};
      for (const line of headers().split("\n")) {
        if (!line.trim()) continue;
        const i = line.indexOf(":");
        const k = line.slice(0, i).trim().toLowerCase();
        if (i < 1 || !k || Object.hasOwn(extra, k))
          throw Error("请逐行填写不重复的「名称: 值」");
        extra[k] = line.slice(i + 1).trim();
      }
      if (!t.name.trim() || all().some((x) => x.name === t.name.trim()))
        throw Error("请填写新的模板名称，便于切换版本");
      await persist(current(), [
        ...templates().custom,
        { ...t, name: t.name.trim(), ua: t.ua.trim(), headers: extra },
      ]);
      setDraft(undefined);
    } catch (e) {
      setError(String(e));
    }
  }
  return (
    <>
      <Row
        label={tr("默认请求模板")}
        note="自动保存。优先使用模型模板，其次是供应商模板，最后使用全局默认值。"
      >
        <TemplateSelect
          label={tr("默认请求模板")}
          value={current()}
          disabled={busy()}
          change={(v) => attempt(persist(v))}
        />
      </Row>
      <Show when={current() === "auto"}>
        <p>
          Responses → Codex CLI，Messages → Claude Code，Gemini → Antigravity
          CLI，Chat Completions → DH。
        </p>
      </Show>
      {p.children}
      <Show when={draft()}>
        {(d) => (
          <form
            class="settings-form"
            ref={(el) =>
              queueMicrotask(() => el.scrollIntoView({ block: "nearest" }))
            }
            onSubmit={(e) => {
              e.preventDefault();
              attempt(submit());
            }}
          >
            <label>
              模板名称
              <input
                required
                maxlength={64}
                value={d().name}
                onInput={(e) =>
                  setDraft({ ...d(), name: e.currentTarget.value })
                }
              />
            </label>
            <label>
              User-Agent
              <input
                required
                maxlength={512}
                spellcheck={false}
                value={d().ua}
                onInput={(e) => setDraft({ ...d(), ua: e.currentTarget.value })}
              />
            </label>
            <label>
              附加请求头
              <textarea
                rows="3"
                maxlength={9000}
                spellcheck={false}
                placeholder="X-Client-Name: MyApp"
                value={headers()}
                onInput={(e) => setHeaders(e.currentTarget.value)}
              />
            </label>
            <small>
              每行一个，支持普通 X- 扩展头、Accept-Language、OpenAI-Beta 和
              Anthropic-Beta。仅填非敏感值，模板以明文保存在本机，不可用于存放密钥和
              Cookie。
            </small>
            <label>
              OpenAI 协议 · 并行工具请求
              <select
                value={String(d().parallel_tools)}
                onChange={(e) =>
                  setDraft({
                    ...d(),
                    parallel_tools:
                      e.currentTarget.value === "null"
                        ? null
                        : e.currentTarget.value === "true",
                  })
                }
              >
                <option value="null">跟随供应商</option>
                <option value="true">开启</option>
                <option value="false">{tr("关闭")}</option>
              </select>
            </label>
            <Show when={error()}>
              <small class="danger" role="alert">
                {error()}
              </small>
            </Show>
            <div class="row">
              <span class="spacer" />
              <button
                type="button"
                class="pill"
                disabled={busy()}
                onClick={() => setDraft(undefined)}
              >
                {tr("取消")}
              </button>
              <button class="pill primary" disabled={busy()}>
                保存新模板
              </button>
            </div>
          </form>
        )}
      </Show>
      <h3 class="pref-heading">{tr("模板库")}</h3>
      <p class="muted">
        复制模板可自定义 User-Agent 和请求头。模板不会更改 API
        地址、协议或账号权限。
      </p>
      <For each={all()}>
        {(t) => (
          <div class="row template-line">
            <div class="spacer">
              <strong>{t.name}</strong>
              <Show when={presets().includes(t) && t.id !== "dh"}>
                <small>{t.ua.split("/").at(-1)}</small>
              </Show>
              {current() === t.id && <small>全局默认</small>}
              <code>{t.ua}</code>
              <Show when={Object.keys(t.headers).length}>
                <code>{headerText(t)}</code>
              </Show>
              <Show when={t.parallel_tools != null}>
                <small>
                  并行工具请求 · {t.parallel_tools ? "开启" : "关闭"}
                </small>
              </Show>
            </div>
            <button
              disabled={busy() || !!draft()}
              title="复制并修改"
              aria-label={`复制 ${t.name} 模板`}
              onClick={() => copy(t)}
            >
              <Copy />
            </button>
            <Show when={!names[t.id]}>
              <button
                aria-label={`删除 ${t.name} 模板`}
                disabled={used(t.id) || busy()}
                title={used(t.id) ? "请先解除绑定" : "删除模板"}
                onClick={() => attempt(remove(t))}
              >
                <Trash2 />
              </button>
            </Show>
          </div>
        )}
      </For>
    </>
  );
}
