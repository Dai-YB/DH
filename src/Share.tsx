import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import { Check, Copy, Download, Pencil, ArrowLeft } from "lucide-solid";
import { api, attempt, copyText, notify, sid } from "./state";

interface Message {
  kind: "user" | "assistant";
  body: string;
}
interface Snapshot {
  items: Message[];
  before: number | null;
}

export function Share() {
  const source = sid();
  const [older, setOlder] = createSignal(false);
  const [page, setPage] = createSignal<Snapshot>(),
    [excluded, setExcluded] = createSignal(new Set<number>()),
    [busy, setBusy] = createSignal(false),
    [error, setError] = createSignal(""),
    [edited, setEdited] = createSignal<string>();
  const chosen = createMemo(
    () => page()?.items.filter((_, i) => !excluded().has(i)) ?? [],
  );
  const text = createMemo(
    () =>
      edited() ??
      chosen()
        .map((m) => `## ${m.kind === "user" ? "我" : "助手"}\n\n${m.body}`)
        .join("\n\n"),
  );
  async function load(before?: number) {
    setBusy(true);
    setError("");
    try {
      const next = await api<Snapshot>("share_preview", {
        sid: source,
        before,
      });
      setOlder(before !== undefined);
      setPage(next);
      setEdited(undefined);
      setExcluded(new Set<number>());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  onMount(() => void load());
  async function save() {
    if (busy() || !text().trim()) return;
    setBusy(true);
    try {
      if (await api<boolean>("share_save", { text: text() }))
        notify("分享副本已保存到本机");
    } finally {
      setBusy(false);
    }
  }
  function toggle(i: number) {
    const next = new Set(excluded());
    if (!next.delete(i)) next.add(i);
    setExcluded(next);
  }
  return (
    <>
      <h2>分享对话</h2>
      <p>
        仅包含选中的提问和回复，不含工具日志。复制或保存前请检查敏感内容，DH
        不会上传对话。
      </p>
      <Show when={error()}>
        <div role="alert" class="danger">
          {error()}
        </div>
      </Show>
      <Show
        when={page()}
        fallback={
          <span class="muted">{busy() ? "正在准备预览…" : "未能读取对话"}</span>
        }
      >
        {(snapshot) => (
          <>
            <div class="row share-selection">
              <Show
                when={edited() === undefined}
                fallback={
                  <>
                    <button
                      disabled={busy()}
                      onClick={() => setEdited(undefined)}
                    >
                      <ArrowLeft /> 放弃编辑，重新选择
                    </button>
                    <span class="spacer" />
                  </>
                }
              >
                <button
                  disabled={busy()}
                  onClick={() =>
                    setExcluded(
                      excluded().size
                        ? new Set<number>()
                        : new Set(snapshot().items.map((_, i) => i)),
                    )
                  }
                >
                  {excluded().size ? "全选本页" : "取消全选"}
                </button>
                <small class="spacer">
                  已选 {chosen().length} / {snapshot().items.length} 条
                </small>
                <Show when={snapshot().before}>
                  <button
                    disabled={busy()}
                    onClick={() => void load(snapshot().before!)}
                  >
                    更早的消息
                  </button>
                </Show>
                <Show when={older()}>
                  <button disabled={busy()} onClick={() => void load()}>
                    回到最新
                  </button>
                </Show>
                <button
                  disabled={busy() || !chosen().length}
                  onClick={() => setEdited(text())}
                >
                  <Pencil /> 编辑副本
                </button>
              </Show>
            </div>
            <Show
              when={edited() === undefined}
              fallback={
                <textarea
                  aria-label="分享副本"
                  class="share-edit"
                  disabled={busy()}
                  value={edited()}
                  onInput={(e) => setEdited(e.currentTarget.value)}
                />
              }
            >
              <div class="share-list">
                <For
                  each={snapshot().items}
                  fallback={<p>当前会话还没有已保存的消息。</p>}
                >
                  {(m, i) => (
                    <button
                      aria-pressed={!excluded().has(i())}
                      disabled={busy()}
                      onClick={() => toggle(i())}
                    >
                      <span class="share-check">
                        <Show when={!excluded().has(i())}>
                          <Check />
                        </Show>
                      </span>
                      <span class="spacer">
                        <strong>{m.kind === "user" ? "我" : "助手"}</strong>
                        <span class="plain">{m.body}</span>
                      </span>
                    </button>
                  )}
                </For>
              </div>
            </Show>
            <div class="row wrap share-actions">
              <span class="muted spacer">
                {snapshot().before || older() ? "仅分享本页" : "本地副本"}
              </span>
              <button
                class="pill"
                disabled={busy() || !text().trim()}
                onClick={() => attempt(save())}
              >
                <Download /> 保存 Markdown
              </button>
              <button
                class="pill primary"
                disabled={busy() || !text().trim()}
                onClick={() => attempt(copyText(text()))}
              >
                <Copy /> 复制分享内容
              </button>
            </div>
          </>
        )}
      </Show>
    </>
  );
}
