import { address, hasBrowser, openBrowser } from "./browserState";
import {
  api,
  attempt,
  sid,
  project,
  showWrittenFile,
  type Item,
  type Project,
} from "./state";
import { showFileMenu, type FileTarget } from "./FileMenu";
import {
  canReveal,
  rasterImage,
  artifact,
  openPreview,
  previewable,
} from "./artifacts";
import { deliveredTarget, localPreviewLabel } from "./artifactLinks";
import "./links.css";

// Keep local links within their owning project. Rust rechecks access on every action.
function resolveFile(owner: Project, source: string, written: boolean) {
  const root = owner.path
    .replaceAll("\\", "/")
    .replace(/^\/\/\?\//, "")
    .replace(/\/+$/, "");
  const windows = /^[a-z]:/i.test(root);
  let path = source;
  if (!written) {
    try {
      path = decodeURIComponent(source.trim());
    } catch {
      return;
    }
    path = path.replace(/^file:\/\/\//i, "/");
  }
  path = path.replaceAll("\\", "/");
  if (windows) path = path.replace(/^\/(?=[a-z]:\/)/i, "");
  if (
    path.startsWith("//") ||
    /^(?:javascript|data|vbscript|file|mailto|shell|https?):/i.test(path) ||
    /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(path)
  )
    return;
  const location =
    !written && /(?:#L|:)([1-9]\d{0,7})(?:[:C]([1-9]\d{0,6}))?$/.exec(path);
  if (location) path = path.slice(0, location.index);
  if (path.startsWith("/") || /^[a-z]:\//i.test(path)) {
    const key = windows ? path.toLowerCase() : path;
    const base = windows ? root.toLowerCase() : root;
    if (key !== base && !key.startsWith(base + "/")) return;
    path = path.slice(root.length + 1);
  }
  const parts = path.split("/").filter((part) => part && part !== ".");
  if (
    parts.some(
      (part) =>
        part === ".." ||
        /[:?*<>|"#]/.test(part) ||
        (windows &&
          (/[. ]$/.test(part) ||
            /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part))),
    )
  )
    return;
  const name = parts.at(-1) || "";
  const directory =
    !written &&
    (!name ||
      path.endsWith("/") ||
      (!name.includes(".") &&
        !/^(readme|license|makefile|dockerfile|procfile|changelog|authors|notice)$/i.test(
          name,
        )));
  const reveal =
    !directory &&
    /\.(zip|7z|rar|tar|gz|bz2|xz|exe|msi|dll|bin|pdf|bmp|png|jpe?g|webp|gif|ico|mp[34]|wav|mov|avi|woff2?|ttf|docx?|xlsx?|pptx?)$/i.test(
      name,
    );
  const relative = parts.join("/");
  const full = root + "/" + relative;
  return {
    relative,
    full: windows ? full.replaceAll("/", "\\") : full,
    directory,
    reveal,
    icon: rasterImage(name)
      ? "image"
      : directory || /\.(zip|7z|rar|tar|gz|bz2|xz)$/i.test(name)
        ? "folder"
        : /\.[jt]sx$/i.test(name)
          ? "atom"
          : /\.ts$/i.test(name)
            ? "ts"
            : /\.css$/i.test(name)
              ? "css"
              : /\.html?$/i.test(name)
                ? "html"
                : /\.svg$/i.test(name)
                  ? "svg"
                  : "file",
    target: {
      path: reveal ? parts.slice(0, -1).join("/") : relative,
      directory: directory || reveal,
      line: location ? Number(location[1]) : undefined,
      column: location && location[2] ? Number(location[2]) : undefined,
    },
  };
}

let dismiss: (() => void) | undefined;
function tooltip(el: HTMLElement, text: string) {
  dismiss?.();
  const tip = document.createElement("div");
  tip.className = "link-tooltip";
  tip.setAttribute("role", "tooltip");
  tip.textContent = text;
  (el.closest("dialog[open]") || document.body).append(tip);
  const r = el.getBoundingClientRect();
  const x = r.left + (r.width - tip.offsetWidth) / 2;
  const y = r.top - tip.offsetHeight - 7;
  tip.style.left =
    Math.max(8, Math.min(x, innerWidth - tip.offsetWidth - 8)) + "px";
  tip.style.top =
    Math.max(
      8,
      y >= 8 ? y : Math.min(innerHeight - tip.offsetHeight - 8, r.bottom + 7),
    ) + "px";
  const watcher = new MutationObserver(() => {
    if (!el.isConnected) close();
  });
  const close = () => {
    watcher.disconnect();
    tip.remove();
    window.removeEventListener("scroll", close, true);
    window.removeEventListener("resize", close);
    window.removeEventListener("keydown", escape);
    dismiss = undefined;
  };
  const escape = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  watcher.observe(document.body, { childList: true, subtree: true });
  window.addEventListener("scroll", close, true);
  window.addEventListener("resize", close);
  window.addEventListener("keydown", escape);
  dismiss = close;
}

function activate(
  el: HTMLElement,
  text: string,
  open: () => void,
  file?: {
    target: FileTarget;
    name: string;
    binary?: boolean;
    image?: boolean;
  },
) {
  el.classList.add("dh-link");
  el.setAttribute("aria-description", text);
  if (!(el instanceof HTMLButtonElement)) {
    el.tabIndex = 0;
    el.setAttribute("role", "link");
    el.onkeydown = (e) => {
      if (e.key === "Enter" && !e.repeat) {
        e.preventDefault();
        el.click();
      }
    };
  }
  let revision = 0;
  const hide = () => {
    revision++;
    dismiss?.();
  };
  el.onpointerenter = el.onfocus = async () => {
    if (document.querySelector(".file-menu")) return;
    const current = ++revision;
    const target = file?.target;
    if (!target || !("message" in target)) return tooltip(el, text);
    const location = await api<string>("output_location", {
      ...target,
      action: "path",
    }).catch(() => text);
    if (current === revision && el.isConnected && sid() === target.sid)
      tooltip(el, location);
  };
  el.onpointerleave = el.onblur = hide;
  if (file) {
    el.setAttribute("aria-keyshortcuts", "Shift+F10");
    const menu = (e: MouseEvent | KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      hide();
      const rect = el.getBoundingClientRect();
      const pointer = e instanceof MouseEvent && (e.clientX || e.clientY);
      showFileMenu(
        el,
        pointer ? e.clientX : rect.left,
        pointer ? e.clientY : rect.bottom,
        { ...file, open },
      );
    };
    el.oncontextmenu = menu;
    el.addEventListener("keydown", (e) => {
      if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) menu(e);
    });
  }
  el.onclick = () => {
    hide();
    open();
  };
}

function bindLocal(
  el: HTMLElement,
  owner: Project,
  path: string,
  written = false,
) {
  const file = resolveFile(owner, path, written);
  if (!file) return;
  const id = owner.id;
  el.classList.add("project-source");
  el.dataset.path = file.relative;
  el.dataset.icon = file.icon;
  const target = { project: id, path: file.relative };
  const local = canReveal() && !file.directory;
  const image = local && rasterImage(file.relative);
  activate(
    el,
    file.full,
    () => {
      if (
        image ||
        (previewable(file.relative) &&
          !file.target.line &&
          !file.target.directory)
      )
        attempt(openPreview(file.relative, id));
      else if (local && file.reveal)
        attempt(api("output_location", { ...target, action: "reveal" }));
      else showWrittenFile(id, file.target);
    },
    local
      ? { target, name: file.relative, binary: file.reveal, image }
      : undefined,
  );
}

export function bindWrittenFile(button: HTMLButtonElement, path: string) {
  const owner = project();
  if (owner) bindLocal(button, owner, path, true);
  if (!button.dataset.path) button.disabled = true;
}

export function bindArtifact(el: HTMLElement, item: Item) {
  const a = artifact(item);
  if (!a) return;
  const path = a.path!,
    owner = sid(),
    id = item.id;
  el.classList.add("artifact-source-link");
  el.dataset.icon = /\.svg$/i.test(path)
    ? "svg"
    : /\.html?$/i.test(path)
      ? "html"
      : "file";
  el.dataset.message = String(id);
  activate(
    el,
    path,
    () => {
      if (sid() === owner && artifact(item)) attempt(openPreview(path, "", id));
    },
    canReveal()
      ? { name: path, target: { sid: owner, message: id } }
      : undefined,
  );
}

function bindWeb(el: HTMLElement, source: string) {
  try {
    const url = address(source);
    if (!hasBrowser) {
      if (el.textContent !== source) el.append(" (" + source + ")");
      return;
    }
    el.classList.add("web-source");
    el.dataset.web = url;
    if (/^(www\.)?github\.com$/i.test(new URL(url).hostname))
      el.dataset.icon = "github";
    activate(el, url, () => attempt(openBrowser(url, true)));
  } catch {
    // Invalid or privileged URLs stay as inert labels.
  }
}

// Treat command output as plain text. Never parse terminal output as HTML or
// Markdown. Keep the displayed bytes intact, including surrounding quotes.
function* outputTargets(text: string) {
  const token =
    /"([^"\r\n]{1,4096})"|'([^'\r\n]{1,4096})'|(?:^|[\s(=【<：])(https?:\/\/[^\s<>"'，。；）】]+|[^\s"'<>|【】，。：=]+)/gi;
  let remaining = 64;
  for (const match of text.slice(0, 65536).matchAll(token)) {
    const value = match[1] ?? match[2] ?? match[3];
    const source = value.replace(/[.,;:!?\])]+$/, "");
    const web = /^https?:\/\//i.test(source);
    if (
      source.length > 4096 ||
      (web && /\s/.test(source)) ||
      (!web &&
        !/\.(?:html?|svg|md|txt|log|csv|json|ya?ml|zip|7z|gz|exe|msi|pdf|docx?|xlsx?|pptx?|png|jpe?g|webp|gif|mp4|[jt]sx?|css|py|rs)$/i.test(
          source,
        ))
    )
      continue;
    yield { source, web, index: match.index! + match[0].indexOf(value) };
    if (!--remaining) break;
  }
}

