import { createResource, createSignal, onCleanup, Show } from "solid-js";
import DOMPurify from "dompurify";
import { CodeXml, Copy, Download, Eye, File } from "lucide-solid";
import { preview, previewable } from "./artifacts";
import {
  api,
  attempt,
  copyText,
  notify,
  pid,
  sid,
  showWrittenFile,
} from "./state";
import "./artifactPane.css";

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
function DocumentView(p: { file: Target }) {
  const file = p.file,
    name = file.path.split("/").pop()!,
    visual = previewable(name);
  const [source, setSource] = createSignal(!visual || !!file.source),
    [saving, setSaving] = createSignal(false);
  const args = { sid: file.sid, message: file.message };
  const [content] = createResource(async () => {
    try {
      const text = file.message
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
  async function saveAs() {
    if (saving() || file.sid !== sid()) return;
    setSaving(true);
    try {
      const saved = await api<boolean>("artifact_export", args);
      if (saved && file.sid === sid()) notify("已另存为新文件");
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <div class="row artifact-bar">
        <strong class="ellipsis spacer" title={file.path}>
          {name}
        </strong>
        <Show when={content()?.text != null}>
          <Show when={visual}>
            <button
              onClick={() => setSource(!source())}
              title={source() ? "预览" : "源码"}
              aria-label={source() ? "预览" : "源码"}
            >
              {source() ? <Eye /> : <CodeXml />}
            </button>
          </Show>
          <button
            title="复制文件内容"
            aria-label="复制文件内容"
            onClick={() => attempt(copyText(content()!.text!))}
          >
            <Copy />
          </button>
          <Show
            when={file.message}
            fallback={
              <button
                title="在项目中编辑"
                aria-label="在项目中编辑"
                onClick={() =>
                  showWrittenFile(file.project, { path: file.path })
                }
              >
                <File />
              </button>
            }
          >
            <button disabled={saving()} onClick={() => attempt(saveAs())}>
              <Download />
              另存为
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
              <iframe
                class="artifact-preview"
                sandbox=""
                referrerpolicy="no-referrer"
                title={"安全预览 " + name}
                ref={(frame) => renderPreview(frame, result().text!)}
              />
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
    <Show when={target()} keyed>
      {(file) => <DocumentView file={file} />}
    </Show>
  );
}
