import {
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { ChevronDown, Copy, FolderOpen, Trash2 } from "lucide-solid";
import { ask } from "./Confirm";
import { tr } from "./locale";
import { Row } from "./SettingRow";
import {
  api,
  attempt,
  copyText,
  draft,
  edit,
  index,
  input,
  notify,
  queuePending,
  sending,
  setSettings,
  sid,
} from "./state";
import "./storageSettings.css";

type Paths = {
  rollout: string;
  log: string;
  today: string | null;
  cache: string;
};
type Exported = { path: string; clipped: boolean; rows: number };
type Preview = { text: string; clipped: boolean };
const folders = [
  ["rollout", "轨迹目录"],
  ["log", "日志目录"],
  ["cache", "缓存目录"],
] as const;
const openFolder = (action: string) =>
  attempt(api("desktop_settings", { action }));

export function StorageSettings() {
  const [expanded, setExpanded] = createSignal(false);
  return (
    <>
      <Row label={tr("本地存储")}>
        <button class="pill" onClick={() => openFolder("program")}>
          {tr("程序目录")}
        </button>
        <button class="pill" onClick={() => openFolder("app_data")}>
          {tr("会话与设置目录")}
        </button>
        <button
          class="pill storage-manage"
          aria-expanded={expanded()}
          aria-controls="storage-panel"
          onClick={() => setExpanded(!expanded())}
        >
          {tr(expanded() ? "收起" : "管理")}
          <ChevronDown size={15} />
        </button>
      </Row>
      <Show when={expanded()}>
        <StoragePanel />
      </Show>
    </>
  );
}

function StoragePanel() {
  const sessions = createMemo(() => index.sessions.filter((s) => !s.archived));
  const [choice, setChoice] = createSignal(sid());
  const source = createMemo(
    () => sessions().find((s) => s.id === choice())?.id || "",
  );
  const projects = createMemo(
    () => new Map(index.projects.map((p) => [p.id, p.name])),
  );
  const [paths, setPaths] = createSignal<Paths>();
  const [file, setFile] = createSignal<Exported>();
  const [preview, setPreview] = createSignal<Preview>();
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [status, setStatus] = createSignal("");
  let closed = false;
  onCleanup(() => {
    closed = true;
  });

  async function run(task: () => Promise<void>) {
    if (busy()) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await task();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    setPaths(await api<Paths>("storage_paths"));
  }
  onMount(() => void run(refresh));
  function select(id: string) {
    setChoice(id);
    setPreview(undefined);
    setFile(undefined);
    setStatus("");
    setError("");
  }
  async function exportTrace() {
    const id = source();
    if (!id) return;
    setFile(undefined);
    const result = await api<Exported>("trace_export", { sid: id });
    if (closed || source() !== id) return;
    setFile(result);
    await copyText(result.path);
    setStatus(tr("已复制 JSONL 路径"));
  }
  async function loadPreview() {
    const id = source();
    if (!id) return;
    const result = await api<Preview>("trace_reference", { sid: id });
    if (closed || source() !== id) return;
    // Match history_export's block quotes. Keep the JSONL file itself intact.
    const raw = result.text.trimEnd();
    const text =
      raw && !raw.startsWith("> ")
        ? "> " + tr("DH 历史引用 · JSONL") + "\n" + raw.replace(/^/gm, "> ")
        : raw;
    setPreview({ ...result, text });
  }
  function insert(item: Preview) {
    // Settings unmounts the composer. Use the same draft store and limits as
    // ReferenceDialog, appending exactly the previewed text without navigating.
    if (!source() || item !== preview() || !item.text.trim()) return;
    if (edit() || queuePending() || sending())
      return setError(tr("请先结束队列编辑或等待发送完成"));
    const current = draft();
    if (current.trimStart().startsWith("/workflow "))
      return setError(tr("请先保存或移走工作流草稿"));
    const next = (current ? current + "\n\n" : "") + item.text + "\n\n";
    if (new TextEncoder().encode(next).length > 1024 * 1024)
      return setError(tr("加入后草稿将超过 1 MiB，请复制需要的部分"));
    input(next);
    setSettings("");
    queueMicrotask(() => {
      const area = document.querySelector<HTMLTextAreaElement>("#prompt");
      if (area && draft() === next) {
        area.focus({ preventScroll: true });
        area.scrollTop = area.scrollHeight;
      }
    });
    notify(tr("轨迹已加入当前草稿，尚未发送"));
  }
  async function copyPath(key: (typeof folders)[number][0]) {
    if (key === "log") await refresh();
    const p = paths();
    if (closed || !p) return;
    const today = key === "log" && p.today;
    await copyText(today || p[key]);
    setStatus(tr(today ? "已复制当日日志路径" : "已复制目录路径"));
  }
  async function clearCache() {
    if (
      !(await ask(
        tr("清理缓存？"),
        tr("仅清理轨迹预览缓存。会话、导出的轨迹和日志都会保留。"),
        tr("清理缓存"),
        true,
      )) ||
      closed
    )
      return;
    const { removed } = await api<{ removed: number }>("trace_clear_cache");
    setPreview(undefined);
    setStatus(tr("已清理缓存") + " · " + removed);
  }
  return (
    <section id="storage-panel" aria-label={tr("本地存储")} aria-busy={busy()}>
      <div class="storage-controls">
        <label for="trace-source">{tr("会话轨迹")}</label>
        <select
          id="trace-source"
          disabled={busy() || !sessions().length}
          onChange={(e) => select(e.currentTarget.value)}
        >
          <option value="" disabled selected={!source()}>
            {tr(sessions().length ? "选择会话" : "暂无可用会话")}
          </option>
          <For each={sessions()}>
            {(s) => (
              <option value={s.id} selected={s.id === source()}>
                {s.id === sid() ? tr("当前会话") + " · " : ""}
                {projects().get(s.project) || tr("独立会话")} / {s.title}
              </option>
            )}
          </For>
        </select>
        <button
          class="pill primary"
          disabled={!source() || busy()}
          onClick={() => void run(exportTrace)}
        >
          <Copy size={14} />
          {tr("生成并复制路径")}
        </button>
        <button
          class="pill"
          disabled={!source() || busy()}
          aria-expanded={!!preview()}
          onClick={() =>
            preview() ? setPreview(undefined) : void run(loadPreview)
          }
        >
          {tr(preview() ? "收起预览" : "预览轨迹")}
        </button>
      </div>
      <p>{tr("轨迹和日志可能未完全脱敏，请在分享或发送前检查。")}</p>
      <Show when={source() ? file() : undefined}>
        {(result) => (
          <div class="storage-file">
            <small>
              JSONL · {result().rows} {tr("条记录")}{" "}
              {result().clipped ? tr("已截断（4 MiB）") : ""}
            </small>
            <code>{result().path}</code>
          </div>
        )}
      </Show>
      <Show when={source() ? preview() : undefined}>
        {(item) => (
          <div class="storage-preview">
            <pre tabindex="0">{item().text || tr("暂无可引用内容")}</pre>
            <div class="storage-controls">
              <small>
                {item().clipped && tr("已截断（48 KiB）") + " · "}
                {tr("仅追加预览内容，不自动发送")}
              </small>
              <button
                class="pill primary"
                disabled={busy() || !item().text.trim()}
                onClick={() => insert(item())}
              >
                {tr("引用到输入框")}
              </button>
            </div>
          </div>
        )}
      </Show>
      <Show when={busy() || status()}>
        <p role="status">{busy() ? tr("处理中…") : status()}</p>
      </Show>
      <Show when={error()}>
        <p role="alert" class="danger">
          {error()}{" "}
          <Show when={!paths()}>
            <button class="pill" onClick={() => void run(refresh)}>
              {tr("重试")}
            </button>
          </Show>
        </p>
      </Show>
      <Show when={paths()}>
        {(p) => (
          <For each={folders}>
            {([key, folder]) => {
              const today = () => key === "log" && p().today;
              const label = () => tr(today() ? "当日日志" : folder);
              return (
                <div class="storage-controls storage-directory">
                  <div>
                    <strong>{label()}</strong>
                    <code title={today() || p()[key]}>
                      {today() || p()[key]}
                    </code>
                  </div>
                  <button
                    title={tr("打开") + " " + tr(folder)}
                    aria-label={tr("打开") + " " + tr(folder)}
                    onClick={() => openFolder(key)}
                  >
                    <FolderOpen size={17} />
                  </button>
                  <button
                    title={tr("复制路径")}
                    aria-label={tr("复制路径") + " · " + label()}
                    disabled={busy()}
                    onClick={() => void run(() => copyPath(key))}
                  >
                    <Copy size={16} />
                  </button>
                  <Show when={key === "cache"}>
                    <button
                      class="pill"
                      disabled={busy()}
                      onClick={() => void run(clearCache)}
                    >
                      <Trash2 size={14} />
                      {tr("清理缓存")}
                    </button>
                  </Show>
                </div>
              );
            }}
          </For>
        )}
      </Show>
    </section>
  );
}