export function commandOutput(text: string, projectId?: string) {
  const owner = project();
  const nodes: (string | HTMLElement)[] = [];
  let offset = 0;
  for (const { source, web, index } of outputTargets(text)) {
    const el = document.createElement("span");
    el.textContent = source;
    if (web) bindWeb(el, source);
    else if (owner && owner.id === projectId)
      bindLocal(el, owner, source, true);
    if (!el.classList.contains("dh-link")) continue;
    nodes.push(text.slice(offset, index), el);
    offset = index + source.length;
  }
  nodes.push(text.slice(offset));
  return nodes;
}

function bindDelivered(el: HTMLElement, item: Item, owner?: Project) {
  const path = item.activity!.path!;
  if (owner) bindLocal(el, owner, path, true);
  else bindArtifact(el, item);
  if (!el.classList.contains("dh-link")) return;
  // Old transcripts may call a local preview a download. Only adjust the
  // visible caption on confirmed local documents, never external links.
  const label = el.textContent || "";
  const caption = localPreviewLabel(label);
  if (caption !== label && label !== path) el.textContent = caption;
}

// Only link names produced by a successful tool in this chat. Never search
// the filesystem or resolve a model-supplied filename into a private path.
function linkNames(
  root: DocumentFragment,
  files: Map<string, Item>,
  owner?: Project,
) {
  if (!files.size) return;
  const names = [...files.keys()]
    .slice(-24)
    .sort((a, b) => b.length - a.length);
  const match = new RegExp(
    "(?<![a-zA-Z0-9_./\\\\-])(?:(?:sandbox:/{1,3}|/)mnt/data/|\\./)?(" +
      names
        .map((name) => name.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&"))
        .join("|") +
      ")(?![a-zA-Z0-9_/-]|\\.[a-zA-Z])",
    "g",
  );
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!node.parentElement?.closest("pre,math,.dh-link,[data-source]"))
      nodes.push(node);
  }
  let count = 0;
  for (const node of nodes) {
    const text = node.data;
    let offset = 0;
    for (const hit of text.matchAll(match)) {
      const item = files.get(hit[1])!;
      const span = document.createElement("span");
      span.textContent = hit[0];
      if (owner) bindLocal(span, owner, item.activity!.path!, true);
      else bindArtifact(span, item);
      node.before(text.slice(offset, hit.index), span);
      offset = hit.index! + hit[0].length;
      if (++count >= 96) break;
    }
    if (offset) node.data = text.slice(offset);
    if (count >= 96) return;
  }
}

