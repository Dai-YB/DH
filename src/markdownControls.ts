import { tr } from "./locale";
import { attempt, copyText } from "./state";

const paths = {
  code: "m6 7-4 5 4 5m12-10 4 5-4 5M14 6l-4 12",
  copy: "M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2ZM15 5q0-3-3-3H5Q2 2 2 5v7q0 3 3 3",
  wrap: "M3 6h15M3 12h14a3 3 0 0 1 0 6h-6m3-3-3 3 3 3M3 18h3",
  expand: "M14 4h6v6m0-6-7 7m-3 9H4v-6m0 6 7-7",
  close: "M5 5l14 14M19 5 5 19",
};
function icon(key: keyof typeof paths) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", paths[key]);
  svg.append(path);
  return svg;
}
function button(key: keyof typeof paths, label: string, fn: () => void) {
  const el = document.createElement("button");
  el.type = "button";
  el.title = tr(label);
  el.setAttribute("aria-label", el.title);
  el.append(icon(key));
  el.onclick = fn;
  return el;
}
const names: Record<string, string> = {
  ts: "TypeScript",
  typescript: "TypeScript",
  js: "JavaScript",
  javascript: "JavaScript",
  python: "Python",
  py: "Python",
  cpp: "C++",
  csharp: "C#",
  cs: "C#",
  c: "C",
  html: "HTML",
  xml: "XML",
  css: "CSS",
  sql: "SQL",
  json: "JSON",
  java: "Java",
  rust: "Rust",
  go: "Go",
  yaml: "YAML",
  yml: "YAML",
  powershell: "PowerShell",
  ps1: "PowerShell",
  bash: "Bash",
  diff: "Diff",
  sh: "Shell",
  jsx: "JSX",
  tsx: "TSX",
};
export function codeFrame(
  pre: HTMLElement,
  language: string,
  source: string,
  clipped: boolean,
  wrap: boolean,
) {
  const frame = document.createElement("div"),
    bar = document.createElement("div"),
    label = document.createElement("span");
  frame.className = "code-frame";
  bar.className = "code-bar";
  if (language)
    label.append(
      icon("code"),
      Object.hasOwn(names, language) ? names[language] : language,
    );
  const toggle = button("wrap", "自动换行", () => setWrap(!wrap));
  function setWrap(value: boolean) {
    wrap = value;
    frame.style.setProperty("--code-wrap", value ? "pre-wrap" : "pre");
    toggle.setAttribute("aria-pressed", String(value));
  }
  setWrap(wrap);
  bar.append(
    label,
    toggle,
    button("copy", clipped ? "复制可见代码" : "复制代码", () =>
      attempt(copyText(source.replace(/\n$/, ""))),
    ),
  );
  pre.replaceWith(frame);
  frame.append(bar, pre);
}

// Keep the original table (including its link handlers) when entering the modal.
export function tableFrame(
  table: HTMLTableElement,
  streaming: boolean,
  cancels: (() => void)[],
) {
  const frame = document.createElement("div"),
    scroll = document.createElement("div");
  frame.className = "table-frame";
  scroll.className = "table-scroll";
  table.replaceWith(frame);
  frame.append(scroll);
  scroll.append(table);
  if (streaming) return;
  function copy() {
    const rows = Array.from(table.rows, (row) =>
      Array.from(row.cells, (c) => c.innerText.replace(/[\r\n\t]+/g, " ")).join(
        "\t",
      ),
    );
    attempt(copyText(rows.join("\n")));
  }
  let dialog: HTMLDialogElement | undefined;
  function dismiss() {
    if (!dialog) return;
    const d = dialog;
    dialog = undefined;
    d.onclose = null;
    d.close();
    frame.prepend(scroll);
    d.remove();
  }
  cancels.push(dismiss);
  const tools = document.createElement("div");
  tools.className = "table-tools";
  tools.append(
    button("copy", "复制表格", copy),
    button("expand", "展开表格", () => {
      if (dialog) return;
      dialog = document.createElement("dialog");
      dialog.className = "markdown table-dialog";
      dialog.setAttribute("aria-label", tr("展开表格"));
      dialog.onclose = dismiss;
      dialog.onclick = (e) => {
        if (e.target === dialog) dismiss();
      };
      const header = document.createElement("div");
      header.className = "table-tools";
      header.append(
        button("copy", "复制表格", copy),
        button("close", "关闭表格", dismiss),
      );
      dialog.append(header, scroll);
      document.body.append(dialog);
      dialog.showModal();
    }),
  );
  frame.append(tools);
}
