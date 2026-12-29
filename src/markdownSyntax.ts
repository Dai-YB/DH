// Tokenize before Markdown eats TeX escapes, but never inside code tokens.
export function formula(src: string, block: boolean) {
  const open = src.startsWith("$$")
    ? "$$"
    : src.startsWith("$")
      ? "$"
      : src.slice(0, 2);
  const close = open === "\\[" ? "\\]" : open === "\\(" ? "\\)" : open;
  const display = open === "$$" || open === "\\[";
  if (!display && (block || (open !== "$" && open !== "\\("))) return;
  const sample = src.slice(0, 2052);
  let end = sample.indexOf(close, open.length);
  while (end > 0 && sample[end - 1] === "\\")
    end = sample.indexOf(close, end + close.length);
  if (end <= open.length) return;
  const tex = sample.slice(open.length, end);
  if (tex.includes("`") || /\n\s*\n/.test(tex)) return;
  if (
    open === "$" &&
    (/^\s|\s$|\n/.test(tex) ||
      /\d/.test(src[end + 1] || "") ||
      /^\d[\d.,]*\s+[\p{L}]/u.test(tex))
  )
    return;
  const raw = sample.slice(0, end + close.length);
  if (block && src.length > raw.length && src[raw.length] !== "\n") return;
  return { type: block ? "mathBlock" : "mathInline", raw, tex, display };
}

export function withinTableBudget(text: string) {
  // GFM pads every short row to the header width. Avoid a tiny source expanding
  // into millions of empty cells before the HTML limit can take effect.
  if (text.includes("|")) {
    let width = 0,
      cells = 0;
    for (const line of text.split("\n")) {
      if (!line.trim()) width = 0;
      if (/^\s*\|?\s*:?-+/.test(line) && line.includes("|"))
        width = Math.max(width, line.split("|").length);
      cells += width;
      if (cells > 6000) return false;
    }
  }
  return true;
}
