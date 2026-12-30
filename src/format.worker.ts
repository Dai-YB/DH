import { Marked } from "marked";
import { highlight } from "./highlight";

import { formula, withinTableBudget } from "./markdownSyntax";

// Display literal HTML as text; never let model HTML initiate a fetch in the WebView.
const escape = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
let renderMath: typeof import("katex").renderToString | undefined;
let formulas = 0;
function mathMarkup(token: { raw: string; tex?: string; display?: boolean }) {
  const { tex, raw, display } = token;
  if (!renderMath || !tex || ++formulas > 48) return escape(raw);
  try {
    const html = renderMath(tex, {
      output: "mathml",
      displayMode: display,
      throwOnError: true,
      trust: false,
      strict: "error",
      maxExpand: 128,
      maxSize: 12,
    });
    // Leave no duplicated TeX annotation in selectable or accessible text.
    if (html.length <= 24000)
      return html
        .replace("<semantics>", "")
        .replace(/<annotation\b[\s\S]*?<\/semantics>/, "");
  } catch {
    // Unknown macros and unsupported syntax stay readable verbatim.
  }
  return escape(raw);
}
function linkMarkup(label: string, href: string) {
  if (!href || href.length > 4096) return label;
  const source = escape(href).replaceAll('"', "&quot;");
  return (
    '<span data-source="' + source + '">' + (label || escape(href)) + "</span>"
  );
}
const parser = new Marked({
  extensions: [
    {
      // Windows paths often arrive with unescaped spaces in model output.
      name: "spacedPath",
      level: "inline",
      tokenizer(src) {
        if (!src.startsWith("[")) return;
        const match = /^\[([^\]\r\n]{1,512})\]\(([^()\r\n<>"']{1,2048})\)/.exec(
          src,
        );
        if (match && match[2].includes(" ") && !/^https?:/i.test(match[2]))
          return {
            type: "spacedPath",
            raw: match[0],
            text: match[1],
            href: match[2],
          };
      },
      renderer: (token) => linkMarkup(escape(token.text), token.href),
    },
    {
      name: "mathBlock",
      level: "block",
      tokenizer: (src) => formula(src, true),
      renderer: mathMarkup,
    },
    {
      name: "mathInline",
      level: "inline",
      start: (src) => src.search(/\$|\\[\[(]/),
      tokenizer: (src) => formula(src, false),
      renderer: mathMarkup,
    },
  ],
  gfm: true,
  breaks: true,
  renderer: {
    checkbox: ({ checked }) =>
      checked
        ? '<span class="task-check done">☑</span> '
        : '<span class="task-check">☐</span> ',
    html: ({ text }) => escape(text),
    image: ({ text, href }) => escape(text || href),
    link({ tokens, href }) {
      return linkMarkup(this.parser.parseInline(tokens), href);
    },
  },
});

async function markdown(text: string) {
  formulas = 0;
  if (!withinTableBudget(text)) return;
  if (
    !renderMath &&
    (/\\[\[(]/.test(text) || text.indexOf("$") !== text.lastIndexOf("$"))
  )
    renderMath = (await import("katex")).renderToString;
  return parser.parse(text, { async: false });
}

self.onmessage = async ({
  data,
}: MessageEvent<{ text: string; language?: string }>) => {
  try {
    const html = data.language
      ? highlight(data.text, data.language)
      : await markdown(data.text);
    // DOMPurify and insertion happen in the main document. Limit both their
    // input and the number of nodes a single reply can create.
    if (
      html &&
      html.length <= 400_000 &&
      html.split("<", 4001).length <= 4000
    ) {
      self.postMessage(html);
      return;
    }
  } catch {
    // Keep the verbatim text already rendered by the client.
  }
  self.postMessage(null);
};

self.postMessage({ ready: true });
