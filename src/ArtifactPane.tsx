import {
  createResource,
  createSignal,
  onCleanup,
  Show,
  For,
  createEffect,
} from "solid-js";
import DOMPurify from "dompurify";
import {
  CodeXml,
  Copy,
  ClipboardCopy,
  FolderOpen,
  Eye,
  File,
  Image as ImageIcon,
  Plus,
  X,
  Maximize,
  Minimize,
  PanelRight,
  GitBranch,
  ChevronDown,
  Globe,
} from "lucide-solid";
import { tr } from "./locale";
import {
  artifact,
  closePreview,
  previewTabs,
  setPreview,
  openPreview,
  samePreview,
  onThisComputer,
  canReveal,
  rasterImage,
  locateOutput,
  preview,
  previewable,
} from "./artifacts";
import {
  api,
  attempt,
  copyText,
  pid,
  sid,
  showWrittenFile,
  setDrawer,
  page,
  project,
} from "./state";
import "./artifactPane.css";
import { ActionMenu } from "./ActionMenu";
import { showFileMenu } from "./FileMenu";
import { hasBrowser } from "./browserState";

// Parse in an inert template, then serialize a sanitized subset into an opaque
// sandbox. Never navigate the privileged app or load the file via file://.
function previewDocument(text: string) {
  const source = document.createElement("template");
  source.innerHTML = text;
  const clean = DOMPurify.sanitize(source.content, {
    RETURN_DOM_FRAGMENT: true,
    USE_PROFILES: { html: true, svg: true, svgFilters: true },
    ADD_TAGS: ["animate", "animatetransform", "animatemotion", "mpath"],
    // Preserve SMIL interpolation only on animation elements. The target
    // attribute is restricted to graphics properties after sanitization.
    ADD_ATTR: (attr, tag) =>
      /^animate(?:transform|motion)?$/i.test(tag) &&
      /^(?:from|to|by|values|keytimes|keysplines|keypoints|calcmode|additive|accumulate|path|rotate)$/i.test(
        attr,
      ),
    FORBID_TAGS: [
      "script",
      "meta",
      "base",
      "link",
      "iframe",
      "object",
      "embed",
      "foreignobject",
      "form",
      "input",
      "textarea",
      "select",
      "area",
      "video",
      "audio",
      "source",
      "track",
      "template",
      "set",
    ],
    FORBID_ATTR: [
      "srcdoc",
      "srcset",
      "poster",
      "action",
      "formaction",
      "target",
      "ping",
      "attributionsrc",
      "background",
      "autofocus",
      "autoplay",
      "download",
    ],
  });
  if (!clean) return "";
  for (const el of clean.querySelectorAll("*")) {
    for (const attr of ["href", "xlink:href", "src"]) {
      const url = el.getAttribute(attr);
      if (url == null) continue;
      if (
        (el.localName === "use" || el.localName === "mpath") &&
        /^#[\w.-]+$/.test(url)
      )
        continue;
      if (
        (el.localName === "img" || el.localName === "image") &&
        /^data:image\/(?:png|jpeg|gif|webp|avif);base64,/i.test(url)
      )
        continue;
      el.removeAttribute(attr);
    }
    if (/^animate/i.test(el.localName)) {
      const name = el.getAttribute("attributeName") || "";
      if (
        !/^(?:x[12]?|y[12]?|c[xy]|r[xy]?|d|points|transform|opacity|fill|stroke|stroke-width|stroke-dashoffset|width|height|offset|viewBox)$/i.test(
          name,
        ) &&
        !(el.localName === "animateMotion" && !name)
      )
        el.remove();
    }
  }
  source.content.replaceChildren(clean);
  return (
    '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'; form-action \'none\'; style-src \'unsafe-inline\'; img-src data:"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0}body>svg{display:block;max-width:100%;height:auto}</style><body>' +
    source.innerHTML
  );
}

