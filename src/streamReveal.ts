// The stream is authoritative as soon as it arrives. Only the newest few
// words get temporary styling. Snapshots and large pastes are plain text.
const units =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{Script=Latin}\p{N}_]+|\s+|./gu;

export function streamReveal(element: () => HTMLElement) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const batches: { el: HTMLElement; end: number }[] = [];
  let timer = 0,
    last = 0,
    interval = 64,
    until = 0;
  function reset(keepCadence = false) {
    clearTimeout(timer);
    timer = until = 0;
    if (!keepCadence) {
      last = 0;
      interval = 64;
    }
    batches.length = 0;
  }
  function plain(text: string, before: HTMLElement | null = null) {
    const parent = element();
    const node = before ? before.previousSibling : parent.lastChild;
    if (node instanceof Text && node.length + text.length <= 1024)
      node.appendData(text);
    else parent.insertBefore(document.createTextNode(text), before);
  }
  function settle() {
    timer = 0;
    const selection = getSelection();
    if (
      selection &&
      !selection.isCollapsed &&
      selection.containsNode(element(), true)
    )
      return;
    const now = performance.now();
    while (batches.length && batches[0].end <= now) {
      const { el } = batches.shift()!;
      if (el.parentNode !== element()) continue;
      plain(el.textContent || "", el);
      el.remove();
    }
    if (batches.length) timer = window.setTimeout(settle, 100);
  }
  function append(text: string, animate: boolean) {
    // Avoid breaking composed emoji, diacritics and bidirectional runs into
    // separate layout boxes. Never animate an entire restored answer.
    if (
      !animate ||
      text.length > 2048 ||
      reduced.matches ||
      document.hidden ||
      document.documentElement.matches(".reduce-motion, .high-contrast") ||
      !text.trim() ||
      /[\u200d\p{M}\p{Emoji_Modifier}\p{Regional_Indicator}\p{Script=Arabic}\p{Script=Hebrew}]/u.test(
        text,
      )
    ) {
      plain(text);
      return;
    }
    if (batches.length >= 12) {
      if (!timer) settle();
      if (batches.length >= 12) return plain(text);
    }
    const now = performance.now();
    const gap = now - last;
    // Spread sparse packets across display frames. Avoid animating eight
    // separate runs for a packet arriving within a single frame.
    if (last && gap < 500) interval += (Math.min(144, gap) - interval) * 0.65;
    else interval = 64;
    last = now;
    const parts = text.match(units) || [text];
    const start = Math.max(0, until - now);
    const duration = Math.min(interval, Math.max(0, 144 - start));
    const count = Math.min(
      parts.length,
      8,
      Math.max(1, Math.round(duration / 16)),
    );
    const batch = document.createElement("span");
    for (let i = 0; i < count; i++) {
      const part = document.createElement("span");
      part.className = "stream-ink";
      part.style.animationDelay =
        Math.round(start + (i * duration) / count) + "ms";
      part.textContent = parts
        .slice(
          Math.floor((i * parts.length) / count),
          Math.floor(((i + 1) * parts.length) / count),
        )
        .join("");
      batch.append(part);
    }
    until = now + start + duration;
    batches.push({ el: batch, end: until + 96 });
    element().append(batch);
    if (!timer) timer = window.setTimeout(settle, 200);
  }
  return { append, reset };
}
