import type { Model } from "./state";
import { protocolReasoningLevels } from "./upstream/dsh/protocol-rules";

export const protocols: Record<string, string> = {
  chat: "OpenAI Chat Completions",
  responses: "OpenAI Responses",
  anthropic: "Anthropic Messages",
  gemini: "Google Gemini",
};
export const effortName: Record<string, string> = {
  "": "中",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "极高",
};
// The UI has four stops. Keep the protocol-specific spelling of the top one.
const standard = ["low", "medium", "high", "xhigh"] as const;
const anthropic = ["low", "medium", "high", "max"] as const;
const gemini = protocolReasoningLevels("google-generative-ai", standard).levels;
export function efforts(protocol: string): readonly string[] {
  if (protocol === "anthropic") return anthropic;
  if (protocol === "gemini") return gemini;
  return standard;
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
