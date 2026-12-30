import type { Model } from "./state";

export const protocols: Record<string, string> = {
  chat: "OpenAI Chat Completions",
  responses: "OpenAI Responses",
  anthropic: "Anthropic Messages",
  gemini: "Google Gemini",
};
export const effortName: Record<string, string> = {
  "": "中",
  low: "轻度",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "Max",
};
// Store the user's preferred level. The transport adapts it to the wire protocol.
const levels = ["low", "medium", "high", "xhigh", "max"] as const;
export function efforts(_protocol: string): readonly string[] {
  return levels;
}
export const providerId = (m: Model) => m.provider || m.id;
export const modelLabel = (m: Model) =>
  m.model === m.name ? m.model : `${m.model} · ${m.name}`;
export function groups(models: Model[]) {
  const by = new Map<string, Model[]>();
  for (const m of models) {
    const id = providerId(m);
    const items = by.get(id);
    if (items) items.push(m);
    else by.set(id, [m]);
  }
  return [...by.values()];
}
