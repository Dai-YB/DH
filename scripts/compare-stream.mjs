// Optional component-level replay using trusted local checkouts. No providers,
// application profiles, network requests or builds of the reference apps.
import { readFileSync } from "node:fs";
import ts from "typescript";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";

const source = (file) => readFileSync(file, "utf8");
function between(file, start, end) {
  const body = source(file);
  const a = body.indexOf(start),
    b = body.indexOf(end, a + start.length);
  assert(a >= 0 && b > a, "Review the reference implementation in " + file);
  return body.slice(a, b);
}
const trajectory =
  "参考/deepseek-harness/packages/client/ui-trajectory/src/client/";
const zcode = between(
  "参考/ZCode/packages/ui/src/components/ai-elements/message.tsx",
  "const REVEAL_SKIP_TAGS",
  "const messageDefaultRemarkPlugins",
);
const dsh =
  between(
    trajectory + "trajectory-assistant-definition.ts",
    "function initialState(",
    "function settleTiming(",
  ) +
  between(
    trajectory + "trajectory-event-projection.ts",
    "export function isTokenDelta(",
    "/* jscpd:ignore-end */",
  );
const dh = source("src/streamReveal.ts");
const browser = await chromium.launch({
  channel: process.env.DH_TEST_BROWSER || "msedge",
  headless: true,
});
try {
  const page = await browser.newPage({
    offline: true,
    reducedMotion: "no-preference",
  });
  // Same logical clock for both reveal clocks, including the DH cleanup timer.
  const src = [zcode, dsh, dh]
    .join("\n")
    .replaceAll("export function ", "function ");
  assert(!/^\s*(?:import|export)\b/m.test(src));
  const code = ts.transpileModule(src, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const harness = `(() => {
    let clock=1000, id=0;
    const timers=new Map();
    const performance={now:()=>clock};
    const window={setTimeout(cb,ms){timers.set(++id,{cb,due:clock+ms});return id;}};
    const clearTimeout = (id)=>timers.delete(id);
    function advance(ms){
      clock+=ms;
      for (const [id,job] of timers) if(job.due<=clock){timers.delete(id);job.cb();}
    }
    ${code}
    globalThis.replay={advance, streamReveal,createStreamingRevealState,createStreamingRevealPlugin,
      isIncrementalRevealSource,commitStreamingReveal,updateChunk,initialState};
  })()`;
  await page.addScriptTag({ content: harness });
  console.log(
    "Edge",
    browser.version(),
    "single growing text block, fixed arrival times",
  );
  const result = await page.evaluate(() => {
    const f = globalThis.replay;
    const cases = [
      ["zh", "正在核对项目文件并回读验证。", [30]],
      ["en", "Build and check the saved HTML file. ", [30]],
      [
        "mixed",
        "检查 TypeScript 🌿，确认测试通过。",
        [16, 30, 45, 100, 20, 180, 25, 65],
      ],
    ];
    return cases.map(([name, chunk, gaps]) => {
      const z = f.createStreamingRevealState();
      const render = f.createStreamingRevealPlugin(z)();
      let d = f.initialState(1, 1, 1, 0, true);
      const root = document.body.appendChild(document.createElement("span"));
      const live = f.streamReveal(() => root);
      let expected = "",
        exact = 0,
        peakDH = 0,
        peakZ = 0,
        elapsed = 0;
      const delaysDH = [],
        delaysZ = [];
      for (let i = 0; i < 120; i++) {
        const gap = gaps[i % gaps.length];
        elapsed += gap;
        f.advance(gap);
        z.incremental = f.isIncrementalRevealSource(expected, expected + chunk);
        expected += chunk;
        const tree = {
          type: "root",
          children: [{ type: "text", value: expected }],
        };
        render(tree);
        f.commitStreamingReveal(z);
        const spans = tree.children.filter((n) => n.tagName === "span");
        peakZ = Math.max(peakZ, spans.length);
        const fresh = spans.filter(
          (n) => n.properties["data-zcode-reveal"] === "new",
        );
        const delay = fresh.at(-1)?.properties.style?.split(":").pop();
        if (!delay) throw Error("Missing reference delay");
        delaysZ.push(parseFloat(delay));
        d = f.updateChunk(
          d,
          { type: "text-delta", index: 0, text: chunk },
          i + 1,
          elapsed,
        );
        const old = root.lastChild;
        live.append(chunk, i > 0);
        peakDH = Math.max(peakDH, root.querySelectorAll(".stream-ink").length);
        const ink = root.lastChild !== old && root.lastChild?.lastElementChild;
        delaysDH.push(ink ? parseFloat(ink.style.animationDelay) : 0);
        const ztext = tree.children
          .map((n) => n.value ?? n.children[0].value)
          .join("");
        if (
          ztext === expected &&
          d.blocks[0].text === expected &&
          root.textContent === expected
        )
          exact++;
      }
      f.advance(500);
      const after = root.querySelectorAll(".stream-ink").length;
      if (root.textContent !== expected) throw Error("cleanup changed text");
      live.reset();
      root.remove();
      const p95 = (a) =>
        a.sort((a, b) => a - b)[Math.ceil(a.length * 0.95) - 1];
      return {
        name,
        exact,
        peakDH,
        peakZ,
        after,
        delayP95DH: p95(delaysDH),
        delayP95Z: p95(delaysZ),
      };
    });
  });
  console.table(result);
  for (const row of result) {
    assert.equal(row.exact, 120);
    assert.equal(row.after, 0);
    assert.ok(row.peakDH > 0 && row.peakDH <= 96 && row.delayP95DH <= 96);
  }
} finally {
  await browser.close();
}
