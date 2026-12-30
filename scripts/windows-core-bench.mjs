// Run against a trusted local DH release directory. Only the disposable test
// child gets a temporary WebView2 profile, a loopback test port and fixture DB.
import { chromium } from "playwright-core";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdirSync, copyFileSync, readFileSync, existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { once } from "node:events";
import assert from "node:assert/strict";
assert.equal(process.platform, "win32");
const source = resolve(process.argv[2]),
  token = randomUUID(),
  root = join(tmpdir(), "DH smoke " + token);
const profile = join(root, "WebView2"),
  data = join(root, "data");
mkdirSync(data, { recursive: true });
const updates = Array.from(
  { length: 40 },
  (_, i) => "步骤" + (i + 1) + " · 验证当前任务进度 🌿 Hello world。",
);
let finish;
const release = new Promise((resolve) => {
  finish = resolve;
});
const model = createServer(async (req, res) => {
  for await (const _ of req) {
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (delta, finish_reason = null) =>
    res.write(
      "data: " +
        JSON.stringify({ choices: [{ delta, finish_reason }] }) +
        "\n\n",
    );
  await wait(200);
  for (const reasoning_summary of updates) {
    if (res.destroyed) return;
    send({ reasoning_summary });
    await wait(70);
  }
  await release;
  send({ content: "摘要验证成功" });
  send({}, "stop");
  res.end("data: [DONE]\n\n");
});
let app, browser;
try {
  for (const f of ["DH.exe", "WebView2Loader.dll"])
    copyFileSync(join(source, f), join(root, f));
  const childEnv = {
    ...process.env,
    DH_SMOKE_ID: token,
    WEBVIEW2_USER_DATA_FOLDER: profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      "--remote-debugging-port=0 --remote-debugging-address=127.0.0.1",
  };
  app = spawn(join(root, "DH.exe"), [], {
    cwd: root,
    env: childEnv,
    windowsHide: true,
  });
  const portfile = join(profile, "EBWebView", "DevToolsActivePort");
  for (
    let i = 0;
    i < 250 && !existsSync(portfile) && app.exitCode === null;
    i++
  )
    await wait(80);
  assert.ok(existsSync(portfile), "No test WebView2 debugger");
  const [port, path] = readFileSync(portfile, "utf8").trim().split(/\r?\n/);
  assert.match(port, /^\d+$/);
  assert.match(path, /^\/devtools\/browser\/[\da-f-]+$/i);
  browser = await chromium.connectOverCDP("ws://127.0.0.1:" + port + path, {
    timeout: 10000,
  });
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector(".side", { timeout: 15000 });
  assert.equal(new URL(page.url()).hostname, "tauri.localhost");
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  const db = new DatabaseSync(join(data, "dh.sqlite"));
  try {
    db.exec("BEGIN");
    db.prepare("INSERT OR REPLACE INTO config VALUES(1,?)").run(
      JSON.stringify({
        models: [
          {
            id: "fixture",
            name: "Fixture",
            model: "sample",
            protocol: "chat",
            url: "http://127.0.0.1:" + model.address().port + "/v1",
            tools: true,
            stream: true,
            limit: 65536,
            output: 4096,
            parallel: 4,
            effort: "high",
          },
        ],
        default: "fixture",
        theme: "light",
        prefs: { permission: "read", locale: "zh", retries: 0 },
      }),
    );
    db.exec(
      "WITH RECURSIVE nums(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM nums WHERE i<1500) INSERT INTO sessions(id,title,model,updated) SELECT 's'||i,'模拟测试会话 '||i,'fixture',i FROM nums",
    );
    const msg = db.prepare(
      "INSERT INTO messages(sid,kind,body,label,job,activity) VALUES(?,?,?,?,?,?)",
    );
    const block = "Markdown 交互性能验证，多轮任务进度。 Hello world! ".repeat(
      32,
    );
    for (let s = 1; s <= 1500; s++) {
      for (let n = 0; n < 6; n++)
        msg.run(
          "s" + s,
          n % 2 ? "assistant" : "user",
          block + (n === 4 && s % 100 === 0 ? "搜索示例 MixedToken" : ""),
          "",
          "job",
          null,
        );
    }
    for (let i = 0; i < 32; i++)
      msg.run(
        "s1",
        "tool",
        "file output ".repeat(320),
        "read_file",
        "job",
        JSON.stringify({
          name: "read_file",
          ok: true,
          path: "example.txt",
          more: true,
        }),
      );
    db.exec(
      "WITH RECURSIVE days(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM days WHERE n<1094), models(m) AS (VALUES(0) UNION ALL SELECT m+1 FROM models WHERE m<63) INSERT INTO model_usage(day,sid,provider,model,tokens,reported,requests,started,ended) SELECT date('now','localtime','-'||n||' days'),'session-'||(n%100),'provider-'||(m%8),'test-model-'||m,(m+1)*500+n,3,4,n*1000,n*1000+500 FROM days CROSS JOIN models WHERE n<30 OR m<4",
    );
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  const results = await page.evaluate(async () => {
    const invoke = (cmd, p = {}) =>
      window.__TAURI_INTERNALS__.invoke("dh", { cmd, p });
    const first = await invoke("index");
    if (first.sessions.length !== 1500) throw Error("session count");
    const version = first.version;
    const rows = [];
    for (const [key, cmd, p] of [
      ["full", "index", {}],
      ["unchanged", "index", { version }],
      ["history", "page", { sid: "s1" }],
      ["usage", "usage", {}],
      ["english", "search", { term: "mIXEDtoKEN" }],
      ["chinese", "search", { term: "搜索示例" }],
    ]) {
      let times = [],
        v;
      for (let i = 0; i < 18; i++) {
        const t = performance.now();
        v = await invoke(cmd, p);
        const elapsed = performance.now() - t;
        if (i >= 3) times.push(elapsed);
      }
      if (cmd === "search" && (v.length !== 15 || v[0] !== "s1500"))
        throw Error("search");
      if (cmd === "page") {
        if (v.items.length !== 25) throw Error("page size " + v.items.length);
        const item = v.items[0];
        if (
          item.deferred &&
          (await invoke("tool_output", {
            sid: "s1",
            id: item.id,
            view: "preview",
          })) !== "file output ".repeat(320).slice(0, 2600)
        )
          throw Error("tool body");
      }
      if (
        cmd === "usage" &&
        (v.totals
          ? v.chart_total
          : v.models.reduce((n, m) => n + m.tokens, 0)) !== 31227840
      )
        throw Error("chart");
      times.sort((a, b) => a - b);
      rows.push({
        key,
        medianMs: +times[7].toFixed(3),
        p95Ms: +times[14].toFixed(3),
        bytes: new TextEncoder().encode(JSON.stringify(v)).length,
      });
    }
    return rows;
  });
  // Outside the timed block, drive the real UI against the same test data.
  const change = (op) =>
    page.evaluate(
      (op) =>
        window.__TAURI_INTERNALS__.invoke("dh", {
          cmd: "session",
          p: { sid: "s1", op, value: true },
        }),
      op,
    );
  page.setDefaultTimeout(6000);
  const session = page.locator('.session-line button[title="模拟测试会话 1"]');
  await change("pin");
  await session.waitFor();
  await change("archive");
  await session.waitFor({ state: "detached" });
  await change("restore");
  await session.click();
  await page.locator(".tool-group > summary").first().click();
  await page.locator(".tool-entry > summary").first().click();
  await page.waitForFunction(
    () =>
      document.querySelector(".tool-result pre")?.textContent.length === 2600,
  );
  await page.locator(".tool-result button.small").first().click();
  await page.waitForFunction(
    () =>
      document.querySelector(".tool-result pre")?.textContent.length === 3840,
  );
  assert.equal(
    await page.locator(".tool-result pre").first().textContent(),
    "file output ".repeat(320),
  );
  await page.locator('.session-line button[title="模拟测试会话 1500"]').click();
  await page.waitForSelector(
    '.session-line.active button[title="模拟测试会话 1500"]',
  );
  await page.evaluate(async () => {
    const bridge = window.__TAURI_INTERNALS__;
    window.traffic = { frames: 0, textBytes: 0, eventBytes: 0 };
    const encoder = new TextEncoder();
    const handler = bridge.transformCallback(({ payload }) => {
      if (payload.sid !== "s1500" || !(payload.summary || payload.summaryPart))
        return;
      window.traffic.frames++;
      window.traffic.textBytes += encoder.encode(
        payload.summaryPart || payload.summary,
      ).length;
      window.traffic.eventBytes += encoder.encode(
        JSON.stringify(payload),
      ).length;
    });
    await bridge.invoke("plugin:event|listen", {
      event: "delta",
      target: { kind: "Any" },
      handler,
    });
    await bridge.invoke("dh", {
      cmd: "send",
      p: {
        sid: "s1500",
        id: "streaming",
        project: "",
        permission: "read",
        body: "验证摘要接收",
        role: "",
        model: "fixture",
      },
    });
  });
  await page.locator(".live-summary > summary").click();
  await page.waitForFunction(
    (expected) =>
      document.querySelector(".live-summary .summary-body")?.textContent ===
      expected,
    updates.join(""),
  );
  const traffic = await page.evaluate(() => window.traffic);
  assert.ok(traffic.frames > 1);
  finish();
  await page.getByText("摘要验证成功", { exact: true }).first().waitFor();
  results.push({ key: "summary", ...traffic });
  console.log(JSON.stringify(results));
  await page
    .evaluate(() => {
      window.__TAURI_INTERNALS__
        .invoke("dh", { cmd: "exit_app", p: {} })
        .catch(() => {});
    })
    .catch(() => {});
} finally {
  finish();
  model.closeAllConnections();
  model.close();
  await browser?.close().catch(() => {});
  if (app && app.exitCode === null) {
    const done = once(app, "exit");
    await Promise.race([done, wait(2000)]);
    if (app.exitCode === null) {
      app.kill();
      await done;
    }
  }
  // The WebView subprocess may briefly retain locks after Tauri exits.
  await wait(1000);
  await rm(root, {
    force: true,
    recursive: true,
    maxRetries: 8,
    retryDelay: 250,
  });
}
