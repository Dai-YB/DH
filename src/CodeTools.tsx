import { createSignal, For, onCleanup, Show } from "solid-js";
import { Regex, Search, X } from "lucide-solid";
import { ask } from "./Confirm";
import { api, attempt, pid } from "./state";

export interface Hit {
  path?: string;
  line?: number;
  column?: number;
  severity?: number;
  text: string;
}
interface Results {
  hits: Hit[];
  truncated: boolean;
  files?: number;
  server?: string;
}
const actions = {
  symbols: "文档符号",
  diagnostics: "文件诊断",
  definition: "转到定义",
  references: "查找引用",
  hover: "类型信息",
};

export function CodeTools(p: {
  path: string;
  editor?: () => HTMLTextAreaElement;
  open: (path: string, hit: Hit) => Promise<void>;
}) {
  const project = pid();
  const [query, setQuery] = createSignal(""),
    [regex, setRegex] = createSignal(false),
    [action, setAction] = createSignal("symbols"),
    [busy, setBusy] = createSignal(false),
    [results, setResults] = createSignal<Results>();
  let alive = true;
  onCleanup(() => (alive = false));
  async function run() {
    if (busy() || (!p.editor && !query().trim())) return;
    const path = p.path;
    const editor = p.editor?.();
    const prefix = editor?.value.slice(0, editor.selectionStart) || "";
    // Textarea offsets and language server positions both count UTF-16 units.
    const line = 1 + (prefix.match(/\n/g)?.length || 0);
    const column = prefix.length - prefix.lastIndexOf("\n");
    if (
      editor &&
      !(await ask(
        "启动本地语言服务？",
        `${path} · 第 ${line} 行，第 ${column} 列\n语言服务器将在此项目中运行，可能加载项目配置和依赖。请只分析信任的项目。`,
        "开始分析",
      ))
    )
      return;
    if (!alive || p.path !== path) return;
    setBusy(true);
    setResults(undefined);
    try {
      const result = editor
        ? await api<Results>("code_intel", {
            project,
            path,
            action: action(),
            line,
            column,
          })
        : await api<Results>("code_search", {
            project,
            path,
            query: query(),
            regex: regex(),
          });
      if (alive && path === p.path) setResults(result);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <form
        class="row code-tools"
        onSubmit={(e) => {
          e.preventDefault();
          attempt(run());
        }}
      >
        <Show
          when={p.editor}
          fallback={
            <>
              <input
                class="spacer"
                aria-label="搜索代码"
                placeholder={p.path ? "搜索当前目录" : "搜索项目代码"}
                disabled={busy()}
                value={query()}
                onInput={(e) => {
                  setQuery(e.currentTarget.value);
                  setResults(undefined);
                }}
              />
              <button
                title="正则表达式"
                type="button"
                disabled={busy()}
                aria-pressed={regex()}
                onClick={() => {
                  setRegex(!regex());
                  setResults(undefined);
                }}
              >
                <Regex />
              </button>
            </>
          }
        >
          <select
            class="spacer"
            aria-label="语言服务操作"
            disabled={busy()}
            value={action()}
            onChange={(e) => {
              setAction(e.currentTarget.value);
              setResults(undefined);
            }}
          >
            <For each={Object.entries(actions)}>
              {([id, label]) => <option value={id}>{label}</option>}
            </For>
          </select>
        </Show>
        <button
          type="submit"
          disabled={busy() || (!p.editor && !query().trim())}
          aria-label={p.editor ? "分析文件" : "执行搜索"}
        >
          {busy() ? "查询中…" : p.editor ? "分析" : <Search />}
        </button>
      </form>
      <Show when={results()}>
        {(data) => (
          <div class="code-hits">
            <div class="row">
              <small class="spacer">
                {data().server || `搜索 ${data().files} 个文件`} ·{" "}
                {data().hits.length} 项{data().truncated ? " · 仅部分结果" : ""}
              </small>
              <button
                title="关闭查询结果"
                onClick={() => setResults(undefined)}
              >
                <X />
              </button>
            </div>
            <For each={data().hits}>
              {(h) => (
                <Show
                  when={h.line}
                  fallback={<div class="code-detail">{h.text}</div>}
                >
                  <button
                    type="button"
                    class="code-hit"
                    data-severity={h.severity}
                    title={h.text}
                    onClick={() => attempt(p.open(h.path ?? p.path, h))}
                  >
                    <small class="ellipsis">
                      {h.path ?? p.path}:{h.line}:{h.column}
                    </small>
                    <span>{h.text}</span>
                  </button>
                </Show>
              )}
            </For>
          </div>
        )}
      </Show>
    </>
  );
}
