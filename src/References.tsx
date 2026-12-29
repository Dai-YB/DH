import { tr } from "./locale";
import { createSignal, onMount, Show } from "solid-js";
import { Copy, FileClock } from "lucide-solid";
import {
  api,
  attempt,
  copyText,
  draft,
  edit,
  index,
  input,
  navigate,
  notify,
  pid,
  popup,
  sending,
  setPopup,
  sid,
} from "./state";

interface Source {
  sid?: string;
  job?: string;
  lookup?: string;
  latest?: boolean;
  before?: number;
}
interface Snapshot {
  sid: string;
  job: string | null;
  title: string;
  project: string;
  text: string;
  count: number;
  before: number | null;
  clipped: boolean;
}
const [initial, setInitial] = createSignal<Source>({});
const query = (s: Source) => api<Snapshot>("history_export", s);
export function showReference(source: Source = {}) {
  setInitial(source.lookup ? parse(source.lookup) : source);
  setPopup("reference");
}
function parse(id: string): Source {
  const parts = id.trim().split("/");
  if (parts.length === 2 && parts.every((x) => x.trim()))
    return { sid: parts[0].trim(), job: parts[1].trim() };
  return { lookup: id.trim() };
}
const refCommand = /^\/ref(?:\s+(\S+))?(?:\s+([\s\S]*))?$/i;
export function referenceCommand() {
  if (edit()) return false;
  const id = pastedId();
  if (id) {
    showReference(parse(id));
    return true;
  }
  const match = refCommand.exec(draft().trim());
  if (!match) return false;
  showReference(match[1] ? parse(match[1]) : {});
  return true;
}
export function pastedId() {
  if (edit() || draft().length > 80) return "";
  const text = draft().trim();
  const parts = text.split("/");
  return parts.length <= 2 &&
    parts.every((id) =>
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id),
    )
    ? text
    : "";
}
async function copySnapshot(item: Snapshot) {
  await copyText(item.text);
  notify(
    `已复制${item.job ? "任务日志" : "会话内容"} · ${item.count} 条${item.before || item.clipped ? "（部分内容，请在引用窗口查看）" : ""}`,
  );
}
export async function copyHistory(source: Source) {
  await copySnapshot(await query(source));
}
export function TaskCopies(p: { sid: string; job: string }) {
  return (
    <>
      <button
        aria-label={tr("复制任务 ID")}
        title={tr("复制任务 ID")}
        onClick={() => attempt(copyText(p.job))}
      >
        <Copy size={14} />
      </button>
      <button
        aria-label={tr("复制任务日志")}
        title={tr("复制任务日志")}
        onClick={() => attempt(copyHistory({ sid: p.sid, job: p.job }))}
      >
        <FileClock size={14} />
      </button>
    </>
  );
}

export function ReferenceDialog() {
  const seed = initial();
  const original = draft();
  const [term, setTerm] = createSignal(
      seed.lookup || [seed.sid, seed.job].filter(Boolean).join("/"),
    ),
    [result, setResult] = createSignal<Snapshot>(),
    [busy, setBusy] = createSignal(false),
    [error, setError] = createSignal("");
  async function load(source: Source) {
    if (busy()) return;
    setBusy(true);
    setError("");
    try {
      const item = await query(source);
      setResult(item);
      setTerm(item.job ? `${item.sid}/${item.job}` : item.sid);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  onMount(() => {
    if (seed.sid || seed.lookup) attempt(load(seed));
  });
  async function insert(item: Snapshot, fresh: boolean) {
    if (edit() || sending()) return notify("请先结束队列编辑或等待发送完成");
    const sourceProject =
      index.sessions.find((s) => s.id === item.sid)?.project || "";
    if (fresh) {
      await navigate(undefined, sourceProject);
      if (sid() || popup() || pid() !== sourceProject) return;
    }
    let current = draft();
    const command = refCommand.exec(original.trim());
    if (
      current === original &&
      (command ||
        current.trim() === item.sid ||
        current.trim() === item.job ||
        current.trim() === `${item.sid}/${item.job}`)
    )
      current = "";
    const prompt = [current, command?.[2]].filter(Boolean).join("\n\n");
    if (prompt.startsWith("/workflow "))
      return notify("请先保存或移走工作流草稿");
    const next = `${prompt ? prompt + "\n\n" : ""}${item.text}\n\n`;
    if (new TextEncoder().encode(next).length > 1024 * 1024)
      return notify("加入后草稿将超过 1 MiB，请复制需要的部分");
    input(next);
    setPopup("");
    queueMicrotask(() => {
      const area = document.querySelector<HTMLTextAreaElement>("#prompt");
      if (area && !popup() && draft() === next) {
        area.focus({ preventScroll: true });
        area.scrollTop = area.scrollHeight;
      }
    });
    notify("已放入草稿，补充新要求后再发送");
  }
  return (
    <>
      <h2>引用会话或任务</h2>
      <p>
        输入本机的完整会话 ID、任务 ID 或「会话 ID/任务
        ID」。只预览已保存的可见记录，不会自动发给模型。
      </p>
      <form
        class="row reference-lookup"
        onSubmit={(e) => {
          e.preventDefault();
          if (term().trim()) attempt(load(parse(term())));
        }}
      >
        <input
          autofocus
          aria-label="会话或任务 ID"
          class="spacer"
          placeholder="粘贴 ID"
          maxlength={258}
          disabled={busy()}
          spellcheck={false}
          value={term()}
          onInput={(e) => {
            setTerm(e.currentTarget.value);
            setError("");
            setResult(undefined);
          }}
        />
        <button class="pill" disabled={!term().trim() || busy()}>
          {busy() ? "读取中…" : "读取"}
        </button>
      </form>
      <Show when={error()}>
        <p class="danger" role="alert">
          {error()}
        </p>
      </Show>
      <Show when={result()}>
        {(item) => (
          <>
            <div class="row reference-meta">
              <strong class="spacer ellipsis" title={item().title}>
                {item().project} · {item().title}
              </strong>
              <small>
                {item().job ? "任务日志" : "会话内容"} · {item().count} 条
              </small>
            </div>
            <pre class="reference-preview" tabindex="0">
              {item().text}
            </pre>
            <div class="row wrap">
              <Show when={item().before}>
                {(before) => (
                  <button
                    class="small"
                    disabled={busy()}
                    onClick={() =>
                      attempt(load({ ...parse(term()), before: before() }))
                    }
                  >
                    查看更早一页
                  </button>
                )}
              </Show>
              <Show when={item().clipped}>
                <small class="danger">单条记录过长，已截断</small>
              </Show>
              <span class="spacer" />
              <button
                class="small"
                disabled={busy()}
                onClick={() => attempt(copySnapshot(item()))}
              >
                <Copy size={14} />
                复制本页
              </button>
            </div>
            <p>
              只加入本页。工具输出可能已缩短；发送前请检查敏感内容和目标模型。新聊天会使用来源项目，不会继承原任务权限。
            </p>
            <div class="row wrap reference-actions">
              <button
                class="pill"
                disabled={busy() || !!edit() || sending()}
                onClick={() => attempt(insert(item(), true))}
              >
                在新聊天中引用
              </button>
              <button
                class="pill primary"
                disabled={busy() || !!edit() || sending()}
                onClick={() => attempt(insert(item(), false))}
              >
                加入当前草稿
              </button>
            </div>
          </>
        )}
      </Show>
    </>
  );
}
