import { tr } from "./locale";
import { Portal } from "solid-js/web";
import catalog from "./catalog.json";
import {
  createMemo,
  createEffect,
  createSignal,
  For,
  Show,
  onMount,
  onCleanup,
} from "solid-js";
import {
  Box,
  Check,
  CircleAlert,
  LoaderCircle,
  SlidersHorizontal,
  Route,
  Star,
  Plug,
  Pencil,
  Eye,
  EyeOff,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-solid";
import {
  api,
  attempt,
  cfg,
  enabled,
  leaveFile,
  setProviderEdit,
  mobile,
  native,
  notify,
  save,
  uuid,
  type Model,
} from "./state";
import { efforts, groups, protocols, providerId } from "./models";
import { EffortControl } from "./EffortControl";
import { RequestSettings, TemplateSelect } from "./RequestSettings";
import { ask } from "./Confirm";
import { protocolNeedsKey } from "./upstream/dsh/protocol-rules";

const defaultLimits: Limits = {
  model_template: "",
  effort: "medium",
  limit: 65536,
  output: 16384,
  tools: true,
  stream: true,
  legacy: false,
};
function blank(): Model {
  const id = uuid();
  return {
    id,
    provider: id,
    name: "",
    url: "",
    protocol: "responses",
    model: "",
    ...defaultLimits,
    parallel: 3,
    has_key: false,
    exact_url: false,
  };
}
async function replaceGroup(
  group: string,
  items: Model[],
  key = "",
  preferred = "",
) {
  const providers = groups(cfg.models);
  const pos = providers.findIndex((rows) => providerId(rows[0]) === group);
  if (pos < 0) providers.push(items);
  else providers[pos] = items;
  const models = providers.flat();
  const kept = new Set(models.filter(enabled).map((m) => m.id));
  const removedRoutes = Object.entries(cfg.routes).filter(
    ([, id]) => id && !kept.has(id),
  );
  if (
    removedRoutes.length &&
    !(await ask(
      "更改子任务模型？",
      "移除或停用的模型已用于子任务，相关角色将改为跟随主模型。",
      "确认保存",
    ))
  )
    return false;
  await save(
    {
      models,
      default: kept.has(preferred)
        ? preferred
        : kept.has(cfg.default)
          ? cfg.default
          : items.find(enabled)?.id || models.find(enabled)?.id || "",
      routes: Object.fromEntries(
        Object.entries(cfg.routes).filter(([, id]) => !id || kept.has(id)),
      ),
    },
    { [group]: key },
  );
  return true;
}

type Limits = Pick<
  Model,
  | "limit"
  | "output"
  | "effort"
  | "stream"
  | "tools"
  | "legacy"
  | "model_template"
>;
function limits(m: Model): Limits {
  const { limit, output, effort, stream, tools, legacy } = m;
  return {
    limit,
    output,
    effort,
    stream,
    tools,
    legacy,
    model_template: m.model_template || "",
  };
}
type Meta = {
  limit?: number;
  output?: number;
  date?: string;
  created?: number;
};
type Catalog = { models: string[]; metadata?: Record<string, Meta> };
type MagpieDetection = {
  url: string;
  requires_key: boolean;
} & Partial<Catalog>;
type ProbeKind = "probe" | "probe_tools";
type ProbeState = { state: "pending" | "ok" | "error"; message: string };
const probeKinds: ProbeKind[] = ["probe", "probe_tools"];

// One short-lived registry per provider, retained while switching providers.
// A pending record is also its request identity: a discarded call can never
// overwrite a newer test, even if the model was removed and re-added.
function createProbes() {
  const [results, setResults] = createSignal(new Map<string, ProbeState>());
  const key = (id: string, kind: ProbeKind) => JSON.stringify([id, kind]);
  const read = (id: string, kind: ProbeKind = "probe") =>
    results().get(key(id, kind));
  function reset(id?: string, pendingOnly = false) {
    if (!results().size) return;
    if (!id) return setResults(new Map());
    const affected = probeKinds.filter((kind) => {
      const entry = read(id, kind);
      return entry && (!pendingOnly || entry.state === "pending");
    });
    if (!affected.length) return;
    const next = new Map(results());
    for (const kind of affected) next.delete(key(id, kind));
    setResults(next);
  }
  async function run(
    id: string,
    kind: ProbeKind,
    request: () => Promise<string>,
  ) {
    if (read(id, kind)?.state === "pending") return;
    const k = key(id, kind);
    const pending: ProbeState = {
      state: "pending",
      message: kind === "probe" ? "正在测试连接" : "正在测试工具",
    };
    setResults(new Map(results()).set(k, pending));
    let result: ProbeState;
    try {
      result = { state: "ok", message: await request() };
    } catch (error) {
      result = { state: "error", message: String(error) };
    }
    if (results().get(k) === pending)
      setResults(new Map(results()).set(k, result));
  }
  return { read, reset, run };
}

function ProviderForm(p: {
  probes: (group: string) => ReturnType<typeof createProbes>;
  rows: Model[];
  templateRoot?: HTMLDivElement;
  plugin: boolean;
  close: (id?: string) => void;
  detected?: MagpieDetection;
}) {
  const existing = p.rows;
  const magpie = existing.length
    ? existing[0].connector === "magpie"
    : p.plugin;
  const first = existing[0] || {
    ...blank(),
    ...(magpie
      ? {
          connector: "magpie",
          name: "DH 路由",
          url: p.detected?.url || "http://127.0.0.1:3425/v1",
          protocol: "chat",
          template: "dh",
        }
      : {}),
  };
  const group = providerId(first);
  const probes = p.probes(group);
  const probing = (kind: ProbeKind) =>
    probes.read(testId(), kind)?.state === "pending";
  const initial = existing.map((m) => m.model);
  const [dirty, setDirty] = createSignal(false),
    [hidden, setHidden] = createSignal(
      new Set(existing.filter((m) => m.disabled).map((m) => m.model)),
    ),
    [preferred, setPreferred] = createSignal(
      existing.find((m) => m.id === cfg.default)?.model || "",
    );
  const [item, setItem] = createSignal({ ...first, provider: group }),
    [key, setKey] = createSignal(""),
    [visible, setVisible] = createSignal(false),
    [busy, setBusy] = createSignal(""),
    [message, setMessage] = createSignal(""),
    [inline, setInline] = createSignal(false),
    [failed, setFailed] = createSignal(false),
    [choices, setChoices] = createSignal(initial),
    [fetched, setFetched] = createSignal(false),
    [options, setOptions] = createSignal(
      new Map(existing.map((m) => [m.model, limits(m)])),
    ),
    [editing, setEditing] = createSignal(""),
    [profileTarget, setProfileTarget] = createSignal(""),
    [checked, setChecked] = createSignal(new Set(initial)),
    [query, setQuery] = createSignal(""),
    [testId, setTestId] = createSignal(initial[0] || ""),
    [count, setCount] = createSignal(80);
  const [metadata, setMetadata] = createSignal<Record<string, Meta>>({}),
    [recent, setRecent] = createSignal(!magpie),
    [catalogView, setCatalogView] = createSignal<"all" | "model" | "group">(
      "all",
    );
  const isGroup = (id: string) =>
    id.startsWith("group/") || id.startsWith("auto/");
  function info(id: string) {
    const key = id.toLowerCase().split("/").at(-1)!;
    const known = Object.hasOwn(catalog.models, key)
      ? catalog.models[key as keyof typeof catalog.models]
      : undefined;
    const remote = Object.hasOwn(metadata(), id) ? metadata()[id] : undefined;
    const date =
      remote?.date ||
      known?.date ||
      (remote?.created
        ? new Date(remote.created * 1000).toISOString().slice(0, 10)
        : undefined);
    return {
      limit: remote?.limit ?? known?.limit,
      output: remote?.output,
      date,
    };
  }
  const matches = createMemo(() =>
    choices().filter(
      (m) =>
        m.toLowerCase().includes(query().trim().toLowerCase()) &&
        (catalogView() === "all" ||
          isGroup(m) === (catalogView() === "group")) &&
        (!recent() ||
          query().trim() ||
          checked().has(m) ||
          (info(m).date ?? catalog.since) >= catalog.since),
    ),
  );
  const selected = createMemo(() => [...checked()]);
  const [visibleCount, setVisibleCount] = createSignal(60);
  const managed = createMemo(() =>
    selected().filter((id) =>
      id.toLowerCase().includes(query().toLowerCase().trim()),
    ),
  );
  function settingsFor(id: string) {
    const limit = info(id).limit ?? defaultLimits.limit;
    const values = options().get(id) ?? {
      ...defaultLimits,
      limit,
      output: Math.min(
        defaultLimits.output,
        info(id).output ?? Infinity,
        Math.floor(limit / 2),
      ),
    };
    return efforts(item().protocol).includes(values.effort)
      ? values
      : { ...values, effort: values.effort === "minimal" ? "low" : "medium" };
  }
  const profileModel = () =>
    checked().has(profileTarget()) ? profileTarget() : selected()[0] || "";
  function updateOptions(patch: Partial<Limits>, id = editing()) {
    probes.reset(id);
    setOptions(new Map(options()).set(id, { ...settingsFor(id), ...patch }));
    setDirty(true);
    setMessage("");
  }
  let editor: HTMLDivElement | undefined;
  function editModel(id: string) {
    setEditing(editing() === id ? "" : id);
    if (editing()) {
      setProfileTarget(id);
      setTestId(id);
      editor?.scrollIntoView({ block: "nearest" });
    }
  }
  function enable(id: string, on: boolean) {
    const ids = new Set(hidden());
    if (on) ids.delete(id);
    else ids.add(id);
    if (!on && preferred() === id) setPreferred("");
    setHidden(ids);
    setDirty(true);
  }
  async function remove() {
    if (
      !(await ask(
        "删除供应商？",
        `将移除「${first.name}」下的全部模型和关联凭据，保留历史聊天。`,
        "删除供应商",
        true,
      ))
    )
      return;
    setBusy("delete");
    try {
      if (await replaceGroup(group, [])) p.close();
    } finally {
      setBusy("");
    }
  }
  // Only writes have to finish before leaving. The bridge cannot abort an
  // in-flight read, so detaching or replacing it invalidates its result.
  createEffect(() =>
    setProviderEdit(busy() === "save" ? "saving" : dirty() ? "dirty" : ""),
  );
  let operation = 0;
  function stopWaiting() {
    if (busy() !== "models") return;
    operation++;
    setBusy("");
  }
  let alive = true;
  const hide = () => setVisible(false);
  onMount(() => {
    window.addEventListener("blur", hide);
    if (magpie && p.detected?.models) {
      setInline(true);
      showCatalog({ models: p.detected.models, metadata: p.detected.metadata });
    } else if (magpie && p.detected?.requires_key)
      setMessage("已检测到本机 Magpie，请填写网关密钥后获取模型列表");
  });
  onCleanup(() => {
    alive = false;
    if (dirty() || !existing.length) probes.reset();
    setProviderEdit("");
    window.removeEventListener("blur", hide);
  });
  function set<K extends keyof Model>(k: K, v: Model[K]) {
    probes.reset();
    setDirty(true);
    setItem({
      ...item(),
      [k]: v,
      ...(k === "url" ? { exact_url: false } : {}),
    });
    setMessage("");
    if (["url", "protocol", "exact_url"].includes(k)) {
      setMetadata({});
      setFetched(false);
      setCatalogView("all");
      setChoices(selected());
      search("");
    }
  }
  function search(text: string) {
    setQuery(text);
    setCount(80);
    setVisibleCount(60);
  }
  function toggle(ids: string[], on: boolean) {
    setDirty(true);
    const next = new Set(checked());
    for (const id of ids)
      if (on) next.add(id);
      else {
        next.delete(id);
        probes.reset(id);
      }
    setChecked(next);
    if (!next.has(editing())) setEditing("");
    if (!next.has(preferred())) setPreferred("");
    if (!next.has(testId())) setTestId([...next][0] || "");
  }
  function add() {
    const id = query().trim();
    if (!id) return;
    if (!choices().includes(id)) setChoices([id, ...choices()]);
    toggle([id], true);
    setTestId(id);
    search("");
  }
  function showCatalog(result: Catalog) {
    for (const id of selected()) if (!options().has(id)) probes.reset(id);
    setMetadata(result.metadata ?? {});
    setChoices([...new Set([...selected(), ...result.models])]);
    setFetched(true);
    search("");
    setCatalogView("all");
    const n = result.models.filter(isGroup).length;
    setMessage(
      magpie
        ? `Magpie · ${result.models.length - n} 个模型，${n} 个路由组`
        : `发现 ${result.models.length} 个模型`,
    );
  }
  function requestModel(model: string) {
    const m = {
      ...item(),
      ...settingsFor(model),
      id: existing.find((m) => m.model === model)?.id ?? first.id,
      url: item().url.trim(),
      name: item().name.trim(),
      model,
    };
    if (!m.url) throw Error("请填写 API 根地址");
    if (!m.name) m.name = new URL(m.url).hostname;
    if (
      protocolNeedsKey(
        m.protocol === "gemini" ? "google-generative-ai" : m.protocol,
      ) &&
      !key().trim() &&
      !m.has_key
    )
      throw Error("请填写 Gemini API Key");
    return m;
  }
  function probe(kind: ProbeKind, model = testId()) {
    if (busy() || !model) return;
    setTestId(model);
    setMessage("");
    hide();
    void probes.run(model, kind, () =>
      api<string>(kind, { model: requestModel(model), key: key() }),
    );
  }
  async function action(cmd: "models" | "save") {
    if (busy()) return;
    const id = ++operation;
    const current = () => alive && operation === id;
    setBusy(cmd);
    setInline(cmd === "models");
    setMessage("");
    setFailed(false);
    hide();
    try {
      const m = requestModel(testId());
      if (cmd === "models") {
        const result = await api<Catalog>(cmd, { model: m, key: key() });
        if (current()) showCatalog(result);
        return;
      }
      if (!m.model) throw Error("请先勾选模型，或输入模型 ID 后点击添加");
      const old = new Map(existing.map((x) => [x.model, x.id]));
      const items = selected().map((model, i) => ({
        ...m,
        ...settingsFor(model),
        model,
        disabled: hidden().has(model),
        id: old.get(model) || (!existing.length && !i ? first.id : uuid()),
      }));
      if (
        await replaceGroup(
          group,
          items,
          key(),
          items.find((x) => x.model === preferred())?.id,
        )
      ) {
        if (alive) {
          setDirty(false);
          p.close(items[0].id);
        }
        notify(`已保存 ${m.name} · ${items.length} 个模型`);
      }
    } catch (e) {
      if (current()) {
        setFailed(true);
        setMessage(String(e));
      }
    } finally {
      if (current()) setBusy("");
    }
  }
  return (
    <div class="form provider-form">
      <fieldset disabled={!!busy()}>
        <div class="row provider-title">
          {magpie ? <Route /> : <Box />}
          <strong class="spacer ellipsis">{item().name || "新供应商"}</strong>
          <input
            type="checkbox"
            role="switch"
            aria-label="启用供应商"
            checked={!item().provider_disabled}
            onChange={(e) => set("provider_disabled", !e.currentTarget.checked)}
          />
          <Show when={existing.length}>
            <button
              aria-label="删除供应商"
              title="删除供应商"
              onClick={() => attempt(remove())}
            >
              <Trash2 />
            </button>
          </Show>
        </div>
        <Show when={magpie}>
          <p class="gateway-tip">
            选择具体模型或一个路由组。网关连不上时由 DH 重连，路由切换由 Magpie 管理。
          </p>
        </Show>
        <div class="pair">
          <label>
            {tr("供应商名称")}
            <input
              placeholder="默认使用域名"
              value={item().name}
              onInput={(e) => set("name", e.currentTarget.value)}
            />
          </label>
          <label>
            API 格式
            <select
              value={item().protocol}
              onChange={(e) => {
                set("protocol", e.currentTarget.value);
              }}
            >
              <For
                each={magpie ? ["chat", "responses"] : Object.keys(protocols)}
              >
                {(id) => (
                  <option value={id} selected={item().protocol === id}>
                    {protocols[id]}
                  </option>
                )}
              </For>
            </select>
          </label>
        </div>
        <label>
          {magpie ? "Magpie 网关地址" : "Base URL · API 根地址"}
          <input
            aria-label={magpie ? "Magpie 网关地址" : undefined}
            spellcheck={false}
            autocomplete="off"
            placeholder="https://example.com/v1"
            value={item().url}
            onInput={(e) => set("url", e.currentTarget.value)}
          />
        </label>
        <div class="key-control">
          <span>{magpie ? "网关密钥" : "API Key"}</span>
          <div class="row">
            <input
              aria-label={magpie ? "网关密钥" : "API Key"}
              type={visible() ? "text" : "password"}
              spellcheck={false}
              autocomplete="new-password"
              placeholder={
                first.has_key
                  ? "已保存在系统凭据中，留空沿用，输入新值可替换"
                  : magpie
                    ? "本机按需填写；远程请使用网关密钥，不是上游 API Key"
                    : "仅保存在本机系统凭据中"
              }
              value={key()}
              onInput={(e) => {
                setDirty(true);
                probes.reset();
                setKey(e.currentTarget.value);
                setMessage("");
                hide();
              }}
            />
            <Show
              when={key()}
              fallback={
                <Show when={first.has_key && !mobile}>
                  <button
                    type="button"
                    aria-label="查看已保存的 API Key"
                    title="在系统窗口中查看已保存的密钥"
                    onClick={() => attempt(api("view_key", { id: first.id }))}
                  >
                    <Eye />
                  </button>
                </Show>
              }
            >
              <button
                type="button"
                aria-label={visible() ? "隐藏输入的密钥" : "查看输入的密钥"}
                onClick={() => setVisible(!visible())}
              >
                {visible() ? <EyeOff /> : <Eye />}
              </button>
            </Show>
          </div>
        </div>
        <div class="section-head">
          <strong>模型列表 · 已选 {checked().size}</strong>
          <Show when={fetched() && !magpie}>
            <button
              type="button"
              aria-pressed={recent()}
              title="保留已选、未注明日期及搜索到的模型"
              onClick={() => setRecent(!recent())}
            >
              {recent() ? "今年 4 月起" : "全部日期"}
            </button>
          </Show>
          <button class="pill" onClick={() => action("models")}>
            <RefreshCw size={15} />
            {busy() === "models" ? "获取中…" : "获取模型列表"}
          </button>
        </div>
        <Show when={inline() && message()}>
          <div role="status" class="notice" classList={{ danger: failed() }}>
            {message()}
          </div>
        </Show>
        <Show when={magpie && fetched()}>
          <div
            class="gateway-filters row"
            role="group"
            aria-label="Magpie 模型类型"
          >
            <For each={["all", "model", "group"] as const}>
              {(kind) => (
                <button
                  aria-pressed={catalogView() === kind}
                  onClick={() => {
                    setCatalogView(kind);
                    search("");
                  }}
                >
                  {{ all: "全部", model: "供应商模型", group: "路由组" }[kind]}
                </button>
              )}
            </For>
          </div>
        </Show>
        <div class="model-filter row">
          <Search size={16} />
          <input
            aria-label="搜索或添加模型"
            placeholder="搜索模型或输入完整 ID"
            spellcheck={false}
            value={query()}
            onInput={(e) => search(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (!e.isComposing && e.key === "Enter" && !matches().length)
                add();
            }}
          />
          <Show when={query()}>
            <button aria-label="清空搜索" onClick={() => search("")}>
              <X />
            </button>
          </Show>
          <button disabled={!query().trim()} onClick={add}>
            <Plus />
            {tr("手动添加")}
          </button>
        </div>
        <Show
          when={choices().length && (fetched() || query())}
          fallback={
            <Show when={!selected().length}>
              <p class="empty-note">获取模型列表或手动添加模型。</p>
            </Show>
          }
        >
          <div class="row bulk">
            <button
              disabled={!matches().length}
              onClick={() => toggle(matches(), true)}
            >
              全选{query() ? "匹配项" : ""}
            </button>
            <button onClick={() => toggle(matches(), false)}>取消选择</button>
            <span class="spacer" />
            <small>{matches().length} 个结果</small>
            <button
              aria-label="收起模型列表"
              onClick={() => {
                search("");
                setFetched(false);
                setCatalogView("all");
              }}
            >
              <X />
            </button>
          </div>
          <div class="model-checklist">
            <For
              each={matches().slice(0, count())}
              fallback={<p>没有匹配项，可手动添加。</p>}
            >
              {(id) => (
                <label class="check">
                  <input
                    type="checkbox"
                    checked={checked().has(id)}
                    onChange={(e) => toggle([id], e.currentTarget.checked)}
                  />
                  <span>{id}</span>
                </label>
              )}
            </For>
            <Show when={matches().length > count()}>
              <button onClick={() => setCount(count() + 80)}>显示更多</button>
            </Show>
          </div>
        </Show>
        <div class="managed-models">
          <For each={managed().slice(0, visibleCount())}>
            {(id) => (
              <div class="row managed-model">
                <span class="spacer ellipsis" title={id}>
                  {id}
                </span>
                <small title="上下文窗口">
                  {settingsFor(id).limit >= 1024
                    ? `${Math.round(settingsFor(id).limit / 1024)}K`
                    : settingsFor(id).limit}
                </small>
                <button
                  class="model-probe"
                  data-state={probes.read(id)?.state}
                  title={probes.read(id)?.message ?? tr("测试连接")}
                  aria-label={"测试 " + id}
                  disabled={probes.read(id)?.state === "pending"}
                  onClick={() => probe("probe", id)}
                >
                  {probes.read(id)?.state === "pending" ? (
                    <LoaderCircle />
                  ) : probes.read(id)?.state === "ok" ? (
                    <Check />
                  ) : probes.read(id)?.state === "error" ? (
                    <CircleAlert />
                  ) : (
                    <Plug />
                  )}
                </button>
                <button
                  title="编辑模型"
                  aria-label={`编辑 ${id}`}
                  aria-expanded={editing() === id}
                  onClick={() => editModel(id)}
                >
                  <Pencil />
                </button>
                <button
                  title="设为默认"
                  disabled={hidden().has(id) || item().provider_disabled}
                  aria-pressed={preferred() === id}
                  aria-label={`默认模型 ${id}`}
                  onClick={() => {
                    setPreferred(id);
                    setDirty(true);
                  }}
                >
                  <Star />
                </button>
                <button
                  title="移除模型"
                  aria-label={`移除 ${id}`}
                  onClick={() => toggle([id], false)}
                >
                  <Trash2 />
                </button>
                <input
                  aria-label={`启用 ${id}`}
                  type="checkbox"
                  role="switch"
                  checked={!hidden().has(id)}
                  onChange={(e) => enable(id, e.currentTarget.checked)}
                />
              </div>
            )}
          </For>
          <Show when={managed().length > visibleCount()}>
            <button onClick={() => setVisibleCount(visibleCount() + 60)}>
              显示更多已选模型
            </button>
          </Show>
        </div>
        <Show when={editing()}>
          <div class="model-options" ref={editor}>
            <Show when={info(editing()).limit}>
              {(limit) => (
                <button
                  type="button"
                  class="sync-window"
                  onClick={() =>
                    updateOptions({
                      limit: limit(),
                      output: Math.min(
                        settingsFor(editing()).output,
                        Math.floor(limit() / 2),
                      ),
                    })
                  }
                >
                  同步上下文 · {limit().toLocaleString()}
                </button>
              )}
            </Show>
            <div class="row">
              <strong class="spacer ellipsis">{editing()} · 模型参数</strong>
              <button aria-label="收起模型参数" onClick={() => setEditing("")}>
                <X />
              </button>
            </div>
            <div class="pair">
              <For each={["limit", "output"] as const}>
                {(k) => (
                  <label>
                    {
                      {
                        limit: "上下文窗口",
                        output: "最大输出 Token",
                      }[k]
                    }
                    <input
                      type="number"
                      min={k === "limit" ? 4096 : 1}
                      max={
                        k === "limit"
                          ? 4000000
                          : settingsFor(editing()).limit - 1
                      }
                      value={settingsFor(editing())[k]}
                      onInput={(e) =>
                        updateOptions({ [k]: +e.currentTarget.value })
                      }
                    />
                  </label>
                )}
              </For>
            </div>
            <EffortControl
              model={editing()}
              protocol={item().protocol}
              value={settingsFor(editing()).effort}
              change={(value) =>
                updateOptions({ effort: value ?? defaultLimits.effort })
              }
            />
            <For each={["tools", "stream", "legacy"] as const}>
              {(k) => (
                <Show when={k !== "legacy" || item().protocol === "chat"}>
                  <label class="check">
                    <input
                      type="checkbox"
                      checked={settingsFor(editing())[k]}
                      onChange={(e) =>
                        updateOptions({ [k]: e.currentTarget.checked })
                      }
                    />
                    {
                      {
                        tools: "使用工具调用",
                        stream: "流式响应",
                        legacy: "兼容旧网关 · 使用 max_tokens",
                      }[k]
                    }
                  </label>
                </Show>
              )}
            </For>
          </div>
        </Show>
        <Show when={selected().length}>
          <div class="row test-model">
            <select
              aria-label="测试模型"
              onChange={(e) => {
                setTestId(e.currentTarget.value);
                setMessage("");
              }}
            >
              <For each={selected()}>
                {(id) => (
                  <option value={id} selected={testId() === id}>
                    {id}
                  </option>
                )}
              </For>
            </select>
            <button
              class="pill"
              disabled={probing("probe")}
              onClick={() => probe("probe")}
            >
              {probing("probe") ? "连接测试中…" : "测试连接"}
            </button>
            <Show when={settingsFor(testId()).tools}>
              <button
                class="pill"
                disabled={probing("probe_tools")}
                onClick={() => probe("probe_tools")}
              >
                {probing("probe_tools") ? "工具测试中…" : "测试工具"}
              </button>
            </Show>
          </div>
          <For each={probeKinds}>
            {(kind) => (
              <Show when={probes.read(testId(), kind)}>
                {(result) => (
                  <div
                    role="status"
                    class="notice"
                    classList={{ danger: result().state === "error" }}
                  >
                    {result().message}
                  </div>
                )}
              </Show>
            )}
          </For>
          <small>
            按模型的流式设置发送短消息。工具测试单独验证调用和回传，可能产生费用。
          </small>
        </Show>
        <Show when={!inline() && message()}>
          <div role="status" class="notice" classList={{ danger: failed() }}>
            {message()}
          </div>
        </Show>
      </fieldset>
      <div class="row save-provider">
        <Show
          when={busy() === "models" || (!busy() && probeKinds.some(probing))}
        >
          <button
            class="pill"
            onClick={() =>
              busy() === "models" ? stopWaiting() : probes.reset(testId(), true)
            }
          >
            停止等待
          </button>
        </Show>
        <span class="spacer" />
        <Show when={dirty()}>
          <small>有未保存的修改</small>
        </Show>
        <button
          class="pill"
          disabled={busy() === "save"}
          onClick={async () => {
            if ((await leaveFile()) && alive) p.close(first.id);
          }}
        >
          {tr("取消")}
        </button>
        <button
          class="pill primary"
          disabled={!!busy() || !checked().size}
          onClick={() => action("save")}
        >
          {busy() === "save" ? "保存中…" : "保存供应商"}
        </button>
      </div>
      {/* Keep overrides in the same unsaved provider draft as the connection. */}
      <Show when={!magpie && p.templateRoot}>
        {(root) => (
          <Portal mount={root()}>
            <fieldset class="request-overrides" disabled={!!busy()}>
              <div class="row">
                <strong class="spacer ellipsis">
                  {item().name || "新供应商"}
                </strong>
                <span class="muted">随供应商保存</span>
              </div>
              <div class="template-fields">
                <label>
                  {tr("供应商请求模板")}
                  <TemplateSelect
                    label={tr("供应商请求模板")}
                    inherit={tr("跟随全局")}
                    value={item().template || ""}
                    change={(v) => set("template", v)}
                  />
                </label>
                <Show when={profileModel()}>
                  <label>
                    {tr("指定模型")}
                    <select
                      aria-label={tr("指定模型")}
                      value={profileModel()}
                      onChange={(e) => setProfileTarget(e.currentTarget.value)}
                    >
                      <For each={selected()}>
                        {(id) => (
                          <option value={id} selected={profileModel() === id}>
                            {id}
                          </option>
                        )}
                      </For>
                    </select>
                  </label>
                  <label>
                    {tr("模型请求模板")}
                    <TemplateSelect
                      label={tr("模型请求模板")}
                      inherit={tr("跟随供应商")}
                      value={settingsFor(profileModel()).model_template || ""}
                      change={(v) =>
                        updateOptions({ model_template: v }, profileModel())
                      }
                    />
                  </label>
                </Show>
              </div>
              <Show when={dirty()}>
                <div class="row">
                  <small class="spacer muted">
                    {failed() ? message() : "有未保存的修改"}
                  </small>
                  <button
                    class="pill"
                    disabled={!checked().size}
                    onClick={() => action("save")}
                  >
                    保存供应商更改
                  </button>
                </div>
              </Show>
            </fieldset>
          </Portal>
        )}
      </Show>
    </div>
  );
}

export function Models() {
  const probes = new Map<string, ReturnType<typeof createProbes>>();
  function providerProbes(group: string) {
    let registry = probes.get(group);
    if (!registry) {
      registry = createProbes();
      probes.set(group, registry);
    }
    return registry;
  }
  onCleanup(() => {
    for (const registry of probes.values()) registry.reset();
    probes.clear();
  });
  const providers = createMemo(() => groups(cfg.models));
  let dialog!: HTMLDialogElement;
  let active = true;
  const [loaded, setLoaded] = createSignal(false);
  function openProfiles() {
    setLoaded(true);
    if (!dialog.open) dialog.showModal();
  }
  onCleanup(() => {
    active = false;
    if (dialog.open) dialog.close();
  });
  const [templateRoot, setTemplateRoot] = createSignal<HTMLDivElement>();
  const [plugin, setPlugin] = createSignal(false),
    [detected, setDetected] = createSignal<MagpieDetection>(),
    [detecting, setDetecting] = createSignal(false),
    [detectNotice, setDetectNotice] = createSignal("");
  const [editing, setEditing] = createSignal<Model[] | null>(
    providers()[0] || null,
  );
  function focus(rows: Model[] | null) {
    setEditing(rows ? [...rows] : null);
    document.querySelector(".settings-panel")?.scrollTo(0, 0);
  }
  function close(id?: string) {
    setDetected(undefined);
    setDetectNotice("");
    const rows = providers().find((g) => g.some((m) => m.id === id));
    focus(rows || providers()[0] || null);
  }
  async function select(rows: Model[], magpie = false) {
    if (rows[0] && editing()?.[0]?.id === rows[0].id) return;
    if (await leaveFile()) {
      setDetected(undefined);
      setDetectNotice("");
      setPlugin(magpie);
      focus(rows);
    }
  }
  async function detectMagpie() {
    if (detecting()) return;
    const source = editing();
    setDetecting(true);
    setDetectNotice("");
    try {
      const result = await api<MagpieDetection & { found: boolean }>(
        "magpie_detect",
      );
      if (!active || source !== editing()) return;
      if (!result.found) {
        setDetectNotice(
          "未发现正在运行的 Magpie。请启动网关后重试，或手动接入。",
        );
        return;
      }
      const existing = providers().find(
        ([m]) =>
          m.connector === "magpie" && m.url.replace(/\/+$/, "") === result.url,
      );
      if (!(await leaveFile()) || !active || source !== editing()) return;
      setDetected(result);
      setPlugin(true);
      focus(existing || []);
      setDetectNotice(
        result.requires_key
          ? "已确认本机 Magpie，需要网关密钥"
          : !result.models?.length
            ? "已确认本机 Magpie，暂未读到模型，请手动获取列表或添加模型"
            : existing
              ? "已定位已有的本机 Magpie 连接"
              : "已发现本机 Magpie，选择模型或路由组后保存",
      );
    } catch (e) {
      if (active && source === editing()) setDetectNotice(String(e));
    } finally {
      if (active) setDetecting(false);
    }
  }
  return (
    <>
      <div class="provider-bar row wrap">
        <button
          class="pill model-advanced"
          aria-haspopup="dialog"
          onClick={openProfiles}
        >
          <SlidersHorizontal />
          {tr("高级")}
        </button>
        <Show when={native}>
          <button
            class="pill"
            disabled={detecting()}
            onClick={() => attempt(detectMagpie())}
          >
            <Route />
            {detecting() ? "检测本机…" : "检测本机 Magpie"}
          </button>
        </Show>
        <button class="pill" onClick={() => attempt(select([], true))}>
          <Route />
          接入 Magpie
        </button>
        <button class="pill primary" onClick={() => attempt(select([]))}>
          <Plus />
          {tr("添加供应商")}
        </button>
      </div>
      <Show when={detectNotice()}>
        <div class="notice gateway-detect" role="status">
          {detectNotice()}
        </div>
      </Show>
      <div class="provider-grid">
        <nav aria-label={tr("自定义供应商")} class="provider-list">
          <strong>{tr("自定义供应商")}</strong>
          <For each={providers()}>
            {(rows) => (
              <button
                title={rows[0].name}
                aria-current={
                  editing()?.[0]?.id === rows[0].id ? "page" : undefined
                }
                onClick={() => attempt(select(rows))}
              >
                {rows[0].connector === "magpie" ? <Route /> : <Box />}
                <span class="spacer ellipsis">{rows[0].name}</span>
                <span
                  class="provider-status"
                  classList={{ connected: rows.some(enabled) }}
                  title={rows.some(enabled) ? "已启用" : "已停用"}
                />
              </button>
            )}
          </For>
          <Show when={editing()?.length === 0}>
            <button aria-current="page" disabled>
              {plugin() ? (
                <>
                  <Route />
                  DH 路由
                </>
              ) : (
                <>
                  <Box />
                  新供应商
                </>
              )}
            </button>
          </Show>
          <Show when={!providers().length && !editing()}>
            <small>暂无供应商</small>
          </Show>
        </nav>
        <Show
          keyed
          when={editing()}
          fallback={
            <div class="provider-placeholder">
              <Box />
              <h2>添加第一个供应商</h2>
              <p>连接你的 API，再获取或手动添加模型。</p>
              <button class="pill" onClick={() => attempt(select([]))}>
                <Plus />
                配置连接
              </button>
            </div>
          }
        >
          {(rows) => (
            <ProviderForm
              probes={providerProbes}
              templateRoot={templateRoot()}
              rows={rows}
              plugin={plugin()}
              detected={detected()}
              close={close}
            />
          )}
        </Show>
      </div>
      <dialog
        ref={dialog}
        class="profile-dialog"
        aria-labelledby="profile-dialog-heading"
        on:keydown={(event) => event.stopPropagation()}
        onClick={(event) => {
          if (event.target === dialog) dialog.close();
        }}
      >
        <div>
          <header class="row">
            <h2 class="spacer" id="profile-dialog-heading">
              {tr("请求模板")}
            </h2>
            <button
              aria-label="关闭高级设置"
              autofocus
              onClick={() => dialog.close()}
            >
              <X />
            </button>
          </header>
          <Show when={loaded()}>
            <section class="profile-settings">
              <RequestSettings>
                <div ref={setTemplateRoot} />
              </RequestSettings>
            </section>
          </Show>
        </div>
      </dialog>
    </>
  );
}
