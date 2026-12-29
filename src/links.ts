import { address, hasBrowser, openBrowser } from "./browserState";
import { attempt, project, showWrittenFile, type Project } from "./state";
import "./links.css";

// Only the current project's file pane may consume local links. All IO still
// goes through its existing project-scoped list/read commands.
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
    /\.(zip|7z|rar|tar|gz|bz2|xz|exe|msi|dll|bin|pdf|png|jpe?g|webp|gif|ico|mp[34]|wav|mov|avi|woff2?|ttf|docx?|xlsx?|pptx?)$/i.test(
      name,
    );
  const relative = parts.join("/");
  const full = root + "/" + relative;
  return {
    relative,
    full: windows ? full.replaceAll("/", "\\") : full,
    icon:
      directory || reveal
        ? "folder"
        : /\.[jt]sx$/i.test(name)
          ? "atom"
          : /\.ts$/i.test(name)
            ? "ts"
            : /\.css$/i.test(name)
              ? "css"
              : /\.html?$/i.test(name)
                ? "html"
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

function activate(el: HTMLElement, text: string, open: () => void) {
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
  el.onpointerenter = el.onfocus = () => tooltip(el, text);
  el.onpointerleave = el.onblur = () => dismiss?.();
  el.onclick = () => {
    dismiss?.();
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
  activate(el, file.full, () => showWrittenFile(id, file.target));
}

export function bindWrittenFile(button: HTMLButtonElement, path: string) {
  const owner = project();
  if (owner) bindLocal(button, owner, path, true);
  if (!button.dataset.path) button.disabled = true;
}

export function prepareLinks(root: DocumentFragment) {
  const owner = project();
  for (const el of root.querySelectorAll<HTMLElement>("span[data-source]")) {
    const source = el.dataset.source!;
    delete el.dataset.source;
    if (!source || el.closest("pre, .dh-link")) continue;
    if (/^https?:\/\//i.test(source)) {
      try {
        const url = address(source);
        if (!hasBrowser) {
          if (el.textContent !== source) el.append(" (" + source + ")");
          continue;
        }
        el.classList.add("web-source");
        el.dataset.web = url;
        if (/^(www\.)?github\.com$/i.test(new URL(url).hostname))
          el.dataset.icon = "github";
        activate(el, url, () => attempt(openBrowser(url, true)));
      } catch {
        // Invalid or privileged URLs stay as inert labels.
      }
    } else if (owner) bindLocal(el, owner, source);
  }
}
