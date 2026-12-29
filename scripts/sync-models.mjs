// Rebuild the offline defaults from public metadata only. Never send a configured endpoint or model ID.
import { readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const now = new Date().toISOString().slice(0, 10);
const since = `${now.slice(0, 4)}-04-01`;
const catalog = process.argv[2]
  ? JSON.parse(await readFile(process.argv[2], "utf8"))
  : await (async () => {
      const res = await fetch("https://models.dev/api.json", {
        redirect: "error",
        signal: AbortSignal.timeout(30000),
      });
      assert(res.ok, `Catalog response ${res.status}`);
      return res.json();
    })();
const models = {};
for (const provider of [
  "openai",
  "anthropic",
  "google",
  "deepseek",
  "xai",
  "alibaba",
  "moonshotai",
  "minimax",
  "zhipuai",
  "mistral",
  "xiaomi",
  "stepfun",
  "zai",
]) {
  for (const m of Object.values(catalog[provider]?.models || {})) {
    const { id, release_date: date, limit } = m;
    if (
      !/^[a-z0-9][a-z0-9_.:-]{0,119}$/i.test(id) ||
      !/^\d{4}-\d\d-\d\d$/.test(date) ||
      date < since ||
      date > now ||
      m.status === "deprecated" ||
      !m.modalities?.output?.includes("text")
    )
      continue;
    if (
      !Number.isSafeInteger(limit?.context) ||
      limit.context < 4096 ||
      limit.context > 4000000
    )
      continue;
    models[id.toLowerCase()] ??= { date, limit: limit.context, provider };
  }
}
assert(
  Object.keys(models).length,
  "No eligible models, keeping the previous catalog",
);
await writeFile(
  new URL("../src/catalog.json", import.meta.url),
  JSON.stringify(
    {
      since,
      updated: now,
      models: Object.fromEntries(
        Object.entries(models).sort(([a], [b]) => a.localeCompare(b, "en")),
      ),
    },
    null,
    2,
  ) + "\n",
);
console.log(`${Object.keys(models).length} model defaults, ${since} to ${now}`);
