import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Copy } from "lucide-solid";
import { api, attempt, copyMessage, copyText, sid, type Item } from "./state";
import { Markdown } from "./Markdown";
import { cachedReply, rememberReply, type Section } from "./replyCache";

// SQLite byte boundaries are not Markdown boundaries. Prefer paragraphs outside
// fences. Keep a giant paragraph, table or fence literal instead of parsing a
// fragment as a new document (e.g. turning the inside of code into headings).
export function sections(text: string) {
  const out: Section[] = [];
  let start = 0,
    fence = "",
    lastBreak = 0;
  function flush(end: number) {
    if (end <= start) return;
    if (end - start <= 98304) out.push({ text: text.slice(start, end) });
    else {
      while (start < end) {
        let to = Math.min(start + 12000, end);
        if (to < end) {
          const line = text.slice(start + 6000, to).lastIndexOf("\n");
          if (line >= 0) to = start + 6000 + line + 1;
          else if (/^[\udc00-\udfff]$/.test(text[to])) to--;
        }
        out.push({ text: text.slice(start, to), raw: true });
        start = to;
      }
    }
    start = end;
  }
  for (const match of text.matchAll(
    /^ {0,3}(`{3,}|~{3,})[^\n]*|\r?\n(?:[ \t]*\r?\n)+/gm,
  )) {
    if (match[1]) {
      if (!fence) fence = match[1];
      else if (match[1].startsWith(fence) && match[0].trim() === match[1])
        fence = "";
    } else if (!fence) {
      const end = match.index + match[0].length;
      if (end - start > 98304) flush(lastBreak);
      if (end - start >= 20000) flush(end);
      lastBreak = end;
    }
  }
  if (text.length - start > 98304) flush(lastBreak);
  flush(text.length);
  return out;
}

export function MessageParts(p: {
  item: Item;
  turn?: Item[];
  progress?: boolean;
  atTail?: boolean;
  pin?: () => void;
}) {
  const item = p.item,
    source = sid();
  const [blocks, setBlocks] = createSignal<Section[]>([]),
    [error, setError] = createSignal("");
  let root!: HTMLDivElement,
    generation = 0;
  // Use a single viewport observer per message rather than one per fragment.
  const callbacks = new WeakMap<Element, (visible: boolean) => void>();
  const viewport = new IntersectionObserver(
    (entries) => {
      for (const entry of entries)
        callbacks.get(entry.target)?.(entry.isIntersecting);
    },
    { rootMargin: "900px" },
  );
  onCleanup(() => {
    generation++;
    viewport.disconnect();
  });
  const read = (part?: number) =>
    api<string>("message_part", {
      sid: source,
      id: item.id,
      ...(part == null ? { whole: true } : { part }),
    });
  async function load() {
    const request = ++generation;
    setError("");
    try {
      // An oversized import can exceed the clipboard's 8 MiB read limit.
      let result = cachedReply(source, item);
      if (!result) {
        if (item.parts! > 512) {
          result = Array.from({ length: item.parts! }, (_, part) => ({
            text: "",
            raw: true,
            part,
          }));
        } else {
          const text = await read();
          if (request !== generation || sid() !== source) return;
          result = sections(text);
          if (p.atTail) rememberReply(source, item, result);
        }
      }
      setBlocks(result);
      if (p.atTail) p.pin?.();
    } catch (e) {
      if (request === generation) setError(String(e));
    }
  }
  onMount(() => {
    // A newly selected conversation already targets the final answer. Waiting
    // for two visibility callbacks here can leave the previous scroll height
    // pinned while a large reply is still being laid out.
    if (p.atTail) {
      void load();
      return;
    }
    callbacks.set(root, (visible) => {
      if (!visible) return;
      viewport.unobserve(root);
      callbacks.delete(root);
      void load();
    });
    viewport.observe(root);
  });
  function Block(props: { section: Section }) {
    const section = props.section;
    const [visible, setVisible] = createSignal(
        !!p.atTail && section === blocks().at(-1),
      ),
      [height, setHeight] = createSignal(""),
      [content, setContent] = createSignal(section.text),
      [problem, setProblem] = createSignal("");
    let block!: HTMLDivElement,
      closed = false,
      fetching = false;
    async function fetchPart() {
      if (fetching) return;
      fetching = true;
      setProblem("");
      try {
        const text = await read(section.part);
        if (!closed && visible() && source === sid()) setContent(text);
      } catch (e) {
        if (!closed) setProblem(String(e));
      } finally {
        fetching = false;
      }
    }
    onMount(() => {
      callbacks.set(block, (show) => {
        if (show) {
          setVisible(true);
          if (section.part != null && !content() && !problem())
            void fetchPart();
        } else if (visible() && block.offsetHeight) {
          setHeight(`${block.getBoundingClientRect().height}px`);
          setVisible(false);
          if (section.part != null) setContent("");
        }
      });
      viewport.observe(block);
      onCleanup(() => {
        closed = true;
        callbacks.delete(block);
        viewport.unobserve(block);
      });
    });
    return (
      <div
        ref={block}
        class="reply-section"
        classList={{ literal: section.raw }}
        style={{
          "min-height":
            visible() && (content() || problem())
              ? ""
              : height() ||
                `${Math.max(1, Math.ceil((section.text.length || 6000) / 85))}lh`,
        }}
      >
        <Show when={visible()}>
          <Show when={problem()}>
            <button onClick={fetchPart}>{problem()} · 重试</button>
          </Show>
          <Show when={content()}>
            {(text) =>
              section.raw ? (
                <div class="plain">{text()}</div>
              ) : (
                <Markdown text={text()} clipped={false} turn={p.turn} />
              )
            }
          </Show>
          <Show when={section.part != null && content()}>
            <button onClick={() => attempt(copyText(content()))}>
              复制这部分
            </button>
          </Show>
        </Show>
      </div>
    );
  }
  return (
    <div
      class="continuous-reply"
      role="group"
      ref={root}
      aria-label="完整回复"
      aria-busy={!blocks().length && !error()}
    >
      <Show when={error()}>
        <button onClick={load}>{error()} · 重试</button>
      </Show>
      <For each={blocks()}>{(b) => <Block section={b} />}</For>
      <Show when={p.progress && item.parts! <= 512}>
        <button class="small" onClick={() => attempt(copyMessage(item))}>
          <Copy />
          复制全文
        </button>
      </Show>
    </div>
  );
}
