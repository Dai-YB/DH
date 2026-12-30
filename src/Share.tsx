import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { Download, Link2 } from "lucide-solid";
import { api, attempt, copyText, notify, sid } from "./state";
import { createShareLink } from "./shareLink";

interface Snapshot {
  text: string | null;
  count: number;
  last: number;
}

export function Share() {
  const source = sid();
  const [snapshot, setSnapshot] = createSignal<Snapshot>();
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [url, setUrl] = createSignal("");
  const [publishing, setPublishing] = createSignal(false);
  let closed = false;
  onCleanup(() => {
    closed = true;
  });
  onMount(async () => {
    try {
      setSnapshot(await api<Snapshot>("share_preview", { sid: source }));
    } catch (e) {
      setError(String(e));
    }
  });
  async function publish() {
    const text = snapshot()?.text;
    if (!text || busy()) return;
    setBusy(true);
    setPublishing(true);
    setError("");
    try {
      const link = await createShareLink(text, (data) => {
        if (closed) throw Error("已关闭分享");
        return api<string>("share_publish", data);
      });
      if (closed) return;
      setUrl(link);
      try {
        await copyText(link);
        notify("只读链接已复制");
      } catch {
        setError("无法写入剪贴板，请手动复制下方链接。");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPublishing(false);
      setBusy(false);
    }
  }
  async function save() {
    const last = snapshot()?.last;
    if (!last || busy()) return;
    setBusy(true);
    setError("");
    try {
      if (await api<boolean>("share_save", { sid: source, last }))
        notify("完整对话已保存到本机");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <h2>分享对话</h2>
      <p>
        链接和 Markdown
        包含截至此刻的全部提问、公开进度和回复。请先检查敏感信息。
      </p>
      <Show
        when={snapshot()}
        fallback={!error() && <span class="muted">正在准备完整对话…</span>}
      >
        {(data) => (
          <Show
            when={data().count}
            fallback={<p>当前会话还没有已保存的消息。</p>}
          >
            <Show
              when={data().text}
              fallback={
                <p>完整对话过长，无法创建链接。可将全部内容保存为 Markdown。</p>
              }
            >
              <div class="share-preview" tabIndex={0} aria-label="完整对话预览">
                {data().text}
              </div>
              <p>
                分享链接时，DH 会在本机加密后将快照上传至
                PrivateBin.net。持有链接的人可在 24 小时内查看。保存 Markdown
                仅在本机完成。
              </p>
            </Show>
            <Show when={url()}>
              <input
                aria-label="只读分享链接"
                class="share-url"
                readOnly
                value={url()}
                onFocus={(e) => e.currentTarget.select()}
              />
            </Show>
            <div class="row wrap share-actions">
              <span class="muted spacer">共 {data().count} 条</span>
              <button
                class="pill"
                disabled={busy()}
                onClick={() => void save()}
              >
                <Download /> 保存 Markdown
              </button>
              <button
                class="pill primary"
                disabled={busy() || !data().text}
                onClick={() =>
                  url() ? attempt(copyText(url())) : void publish()
                }
              >
                <Link2 />{" "}
                {publishing() ? "正在创建…" : url() ? "复制链接" : "分享链接"}
              </button>
            </div>
          </Show>
        )}
      </Show>
      <Show when={error()}>
        <div role="alert" class="danger">
          {error()}
        </div>
      </Show>
    </>
  );
}
