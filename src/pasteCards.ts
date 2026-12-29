// Offsets use visible textarea units (UTF-16, like selectionStart).
type PasteCard = {
  at: number;
  text: string;
  title: string;
  lines: number;
  block: boolean;
};
export type PasteView = { visible: string; cards: PasteCard[] };
export const plainView = (visible: string): PasteView => ({
  visible,
  cards: [],
});
export const isLongPaste = (text: string) =>
  text.length >= 2000 || text.split("\n", 20).length >= 20;

function gap(left: string, right: string) {
  if (!left || !right || left.endsWith("\n\n") || right.startsWith("\n\n"))
    return "";
  return "\n".repeat(
    2 - Number(left.endsWith("\n")) - Number(right.startsWith("\n")),
  );
}

function segment({ cards, visible }: PasteView, i: number) {
  const { at, text, block } = cards[i];
  const previous = cards[i - 1];
  if (!block) return text;
  // Two adjacent cards share one separator. Give it to the first block so
  // either card can be unfolded without changing the full message.
  const next = cards[i + 1];
  const left =
    previous?.at === at
      ? previous.block
        ? ""
        : previous.text
      : visible.slice(0, at);
  const right = next?.at === at ? next.text : visible.slice(at);
  return gap(left, text) + text + gap(text, right);
}

export function pasteBody(view: PasteView) {
  let body = "",
    start = 0;
  for (const [i, card] of view.cards.entries()) {
    body += view.visible.slice(start, card.at) + segment(view, i);
    start = card.at;
  }
  return body + view.visible.slice(start);
}

// Native typing, IME, selection replacement and undo all edit visible text only.
export function editVisible(view: PasteView, visible: string): PasteView {
  const before = view.visible;
  if (!view.cards.length || before === visible) return { ...view, visible };
  let start = 0;
  while (start < before.length && before[start] === visible[start]) start++;
  let end = before.length;
  const diff = visible.length - end;
  while (
    end > start &&
    end + diff > start &&
    before[end - 1] === visible[end + diff - 1]
  )
    end--;
  const cards = view.cards.map((card) =>
    card.at <= start
      ? card
      : {
          ...card,
          at: card.at <= end ? start : card.at + diff,
        },
  );
  return { visible, cards };
}

export function collapsePaste(
  view: PasteView,
  text: string,
  start: number,
  end: number,
) {
  const visible = view.visible.slice(0, start) + view.visible.slice(end);
  const cards = view.cards.map((card) =>
    card.at <= start
      ? card
      : {
          ...card,
          at: Math.max(start, card.at - (end - start)),
        },
  );
  const card = {
    at: start,
    text,
    block: start === 0 || start === visible.length,
    title:
      text.trimStart().slice(0, 160).split("\n", 1)[0].trim() || "粘贴的文本",
    lines: text.split("\n", 32769).length - Number(text.endsWith("\n")),
  };
  const next = cards.findIndex((c) => c.at > start);
  cards.splice(next === -1 ? cards.length : next, 0, card);
  return { visible, cards };
}

export function unfoldPaste(view: PasteView, i: number, remove = false) {
  const at = view.cards[i].at;
  const text = remove ? "" : segment(view, i);
  const visible = view.visible.slice(0, at) + text + view.visible.slice(at);
  const cards = view.cards
    .slice(0, i)
    .concat(
      view.cards
        .slice(i + 1)
        .map((card) => ({ ...card, at: card.at + text.length })),
    );
  if (!remove) {
    // A neighbouring newline can become visible as we unfold. Preserve its
    // original spacing if automatic block separation would otherwise change.
    for (const n of [i - 1, i]) {
      if (!cards[n]) continue;
      const original = segment(view, n < i ? n : n + 1);
      if (segment({ visible, cards }, n) !== original)
        cards[n] = { ...cards[n], text: original, block: false };
    }
  }
  return { view: { visible, cards }, caret: at + text.length };
}

// Never persist a duplicate copy. Restore a bounded number of folded views only
// if the original draft for the same project, session and edit still matches.
const folds = new Map<string, PasteView>();
export function rememberFolds(scope: string, view: PasteView) {
  folds.delete(scope);
  if (!view.cards.length) return;
  folds.set(scope, view);
  if (folds.size > 8) folds.delete(folds.keys().next().value!);
}

export function restoreFolds(scope: string, body: string) {
  const view = folds.get(scope);
  return view && pasteBody(view) === body ? view : plainView(body);
}
