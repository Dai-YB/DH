import type { Item } from "./state";

export interface Section {
  text: string;
  raw?: boolean;
  part?: number;
}

// Stored messages are append-only. Retain just the latest split reply per chat,
// never live text, DOM nodes, store proxies, clipboard copies or tool results.
const recent = new Map<
  string,
  {
    id: number;
    parts?: number;
    first: string;
    blocks: Section[];
    units: number;
  }
>();
const maxUnits = 8 * 1024 * 1024; // At most 16 MiB of UTF-16 text across chats.
let used = 0;

export function forgetReply(sid: string) {
  const entry = recent.get(sid);
  if (!entry) return;
  used -= entry.units;
  recent.delete(sid);
}

export function cachedReply(sid: string, item: Item) {
  const entry = recent.get(sid);
  if (
    !entry ||
    entry.id !== item.id ||
    entry.parts !== item.parts ||
    entry.first !== item.body
  )
    return;
  recent.delete(sid);
  recent.set(sid, entry);
  return entry.blocks;
}

export function rememberReply(sid: string, item: Item, blocks: Section[]) {
  if (!sid || item.kind !== "assistant") return;
  forgetReply(sid);
  const units = blocks.reduce(
    (n, block) => n + block.text.length,
    item.body.length,
  );
  if (units > maxUnits) return;
  while (recent.size >= 12 || used + units > maxUnits)
    forgetReply(recent.keys().next().value!);
  recent.set(sid, {
    id: item.id,
    parts: item.parts,
    first: item.body,
    blocks,
    units,
  });
  used += units;
}
