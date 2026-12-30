import { createEffect, onCleanup } from "solid-js";
import { format } from "./format";
import { tableFrame, codeFrame } from "./markdownControls";
import DOMPurify from "dompurify";
import { cfg } from "./state";
import type { Item } from "./state";
import { prepareLinks } from "./links";

const allowed = [
  "p",
  "b",
  "strong",
  "i",
  "em",
  "s",
  "pre",
  "code",
  "hr",
  "blockquote",
  "ol",
  "ul",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "thead",
  "tbody",
  "tr",
  "td",
  "th",
  "br",
  "del",
  "kbd",
  "sup",
  "sub",
  "span",
  "math",
  "mrow",
  "mi",
  "mn",
  "mo",
  "ms",
  "mtext",
  "mspace",
  "mstyle",
  "mfrac",
  "msqrt",
  "mroot",
  "msub",
  "msup",
  "msubsup",
  "munder",
  "mover",
  "munderover",
  "mtable",
  "mtr",
  "mtd",
  "mpadded",
  "menclose",
  "mphantom",
];
function lines(code: HTMLElement, text: string) {
  if (text.length > 98000 || text.split("\n", 1002).length > 1001) return;
  const fragment = document.createDocumentFragment();
  for (const line of text.replace(/\n$/, "").split("\n")) {
    const span = document.createElement("span");
    span.className = "source-line";
    span.textContent = line + "\n";
    fragment.append(span);
  }
  code.replaceChildren(fragment);
}
export function Markdown(p: {
  text: string;
  clipped: boolean;
  turn?: Item[];
  onStreamRender?: (
    source: string,
    root: HTMLElement,
    clean: DocumentFragment,
  ) => void;
}) {
  let root!: HTMLDivElement;
  createEffect(() => {
    const text = p.text,
      numbers = cfg.prefs.line_numbers,
      wrap = cfg.prefs.wrap_code,
      clipped = p.clipped;
    const cancels: Array<() => void> = [];
    if (p.onStreamRender) {
      if (!text) {
        root.replaceChildren();
        return;
      }
      // Keep the last sanitized frame until the next frame is ready.
      onCleanup(format({ text, apply: render }));
      return;
    }
    root.classList.add("plain");
    // WebView accessibility can force layout even under content-visibility:auto.
    // Reserve space, but don't shape long paragraphs from every historical turn.
    const defer = text.length > 4096;
    root.style.minHeight = defer
      ? `${Math.min(160, Math.ceil(text.length / 96))}lh`
      : "";
    root.textContent = defer ? "" : text;
    if (!text) return;
    const visible = new IntersectionObserver(
      (entries) => {
        if (!root.isConnected || !entries.some((e) => e.isIntersecting)) return;
        visible.disconnect();
        if (defer) {
          root.style.minHeight = "";
          root.textContent = text;
        }
        if (text.length <= 98304) cancels.push(format({ text, apply: render }));
      },
      { rootMargin: "400px" },
    );
    visible.observe(root);
    onCleanup(() => {
      visible.disconnect();
      for (const cancel of cancels) cancel();
    });
    function render(html: string) {
      if (!root.isConnected) return;
      const clean = DOMPurify.sanitize(html, {
        ALLOWED_TAGS: allowed,
        ALLOWED_ATTR: [
          "class",
          "data-source",
          "start",
          "align",
          "display",
          "mathvariant",
          "stretchy",
          "displaystyle",
          "scriptlevel",
          "accent",
          "accentunder",
          "columnalign",
          "rowspacing",
          "columnspacing",
          "linethickness",
          "width",
          "lspace",
          "rspace",
        ],
        RETURN_DOM_FRAGMENT: true,
      });
      if (!clean) return;
      prepareLinks(clean, p.turn);
      root.classList.remove("plain");
      const codes = clean.querySelectorAll<HTMLElement>("pre > code");
      for (const table of clean.querySelectorAll("table"))
        tableFrame(table, !!p.onStreamRender, cancels);
      if (p.onStreamRender) {
        p.onStreamRender(text, root, clean);
        return;
      }
      if (!codes.length) {
        root.replaceChildren(clean);
        return;
      }
      const pending = new WeakMap<
        HTMLElement,
        { language: string; text: string }
      >();
      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const el = entry.target as HTMLElement;
            observer.unobserve(el);
            const source = pending.get(el);
            if (!source) continue;
            cancels.push(
              format({
                ...source,
                apply: (html) => {
                  if (!el.isConnected) return;
                  const safe = DOMPurify.sanitize(html, {
                    ALLOWED_TAGS: ["span"],
                    ALLOWED_ATTR: ["class"],
                    RETURN_DOM_FRAGMENT: true,
                  });
                  if (safe?.textContent === source.text)
                    el.replaceChildren(safe);
                },
              }),
            );
          }
        },
        { rootMargin: "160px" },
      );
      cancels.push(() => observer.disconnect());
      for (const code of codes) {
        const pre = code.parentElement!;
        const language = (
          code.className.match(/^language-([\w.+#-]{1,40})/)?.[1] || ""
        ).toLowerCase();
        const source = code.textContent || "";
        codeFrame(pre, language, source, clipped, wrap);
        if (numbers) lines(code, source);
        else if (language && source.length <= 32000) {
          pending.set(code, { language, text: source });
          observer.observe(code);
        }
      }
      root.replaceChildren(clean);
    }
  });
  return <div class="markdown" ref={root} />;
}
