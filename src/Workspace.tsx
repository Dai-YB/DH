import { tr } from "./locale";
import { createSignal, createEffect, onCleanup, Show, For } from "solid-js";
import { listen } from "@tauri-apps/api/event";
import { native } from "./state";
import {
  ArrowLeft,
  Check,
  File,
  FilePlus2,
  ExternalLink,
  Folder,
  RefreshCw,
  X,
  FileDiff,
  Paperclip,
  ChevronRight,
} from "lucide-solid";
import {
  api,
  attempt,
  cfg,
  platform,
  drawer,
  fileRequest,
  quoteProjectFile,
  setFileRequest,
  notify,
  pid,
  project,
  setDrawer,
  markDirtyFile,
  leaveFile,
  mobile,
} from "./state";

interface Entry {
  name: string;
  dir: boolean;
}
import { CodeTools, type Hit } from "./CodeTools";
import { WorktreeActions } from "./WorktreeActions";
import { GitActions } from "./GitActions";
function Patch(p: { text: string }) {
  function lines() {
    let before = 0,
      after = 0;
    return p.text.split("\n").map((line) => {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      let number = "";
      if (match) {
        before = +match[1];
        after = +match[2];
      } else if (line.startsWith("diff --git")) before = after = 0;
      else if (before || after) {
        if (line.startsWith("-")) number = String(before++);
        else if (line.startsWith("+")) number = String(after++);
        else if (line.startsWith(" ")) {
          before++;
          number = String(after++);
        }
      }
      return { line, number };
    });
  }
  return (
    <pre class="patch">
      <For each={lines()}>
        {({ line, number }) => (
          <div
            data-line={cfg.prefs.line_numbers ? number : undefined}
            classList={{
              addition: line.startsWith("+"),
              deletion: line.startsWith("-"),
              hunk: line.startsWith("@@"),
            }}
          >
            {line || " "}
          </div>
        )}
      </For>
    </pre>
  );
}
function Files() {
  const [dir, setDir] = createSignal(""),
    [items, setItems] = createSignal<Entry[]>([]),
    [path, setPath] = createSignal(""),
    [editing, setEditing] = createSignal(false),
    [old, setOld] = createSignal<string | null>(null),
    [text, setText] = createSignal(""),
    [diff, setDiff] = createSignal<string | null>(null);
  createEffect(() => markDirtyFile(editing() && text() !== (old() ?? "")));
  onCleanup(() => markDirtyFile(false));
  const root = pid();
  let rev = 0,
    picker!: HTMLInputElement;
  async function importText(file: File) {
    const seq = ++rev;
    if (file.size > 1024 * 1024) throw Error("文件不能超过 1 MiB");
    const name = child(file.name);
    const value = new TextDecoder("utf-8", { fatal: true }).decode(
      await file.arrayBuffer(),
    );
    if (value.includes("\0")) throw Error("仅支持 UTF-8 文本文件");
    const previous = await api<string | null>("read", {
      project: root,
      path: name,
    });
    if (seq !== rev) return;
    setPath(name);
    setOld(previous);
    setText(value);
    setEditing(true);
  }
  async function list(folder: string) {
    const seq = ++rev;
    const res = await api<Entry[]>("list", { project: root, path: folder });
    if (seq !== rev) return;
    setItems(res);
    setDir(folder);
    setEditing(false);
    setDiff(null);
  }
  const child = (name: string) => (dir() ? dir() + "/" + name : name);
  let editor!: HTMLTextAreaElement;
  const [hasSelection, setHasSelection] = createSignal(false);
  function bindEditor(el: HTMLTextAreaElement) {
    editor = el;
    const syncSelection = () =>
      setHasSelection(el.selectionStart !== el.selectionEnd);
    syncSelection();
    el.addEventListener("selectionchange", syncSelection);
    el.addEventListener("select", syncSelection);
    onCleanup(() => {
      el.removeEventListener("selectionchange", syncSelection);
      el.removeEventListener("select", syncSelection);
    });
  }
  function quoteEditor() {
    const { value, selectionStart: start, selectionEnd: end } = editor;
    const name = path() && !path().endsWith("/") ? path() : "未命名文件";
    if (start === end) {
      if (old() === null) return notify("请先保存文件或选择要引用的内容");
      return quoteProjectFile(root, "项目文件：" + name);
    }
    const selection = value.slice(start, end);
    const first = 1 + (value.slice(0, start).match(/\n/g)?.length ?? 0);
    const last = first + (selection.slice(0, -1).match(/\n/g)?.length ?? 0);
    const lines = first === last ? String(first) : first + "–" + last;
    const changed = old() === null || text() !== old() ? "（未保存）" : "";
    quoteProjectFile(
      root,
      "项目选区：" + name + " · 第 " + lines + " 行" + changed,
      selection,
    );
  }
  function open(item: Entry) {
    const key = child(item.name);
    return item.dir ? list(key) : openFile(key);
  }
  async function openFile(key: string, hit?: Hit) {
    if (editing() && text() !== old()) return;
    const seq = ++rev;
    const content = await api<string | null>("read", {
      project: root,
      path: key,
    });
    if (seq !== rev) return;
    if (content == null) return notify("文件已不存在，请刷新后重试");
    setOld(content);
    setText(content);
    setPath(key);
    setEditing(true);
    if (!hit?.line) return;
    requestAnimationFrame(() => {
      if (rev !== seq || !editor?.isConnected) return;
      const value = editor.value;
      let start = 0;
      for (let n = 1; n < hit.line!; n++) {
        const next = value.indexOf("\n", start);
        if (next < 0) return notify("文件已变更，请重新查询");
        start = next + 1;
      }
      const end = value.indexOf("\n", start);
      const cursor = Math.min(
        start + (hit.column ?? 1) - 1,
        end === -1 ? value.length : end,
      );
      editor.focus();
      editor.setSelectionRange(cursor, cursor);
      const height = parseFloat(getComputedStyle(editor).lineHeight) || 20;
      editor.scrollTop = Math.max(
        0,
        (hit.line! - 1) * height - editor.clientHeight / 3,
      );
      editor.scrollLeft = Math.max(
        0,
        (hit.column ?? 1) * height * 0.42 - editor.clientWidth / 2,
      );
    });
  }
  function data() {
    return { project: root, path: path(), old: old(), text: text() };
  }
  const [saving, setSaving] = createSignal(false);
  async function compare() {
    const seq = ++rev;
    const request = data();
    const patch = await api<string>("diff", request);
    if (seq === rev && path() === request.path && text() === request.text)
      setDiff(patch);
  }
  async function write() {
    if (saving()) return;
    const seq = ++rev;
    const request = data();
    setSaving(true);
    try {
      await api("write", request);
      if (seq === rev) {
        setOld(request.text);
        setDiff(null);
      }
      notify("已保存 " + request.path);
    } finally {
      setSaving(false);
    }
  }
  if (native) {
    let refreshTimer = 0;
    const listening = listen<{ project: string; path: string }>(
      "file-changed",
      ({ payload }) => {
        if (root !== payload.project) return;
        if (editing()) {
          if (payload.path === path())
            notify(
              "智能体已修改此文件，请重新打开以查看最新内容。当前编辑不会被覆盖。",
            );
          return;
        }
        const here = dir();
        if (here && !payload.path.startsWith(here + "/")) return;
        const seq = rev;
        clearTimeout(refreshTimer);
        refreshTimer = window.setTimeout(() => {
          if (seq === rev && !editing()) attempt(list(here));
        }, 200);
      },
    );
    attempt(listening);
    onCleanup(() => {
      ++rev;
      clearTimeout(refreshTimer);
      attempt(listening.then((unlisten) => unlisten()));
    });
  }
  if (!fileRequest()) attempt(list(""));
  createEffect(() => {
    const request = fileRequest();
    if (!request || request.project !== root) return;
    setFileRequest(undefined);
    if (saving()) return;
    if (request.directory) attempt(list(request.path));
    else attempt(openFile(request.path, { ...request, text: "" }));
  });
  return (
    <Show
      when={editing()}
      fallback={
        <>
          <div class="row">
            <button
              disabled={!dir()}
              title="上一级"
              onClick={() =>
                attempt(list(dir().split("/").slice(0, -1).join("/")))
              }
            >
              <ArrowLeft />
            </button>
            <strong class="ellipsis spacer">{dir() || project()?.name}</strong>
            <Show when={mobile}>
              <input
                ref={picker}
                type="file"
                hidden
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  if (file) attempt(importText(file));
                }}
              />
              <button title="导入文本文件" onClick={() => picker.click()}>
                {tr("导入")}
              </button>
            </Show>
            <button
              title="新建文件"
              onClick={() => {
                ++rev;
                setOld(null);
                setPath(child(""));
                setText("");
                setEditing(true);
              }}
            >
              <FilePlus2 />
            </button>
            <Show when={platform.os === "windows" && !project()?.host}>
              <button
                title="打开所在目录"
                onClick={() =>
                  attempt(
                    api("desktop_settings", {
                      action: "file",
                      project: root,
                      path: dir(),
                    }),
                  )
                }
              >
                <ExternalLink />
              </button>
            </Show>
            <button title="刷新" onClick={() => attempt(list(dir()))}>
              <RefreshCw />
            </button>
          </div>
          <Show when={!mobile && !project()?.host && `/${dir()}`} keyed>
            {(scope) => <CodeTools path={scope.slice(1)} open={openFile} />}
          </Show>
          <div class="file-list">
            <For each={items()} fallback={<p class="muted">文件夹为空</p>}>
              {(item) => (
                <button onClick={() => attempt(open(item))}>
                  {item.dir ? <Folder /> : <File />}
                  <span class="spacer ellipsis">{item.name}</span>
                  {item.dir && <ChevronRight />}
                </button>
              )}
            </For>
          </div>
        </>
      }
    >
      <div class="row">
        <button
          title="返回文件列表"
          disabled={saving()}
          onClick={async () => {
            if (await leaveFile()) attempt(list(dir()));
          }}
        >
          <ArrowLeft />
        </button>
        <input
          aria-label="文件路径"
          placeholder="项目内路径"
          disabled={old() !== null || diff() !== null}
          value={path()}
          onInput={(e) => setPath(e.currentTarget.value)}
        />
        <Show
          when={platform.os === "windows" && !project()?.host && old() !== null}
        >
          <button
            title="在外部打开已保存的文件"
            onClick={() =>
              attempt(
                api("desktop_settings", {
                  action: "file",
                  project: root,
                  path: path(),
                }),
              )
            }
          >
            <ExternalLink />
          </button>
        </Show>
      </div>
      <Show
        when={diff() === null}
        fallback={
          <>
            <Patch text={diff() || "空文件"} />
            <div class="row">
              <button disabled={saving()} onClick={() => setDiff(null)}>
                继续编辑
              </button>
              <span class="spacer" />
              <button
                disabled={saving()}
                class="primary pill"
                onClick={() => attempt(write())}
              >
                <Check />
                {saving() ? "正在写入…" : "确认写入"}
              </button>
            </div>
          </>
        }
      >
        <Show
          when={
            !mobile &&
            !project()?.host &&
            cfg.prefs.language_servers &&
            text() === old() &&
            path()
          }
          keyed
        >
          {(file) => (
            <CodeTools path={file} open={openFile} editor={() => editor} />
          )}
        </Show>
        <textarea
          ref={bindEditor}
          class="code file-editor"
          aria-label="文件内容"
          value={text()}
          spellcheck={false}
          onInput={(e) => {
            ++rev;
            setText(e.currentTarget.value);
          }}
        />
        <div class="row wrap">
          <button
            class="pill"
            title={
              hasSelection() ? "将选区及行号加入草稿" : "将项目相对路径加入草稿"
            }
            disabled={saving() || (old() === null && !hasSelection())}
            onMouseDown={(e) => e.preventDefault()}
            onClick={quoteEditor}
          >
            <Paperclip />
            {hasSelection() ? "引用选区" : "引用路径"}
          </button>
          <button
            class="pill primary spacer"
            disabled={!path() || text() === old()}
            onClick={() => attempt(compare())}
          >
            <FileDiff />
            查看修改并保存
          </button>
        </div>
      </Show>
    </Show>
  );
}
function GitPane() {
  const [command, setCommand] = createSignal("status"),
    [out, setOut] = createSignal(""),
    [busy, setBusy] = createSignal(false);
  const root = pid();
  async function run(cmd: string) {
    if (busy() || !cmd.trim()) return;
    setCommand(cmd);
    setBusy(true);
    try {
      const output = await api<string>("git", {
        command: cmd,
        project: root,
      });
      setOut(output || "已完成，没有输出。");
    } catch (e) {
      setOut(String(e));
    } finally {
      setBusy(false);
    }
  }
  attempt(run("status"));
  return (
    <>
      <small class="muted ellipsis" title={project()?.path}>
        {project()?.host || "此计算机"} ·{" "}
        {project()?.path.replace(/^\\\\\?\\/, "")}
      </small>
      <div class="row wrap">
        <For
          each={[
            ["status", "状态"],
            ["diff", "工作区"],
            ["cached", "已暂存"],
            ["log", "提交记录"],
          ]}
        >
          {([v, label]) => (
            <button
              classList={{ active: command() === v }}
              disabled={busy()}
              onClick={() => attempt(run(v))}
            >
              {label}
            </button>
          )}
        </For>
        <button title="刷新" onClick={() => attempt(run(command()))}>
          <RefreshCw />
        </button>
      </div>
      <Show when={!busy()} fallback={<span class="muted">正在执行…</span>}>
        {["diff", "cached"].includes(command()) ? (
          <Patch text={out()} />
        ) : (
          <pre class="git-output">{out()}</pre>
        )}
      </Show>
      <Show when={!project()?.host}>
        <WorktreeActions />
      </Show>
      <GitActions reload={() => run("status")} />
    </>
  );
}
import { Browser } from "./Browser";
import { ArtifactPane } from "./ArtifactPane";
import { WorkspaceDivider } from "./WorkspaceDivider";
import { hasBrowser } from "./browserState";
export function Workspace() {
  const [resizing, setResizing] = createSignal(false);
  return (
    <aside class="work">
      <Show when={!mobile}>
        <WorkspaceDivider onDrag={setResizing} />
      </Show>
      <Show when={drawer() !== "artifact"}>
        <div class="row tabs">
          <For
            each={
              mobile
                ? [["files", "文件"]]
                : !pid()
                  ? []
                  : [
                      ["files", "文件"],
                      ["git", "Git"],
                    ]
            }
          >
            {([id, name]) => (
              <button
                classList={{ active: drawer() === id }}
                onClick={async () => {
                  if (drawer() !== id && (await leaveFile())) setDrawer(id);
                }}
              >
                {name}
              </button>
            )}
          </For>
          <Show when={hasBrowser}>
            <button
              classList={{ active: drawer() === "browser" }}
              onClick={async () => {
                if (drawer() !== "browser" && (await leaveFile()))
                  setDrawer("browser");
              }}
            >
              网页
            </button>
          </Show>

          <span class="spacer" />
          <button
            title="关闭工作区面板"
            aria-label="关闭工作区面板"
            onClick={async () => {
              if (await leaveFile()) setDrawer("");
            }}
          >
            <X />
          </button>
        </div>
      </Show>
      <Show when={drawer() === "artifact"}>
        <ArtifactPane />
      </Show>
      <Show when={drawer() === "files"}>
        <Files />
      </Show>
      <Show when={drawer() === "git"}>
        <GitPane />
      </Show>
      <Show when={drawer() === "browser" && hasBrowser}>
        <Browser resizing={resizing()} />
      </Show>
    </aside>
  );
}