// Let Edge lay out the sandbox first. Navigating a freshly detached frame
// can leave its SVG timeline throttled even after the pane becomes visible.
function renderPreview(frame: HTMLIFrameElement, text: string) {
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting || !frame.isConnected) return;
    observer.disconnect();
    frame.srcdoc = previewDocument(text);
  });
  observer.observe(frame);
  onCleanup(() => observer.disconnect());
}

type Target = NonNullable<ReturnType<typeof preview>>;
const fileName = (path: string) => path.split(/[\\/]/).pop() || path;
function TabStrip(p: { file: Target }) {
  const [expanded, setExpanded] = createSignal(false);
  let row!: HTMLDivElement;
  createEffect(() => {
    const file = p.file;
    queueMicrotask(() => {
      if (preview() === file)
        row
          .querySelector(".selected")
          ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  });
  const outputs = () =>
    page.items
      .filter((item) => {
        const a = item.activity;
        return (
          artifact(item) ||
          (a?.ok &&
            pid() &&
            a.project === pid() &&
            a.path &&
            ["write_file", "edit_file"].includes(a.name || "") &&
            (previewable(a.path) || rasterImage(a.path)))
        );
      })
      .slice(-8)
      .reverse();
  return (
    <div class="row preview-tabs" classList={{ expanded: expanded() }}>
      <div class="preview-files" ref={row}>
        <For
          each={previewTabs().filter(
            (t) => t.sid === sid() && t.project === pid(),
          )}
        >
          {(file) => (
            <div
              class="artifact-tab"
              classList={{ selected: samePreview(file, p.file) }}
            >
              <button
                title={file.path}
                aria-pressed={samePreview(file, p.file)}
                onClick={() => setPreview(file)}
              >
                {rasterImage(file.path) ? (
                  <ImageIcon />
                ) : previewable(file.path) ? (
                  <Globe />
                ) : (
                  <File />
                )}
                <span class="ellipsis">{fileName(file.path)}</span>
              </button>
              <button
                aria-label={"关闭预览 " + fileName(file.path)}
                onClick={() => closePreview(file)}
              >
                <X />
              </button>
            </div>
          )}
        </For>
      </div>
      <ActionMenu label="打开其他文件" icon={<Plus />}>
        <For each={outputs()}>
          {(item) => (
            <button
              onClick={() =>
                attempt(
                  openPreview(
                    item.activity!.path!,
                    pid(),
                    artifact(item) ? item.id : undefined,
                  ),
                )
              }
            >
              <File />
              <span class="ellipsis">{fileName(item.activity!.path!)}</span>
            </button>
          )}
        </For>
        <Show when={pid()}>
          <button onClick={() => setDrawer("files")}>
            <FolderOpen />
            项目文件
          </button>
        </Show>
        <Show when={hasBrowser}>
          <button onClick={() => setDrawer("browser")}>
            <Globe />
            网页
          </button>
        </Show>
        <Show when={!pid() && !hasBrowser && !outputs().length}>
          <button disabled>暂无其他文件</button>
        </Show>
      </ActionMenu>
      <span class="spacer" />
      <button
        aria-label={expanded() ? "还原预览" : "放大预览"}
        title={expanded() ? "还原预览" : "放大预览"}
        onClick={() => setExpanded(!expanded())}
      >
        {expanded() ? <Minimize /> : <Maximize />}
      </button>
      <button
        title="关闭工作区面板"
        aria-label="关闭工作区面板"
        onClick={() => setDrawer("")}
      >
        <PanelRight />
      </button>
    </div>
  );
}
function DocumentView(p: { file: Target }) {
  const file = p.file,
    name = fileName(file.path),
    image = !file.message && canReveal() && rasterImage(name),
    visual = image || previewable(name);
  const [source, setSource] = createSignal(!visual || !!file.source);

  const args = { sid: file.sid, message: file.message };
  const [content] = createResource(async () => {
    try {
      const text = image
        ? await api<string>("output_location", {
            project: file.project,
            path: file.path,
            action: "image",
          })
        : file.message
          ? await api<string>("artifact_read", args)
          : await api<string | null>("read", {
              project: file.project,
              path: file.path,
            });
      if (text == null) throw Error("文件已移除");
      return { text };
    } catch (e) {
      return { error: String(e) };
    }
  });
  const parent =
    file.path.split(/[\\/]/).at(-2) || project()?.name || "本机产出";
  const target = file.message
    ? { sid: file.sid, message: file.message }
    : { project: file.project, path: file.path };
  const copyPath = () => attempt(locateOutput(file.path, file.message));
  const reveal = () => attempt(locateOutput(file.path, file.message, true));
  const openMenu = (el: HTMLButtonElement) => {
    const rect = el.getBoundingClientRect();
    showFileMenu(el, rect.left, rect.bottom + 4, {
      target,
      name,
      image,
      binary: image,
      open: () => setSource(false),
    });
  };
  return (
    <>
      <div class="row artifact-bar">
        <div class="preview-path" title={file.path}>
          <span class="ellipsis">{parent}</span>
          <span>/</span>
          <strong class="ellipsis">{name}</strong>
        </div>
        <span class="spacer" />
        <Show when={content()?.text != null}>
          <Show when={onThisComputer()}>
            <button title="复制路径" aria-label="复制路径" onClick={copyPath}>
              <Copy />
            </button>
          </Show>
          <Show when={!image}>
            <Show when={visual}>
              <button
                onClick={() => setSource(!source())}
                title={source() ? "预览" : "源码"}
                aria-label={source() ? "预览" : "源码"}
              >
                {source() ? <Eye /> : <CodeXml />}
              </button>
            </Show>
            <Show when={!file.message}>
              <button
                title="在项目中编辑"
                aria-label="在项目中编辑"
                onClick={() =>
                  showWrittenFile(file.project, { path: file.path })
                }
              >
                <File />
              </button>
            </Show>
          </Show>
          <Show when={pid()}>
            <button
              title="查看 Git 变更"
              aria-label="查看 Git 变更"
              onClick={() => setDrawer("git")}
            >
              <GitBranch />
            </button>
          </Show>
          <Show when={canReveal()}>
            <div class="preview-open">
              <button
                title={tr("在文件夹中显示")}
                aria-label={tr("在文件夹中显示")}
                onClick={reveal}
              >
                <FolderOpen />
                <span>打开</span>
              </button>
              <button
                title="更多打开方式"
                aria-label="更多打开方式"
                onClick={(e) => openMenu(e.currentTarget)}
              >
                <ChevronDown />
              </button>
            </div>
          </Show>
          <Show when={!image}>
            <button
              title="复制文件内容"
              aria-label="复制文件内容"
              onClick={() => attempt(copyText(content()!.text!))}
            >
              <ClipboardCopy />
            </button>
          </Show>
        </Show>
      </div>
      <Show when={content()} fallback={<p>正在读取文件…</p>}>
        {(result) => (
          <Show
            when={result().text != null}
            fallback={<p class="danger">{result().error}</p>}
          >
            <Show
              when={!source()}
              fallback={<pre class="artifact-source">{result().text}</pre>}
            >
              <Show
                when={!image}
                fallback={
                  <img
                    class="artifact-image"
                    alt={name}
                    src={image ? result().text : undefined}
                  />
                }
              >
                <iframe
                  class="artifact-preview"
                  sandbox=""
                  referrerpolicy="no-referrer"
                  title={"安全预览 " + name}
                  ref={(frame) => renderPreview(frame, result().text!)}
                />
              </Show>
            </Show>
          </Show>
        )}
      </Show>
    </>
  );
}
export function ArtifactPane() {
  const target = () => {
    const file = preview();
    return file && file.sid === sid() && file.project === pid()
      ? file
      : undefined;
  };
  return (
    <Show when={target()}>
      {(current) => (
        <>
          <TabStrip file={current()} />
          <Show when={current()} keyed>
            {(file) => <DocumentView file={file} />}
          </Show>
        </>
      )}
    </Show>
  );
}
