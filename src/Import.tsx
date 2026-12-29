import { tr } from "./locale";
import { createSignal, For, Show } from "solid-js";
import { FileInput } from "lucide-solid";
import { api, attempt, index, navigate, refresh, notify } from "./state";
import { ask } from "./Confirm";
import { Row } from "./SettingRow";

export function ImportChat() {
  let picker!: HTMLInputElement;
  const [rows, setRows] = createSignal<{ kind: string; body: string }[]>([]),
    [busy, setBusy] = createSignal(false),
    [file, setFile] = createSignal("");
  function reset() {
    setRows([]);
    setFile("");
  }
  async function preview(f: File) {
    reset();
    if (f.size > 4 * 1024 * 1024) throw Error("请选择 4 MiB 以内的文件");
    setBusy(true);
    try {
      const items = await api<ReturnType<typeof rows>>("import_preview", {
        text: await f.text(),
      });
      setRows(items);
      setFile(f.name);
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (
      !(await ask(
        "导入为独立聊天？",
        `将 ${rows().length} 条可见消息保存在本机，不会自动运行任务。后续继续聊天时，历史内容会发给选中的模型。`,
        "确认导入",
      ))
    )
      return;
    setBusy(true);
    try {
      await api("import_chat", { text: JSON.stringify(rows()) });
      reset();
      await refresh();
      notify("已导入独立聊天");
    } finally {
      setBusy(false);
    }
  }
  const history = () => index.sessions.filter((s) => s.imported && !s.archived);
  return (
    <>
      <p>
        从 Claude Code、Codex
        或其他应用导入单个聊天。仅处理你选择的文件，不扫描本机账户、凭据或项目。
      </p>
      <Row
        label="本地聊天记录"
        note="JSON 或 JSONL · 最多 4 MiB / 1,000 条消息"
      >
        <input
          hidden
          type="file"
          accept=".json,.jsonl"
          ref={picker}
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            picker.value = "";
            if (f) attempt(preview(f));
          }}
        />
        <button class="pill" disabled={busy()} onClick={() => picker.click()}>
          <FileInput />
          选择文件
        </button>
      </Row>
      <Show when={rows().length}>
        <h2 class="pref-heading">
          {file()} · {rows().length} 条消息
        </h2>
        <p>
          不会导入系统指令、工具记录和权限。请检查正文中的个人信息和密钥，自动遮盖不能识别所有敏感信息。
        </p>
        <div class="import-list">
          <For each={rows()}>
            {(row) => (
              <details>
                <summary class="ellipsis">
                  {row.kind === "user" ? "用户" : "助手"} ·{" "}
                  {row.body.slice(0, 80)}
                </summary>
                <pre class="plain">{row.body}</pre>
              </details>
            )}
          </For>
        </div>
        <div class="row">
          <span class="spacer" />
          <button disabled={busy()} onClick={reset}>
            {tr("取消")}
          </button>
          <button
            class="primary pill"
            disabled={busy()}
            onClick={() => attempt(save())}
          >
            导入聊天
          </button>
        </div>
      </Show>
      <h2 class="pref-heading">导入的聊天</h2>
      <For each={history()} fallback={<p class="muted">暂无导入记录</p>}>
        {(s) => (
          <Row label={s.title}>
            <button class="pill" onClick={() => attempt(navigate(s))}>
              打开
            </button>
          </Row>
        )}
      </For>
    </>
  );
}