export function prepareLinks(root: DocumentFragment, turn?: Item[]) {
  const owner = project();
  const files = new Map<string, Item>();
  const aliases = new Map<string, Item | null>();
  for (const item of turn ?? []) {
    const a = item.activity;
    if (
      owner &&
      a?.ok &&
      a.project === owner.id &&
      (a.name === "shell" || a.name === "git")
    ) {
      for (const { source, web } of outputTargets(item.body)) {
        if (!web && resolveFile(owner, source, true))
          files.set(source, { ...item, activity: { ...a, path: source } });
      }
    }
    if (!a?.path || !a.ok) continue;
    if (artifact(item)) files.set(a.path, item);
    else if (
      owner &&
      (a.name === "write_file" || a.name === "edit_file") &&
      a.project === owner.id
    ) {
      const path = a.path.replaceAll("\\", "/");
      files.set(path, item);
      const name = path.split("/").pop();
      if (name && name !== path) {
        const previous = aliases.get(name);
        aliases.set(
          name,
          previous === undefined || previous?.activity?.path === a.path
            ? item
            : null,
        );
      }
    }
  }
  for (const [name, item] of aliases)
    if (item && !files.has(name)) files.set(name, item);
  for (const code of root.querySelectorAll("code")) {
    if (code.closest("pre,[data-source]")) continue;
    const raw = code.textContent || "";
    const delivered = deliveredTarget(raw, files);
    if (delivered) {
      const span = document.createElement("span");
      span.textContent = raw;
      if (owner) bindLocal(span, owner, delivered.activity!.path!, true);
      else bindArtifact(span, delivered);
      if (span.classList.contains("dh-link")) code.replaceWith(span);
    } else if (/^https?:\/\/\S+$/i.test(raw) && raw.length <= 4096) {
      const span = document.createElement("span");
      span.textContent = raw;
      bindWeb(span, raw);
      if (span.dataset.web) code.replaceWith(span);
    }
  }
  linkNames(root, files, owner);
  for (const el of root.querySelectorAll<HTMLElement>("span[data-source]")) {
    const source = el.dataset.source!;
    delete el.dataset.source;
    if (!source || el.closest("pre, .dh-link")) continue;
    if (/^https?:\/\//i.test(source)) bindWeb(el, source);
    else {
      const delivered =
        owner && /#L\d+/.test(source)
          ? undefined
          : deliveredTarget(source, files);
      if (delivered) bindDelivered(el, delivered, owner);
      else if (owner) bindLocal(el, owner, source);
    }
  }
}
