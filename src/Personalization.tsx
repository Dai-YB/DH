import { tr } from "./locale";
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { Copy, RefreshCw } from "lucide-solid";
import { api, attempt, copyText, modifier, notify } from "./state";
import { ask } from "./Confirm";

interface Profile {
  text: string | null;
  path: string;
}
// Keep edits when navigating settings. Only an explicit save writes to the local DH profile.
const [profile, setProfile] = createSignal<Profile>(),
  [draft, setDraft] = createSignal(""),
  [busy, setBusy] = createSignal(""),
  [error, setError] = createSignal("");
const dirty = () => draft() !== (profile()?.text ?? "");
const limit = 100 * 1024;

async function load() {
  if (busy()) return;
  if (
    dirty() &&
    !(await ask(
      "重新读取个性化指令？",
      "将放弃当前未保存的修改，使用磁盘文件的内容。",
      "重新读取",
      true,
    ))
  )
    return;
  setBusy("load");
  setError("");
  try {
    const result = await api<Profile>("personalization");
    setProfile(result);
    setDraft(result.text ?? "");
  } catch (e) {
    setError(String(e));
    if (!dirty()) setProfile(undefined);
  } finally {
    setBusy("");
  }
}

export function Personalization() {
  const bytes = createMemo(() => new TextEncoder().encode(draft()).length);
  const canSave = () => !!profile() && dirty() && !busy() && bytes() <= limit;
  async function save() {
    if (!canSave()) return;
    setBusy("save");
    setError("");
    try {
      const next = await api<Profile>("personalization", {
        old: profile()!.text,
        text: draft(),
      });
      setProfile(next);
      notify("个性化指令已保存，下次任务开始时生效");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  }
  function shortcut(e: KeyboardEvent) {
    if (
      !e.isComposing &&
      (e.ctrlKey || e.metaKey) &&
      e.key.toLowerCase() === "s"
    ) {
      e.preventDefault();
      if (!document.querySelector("dialog[open]")) attempt(save());
    }
  }
  onMount(() => {
    if (!dirty()) attempt(load());
    window.addEventListener("keydown", shortcut);
    onCleanup(() => window.removeEventListener("keydown", shortcut));
  });
  return (
    <div class="personalization">
      <p>
        告诉 DH
        你希望它如何称呼你、回答问题或处理代码。保存后，所有聊天的后续任务都会使用这些指令，正在执行的任务不变。
      </p>
      <div class="row">
        <label for="personal-instructions" class="spacer">
          自定义指令
        </label>
        <small classList={{ danger: bytes() > limit }}>
          {bytes().toLocaleString()} / {limit.toLocaleString()} 字节
        </small>
      </div>
      <textarea
        id="personal-instructions"
        rows={12}
        disabled={!!busy() || !profile()}
        spellcheck={false}
        value={draft()}
        placeholder={
          busy() === "load"
            ? "正在读取…"
            : "例如：请用简体中文，先说明结论，再列出验证结果。修改代码时优先沿用项目已有的依赖。"
        }
        onInput={(e) => setDraft(e.currentTarget.value)}
      />
      <small>
        这些内容会随任务发送给所选模型和委派的子模型，可能涉及不同供应商。请勿填写密码或
        API Key。清空并保存即可停用。
      </small>
      <Show when={bytes() > limit}>
        <div class="danger" role="alert">
          内容超过 100 KiB，请缩短后保存。
        </div>
      </Show>
      <Show when={error()}>
        <div class="notice danger" role="alert">
          {error()}
        </div>
      </Show>
      <div class="row wrap">
        <button disabled={!!busy()} onClick={() => attempt(load())}>
          <RefreshCw size={14} />
          {error() ? "重新读取" : "刷新"}
        </button>
        <span class="spacer" />
        <Show when={dirty()}>
          <small>有未保存的修改</small>
        </Show>
        <button
          class="pill"
          disabled={!dirty() || !!busy()}
          onClick={() => {
            setDraft(profile()?.text ?? "");
            setError("");
          }}
        >
          {tr("取消")}
        </button>
        <button
          class="pill primary"
          disabled={!canSave()}
          title={`${modifier}+S`}
          onClick={() => attempt(save())}
        >
          {busy() === "save" ? "保存中…" : "保存"}
        </button>
      </div>
      <Show when={profile()}>
        {(item) => (
          <div class="row muted">
            <small class="ellipsis" title={item().path}>
              {item().path}
            </small>
            <button
              title="复制指令文件路径"
              aria-label="复制指令文件路径"
              onClick={() => attempt(copyText(item().path))}
            >
              <Copy size={14} />
            </button>
          </div>
        )}
      </Show>
    </div>
  );
}
