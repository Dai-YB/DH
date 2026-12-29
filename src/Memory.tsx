import {
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { memoryDrafts as drafts } from "./state";
import { Copy, RefreshCw } from "lucide-solid";
import { api, attempt, copyText, index, modifier, notify, pid } from "./state";
import { ask } from "./Confirm";

type Note = { text: string | null; path: string };
const limit = 16 * 1024;
// Only unsaved edits survive navigation. A project id, never its name or path,
// owns the draft and the snapshot used for conflict detection.

export function Memory() {
  const [target, setTarget] = createSignal(pid() || ""),
    [project, setProject] = createSignal(pid() || index.projects[0]?.id || "");
  return (
    <div class="personalization">
      <div class="row wrap">
        <button
          class="pill"
          classList={{ active: !target() }}
          aria-pressed={!target()}
          onClick={() => setTarget("")}
        >
          全局记忆
        </button>
        <button
          class="pill"
          classList={{ active: !!target() }}
          aria-pressed={!!target()}
          disabled={!project()}
          onClick={() => setTarget(project())}
        >
          项目记忆
        </button>
        <Show
          when={index.projects.length}
          fallback={<small>添加项目后可设置项目记忆。</small>}
        >
          <select
            aria-label="记忆所属项目"
            style={{ "max-width": "100%" }}
            value={project()}
            onChange={(e) => {
              setProject(e.currentTarget.value);
              setTarget(project());
            }}
          >
            <For each={index.projects}>
              {(p) => (
                <option value={p.id}>
                  {p.name} · {p.host || p.path}
                </option>
              )}
            </For>
          </select>
        </Show>
      </div>
      <Show keyed when={target() || "@global"}>
        {(key) => <NoteEditor id={key === "@global" ? "" : key} />}
      </Show>
    </div>
  );
}

function NoteEditor(props: { id: string }) {
  const id = props.id,
    args = { scope: id ? "project" : "global", project: id };
  const cached = drafts.get(id);
  const [base, setBase] = createSignal<Note | undefined>(cached?.base),
    [text, setText] = createSignal(cached?.text ?? ""),
    [busy, setBusy] = createSignal(false),
    [error, setError] = createSignal("");
  const bytes = createMemo(() => new TextEncoder().encode(text()).length);
  const dirty = () => text() !== (base()?.text ?? "");
  const canSave = () => !busy() && !!base() && dirty() && bytes() <= limit;
  function change(value: string) {
    setText(value);
    if (dirty() && base()) drafts.set(id, { base: base()!, text: value });
    else drafts.delete(id);
  }
  async function sync(save: boolean) {
    if (busy() || (save && !canSave())) return;
    const value = text();
    if (
      save &&
      !value.trim() &&
      !(await ask(
        "清除记忆？",
        "将删除此范围的 Markdown 文件。已发送的消息不会撤回。",
        "清除",
        true,
      ))
    )
      return;
    if (
      !save &&
      dirty() &&
      !(await ask("重新读取记忆？", "未保存的修改将丢失。", "重新读取", true))
    )
      return;
    if (value !== text() || busy()) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<Note>("memory", {
        ...args,
        ...(save ? { old: base()!.text, text: value } : {}),
      });
      setBase(result);
      setText(result.text ?? "");
      if (drafts.get(id)?.text === value) drafts.delete(id);
      if (save) notify(result.text ? "记忆已保存，下个任务生效" : "记忆已清除");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  onMount(() => {
    if (!cached) attempt(sync(false));
    function shortcut(e: KeyboardEvent) {
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.isComposing &&
        e.key.toLowerCase() === "s"
      ) {
        e.preventDefault();
        if (!document.querySelector("dialog[open]")) attempt(sync(true));
      }
    }
    window.addEventListener("keydown", shortcut);
    onCleanup(() => window.removeEventListener("keydown", shortcut));
  });
  return (
    <>
      <p>
        {id
          ? "仅此项目使用。移除项目会同时删除该记忆，不影响全局记忆。"
          : "所有项目和独立聊天共用。适合填写长期偏好与协作习惯。"}{" "}
        只在你保存后写入本机，模型不会自动改写。
      </p>
      <div class="row">
        <label class="spacer" for="memory-note">
          {id ? "项目记忆" : "全局记忆"} · Markdown
        </label>
        <small classList={{ danger: bytes() > limit }}>
          {bytes().toLocaleString()} / {limit.toLocaleString()} 字节
        </small>
      </div>
      <textarea
        id="memory-note"
        rows={12}
        disabled={busy() || !base()}
        value={text()}
        spellcheck={false}
        onInput={(e) => change(e.currentTarget.value)}
        placeholder={
          id
            ? "例如：构建前先加载 scripts/env.sh；文档需中英文同步。"
            : "例如：使用简体中文。给出测试命令和未验证的部分。"
        }
      />
      <small>
        新任务会把记忆随上下文发送给所选模型及委派模型。窗口较小时按预算节选，重要信息请放在开头。不要填写密钥。清空并保存即删除文件。
      </small>
      <Show when={error()}>
        <div class="notice danger" role="alert">
          {error()}
        </div>
      </Show>
      <div class="row wrap">
        <button disabled={busy()} onClick={() => attempt(sync(false))}>
          <RefreshCw size={14} />
          重新读取
        </button>
        <span class="spacer" />
        <Show when={dirty()}>
          <small>有未保存的修改</small>
        </Show>
        <button
          class="pill"
          disabled={!dirty() || busy()}
          onClick={() => {
            change(base()?.text ?? "");
            setError("");
          }}
        >
          撤销修改
        </button>
        <button
          class="primary pill"
          title={`${modifier}+S`}
          disabled={!canSave()}
          onClick={() => attempt(sync(true))}
        >
          保存记忆
        </button>
      </div>
      <Show when={base()}>
        {(note) => (
          <div class="row muted">
            <small class="ellipsis" title={note().path}>
              {note().path}
            </small>
            <button
              title="复制记忆文件路径"
              onClick={() => attempt(copyText(note().path))}
            >
              <Copy size={14} />
            </button>
          </div>
        )}
      </Show>
    </>
  );
}
