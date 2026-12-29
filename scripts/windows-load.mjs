// Run the built desktop client with a disposable profile and an in-process loopback provider.
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync, mkdirSync, copyFileSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";

assert.equal(process.platform, "win32");
const token = randomUUID(),
  root = join(tmpdir(), `DH smoke ${token}`);
const total = 8;
const magpie = process.argv.includes("--magpie");
const affinities = new Set();
const responses = process.argv.includes("--responses");
const protocol = responses ? "responses" : "chat";
const sessions = new Set();
const clients = new Map();
const soak = process.argv.includes("--soak");
const long = soak || process.argv.includes("--long");
const part = "Continuous local output 中文 🌿 ".repeat(long ? 256 : 9);
const turns = 10000,
  kept = 50;
const previousAnswer = (id, n) => `${id} history ${n}\n${part}\n`;
// Simulate a reopened checkpoint, not 80,000 model requests. Each chat has its
// own prefix and large unsummarized tail so cross-chat leakage fails the test.
function seedHistory(db) {
  db.exec(`BEGIN;
    CREATE TABLE sessions(id TEXT PRIMARY KEY, title TEXT, project TEXT, model TEXT, updated INTEGER,
      archived INTEGER DEFAULT 0, paused INTEGER DEFAULT 0, summary TEXT DEFAULT '', cutoff INTEGER DEFAULT 0);
    CREATE TABLE messages(id INTEGER PRIMARY KEY, sid TEXT REFERENCES sessions ON DELETE CASCADE,
      kind TEXT, body TEXT, label TEXT, job TEXT, created INTEGER DEFAULT(unixepoch()));`);
  const session = db.prepare(
    "INSERT INTO sessions(id,title,model,updated,summary,cutoff) VALUES(?,?,'bench',?,?,?)",
  );
  const pair = db.prepare(
    "INSERT INTO messages(sid,kind,body,label) VALUES(?,'user',?,''),(?,'assistant',?,'')",
  );
  for (let i = 1; i <= total; i++) {
    const key = `bench-${i}`;
    session.run(
      key,
      key,
      Date.now() - i,
      `checkpoint ${key}`,
      2 * (i * turns - kept),
    );
    for (let n = 1; n <= turns; n++)
      pair.run(
        key,
        `${key} question ${n}`,
        key,
        n <= turns - kept ? `old ${n}` : previousAnswer(key, n),
      );
  }
  // A saved item outside the recent window exercises loading a new history page.
  db.exec(`CREATE TABLE turn_bookmarks(
      message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      sid TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE
    );
    INSERT INTO turn_bookmarks(message,sid)
    SELECT id,sid FROM messages WHERE sid='bench-7' AND kind='user' AND body='bench-7 question 8000';
    COMMIT;`);
}
const publicNote = (id) => `核对 ${id} 的输出与用量。`;
function streamSummary(res, id) {
  const text = publicNote(id);
  if (responses) {
    frame(res, {
      type: "response.reasoning_text.delta",
      delta: "private-fixture",
    });
    for (const delta of [text.slice(0, 3), text.slice(3)])
      frame(res, {
        type: "response.reasoning_summary_text.delta",
        output_index: 0,
        summary_index: 0,
        delta,
      });
    frame(res, {
      type: "response.reasoning_summary_text.done",
      output_index: 0,
      summary_index: 0,
      text,
    });
  } else {
    frame(res, {
      choices: [
        {
          delta: {
            reasoning_content: "private-fixture",
            reasoning_summary: text.slice(0, 3),
          },
        },
      ],
    });
    frame(res, { choices: [{ delta: { reasoning_summary: text.slice(3) } }] });
  }
}
const suffix = (id) =>
  responses
    ? [
        "",
        "",
        String.raw`\(E=mc^2\)`,
        "",
        "```rust",
        `fn main() { println!("${id} 🌿"); }`,
        "```",
        "Vec<T",
      ].join("\n")
    : `\nEND ${id}`;
const frame = (res, value) => res.write(`data: ${JSON.stringify(value)}\n\n`);
const write = (res, text) =>
  frame(
    res,
    responses
      ? {
          type: "response.output_text.delta",
          output_index: 0,
          content_index: 0,
          delta: text,
        }
      : { choices: [{ delta: { content: text } }] },
  );
let catalogs = 0,
  probes = 0;
const server = createServer(async (req, res) => {
  try {
    if (magpie && req.method === "GET") {
      assert.equal(req.url, "/v1/models?kind=chat");
      assert.match(req.headers["user-agent"], /^DH\//);
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers["x-magpie-session"], undefined);
      catalogs++;
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(
        JSON.stringify({
          data: [{ id: "group/daily" }, { id: "test/member" }],
        }),
      );
    }
    assert.equal(req.url, responses ? "/v1/responses" : "/v1/chat/completions");
    if (magpie) {
      assert.match(req.headers["user-agent"], /^DH\//);
      assert.equal(req.headers.authorization, undefined);
      const session = req.headers["x-magpie-session"];
      assert.match(session, /^[0-9a-f-]{36}$/);
      assert(!affinities.has(session));
      affinities.add(session);
      res.setHeader("X-Magpie-Model", "test/member");
    } else
      assert.equal(req.headers["user-agent"], "Codex-CLI-compatible/0.180.0");
    assert.equal(req.headersDistinct["user-agent"].length, 1);
    let input = "";
    for await (const buf of req.setEncoding("utf8")) input += buf;
    const body = JSON.parse(input);
    assert.equal(body.model, magpie ? "group/daily" : "test");
    assert.equal(body.stream, true);
    const messages = responses ? body.input : body.messages;
    if (magpie && messages.at(-1).content === "Reply OK.") {
      assert.equal(catalogs, 1);
      assert.equal(sessions.size, 0);
      probes++;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      write(res, "OK");
      frame(
        res,
        responses
          ? {
              type: "response.completed",
              response: { status: "completed", output: [] },
            }
          : { choices: [{ delta: {}, finish_reason: "stop" }] },
      );
      return res.end("data: [DONE]\n\n");
    }
    if (responses) {
      assert.equal(body.store, false);
      assert.equal(body.instructions, undefined);
      assert.deepEqual(body.reasoning, { effort: "high", summary: "auto" });
    } else {
      assert.equal(body.stream_options.include_usage, true);
      assert.equal(body.reasoning_effort, "high");
    }
    assert.equal(messages.length, long ? 2 * kept + 2 : 1);
    const id = messages.at(-1).content;
    if (long) {
      assert.ok(messages[0].content.endsWith(`checkpoint ${id}`));
      for (let i = 0; i < kept; i++) {
        const n = turns - kept + i + 1;
        assert.equal(messages[1 + i * 2].content, `${id} question ${n}`);
        assert.ok(messages[2 + i * 2].content === previousAnswer(id, n));
      }
      console.log(
        `PASS: ${id}, ${turns} stored turns, checkpoint + ${kept} exact pairs, ${Buffer.byteLength(input)} bytes sent`,
      );
    }
    const stored = db
      .prepare(
        "SELECT body FROM messages WHERE kind='user' ORDER BY id DESC LIMIT 1",
      )
      .get();
    if (!/^bench-[1-8]$/.test(id))
      console.error(
        "Unexpected test request. Fixture SQLite input:",
        stored?.body,
      );
    assert.match(id, /^bench-[1-8]$/);
    assert.ok(!sessions.has(id));
    sessions.add(id);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    streamSummary(res, id);
    write(res, id + "\n");
    clients.set(id, res);
    if (clients.size === total) {
      for (let i = 0; i < 120; i++) {
        // A cold Windows performance counter query can take longer than the whole
        // stream. Keep all eight replies open until the UI has switched chats.
        if (i === 90) {
          const until = Date.now() + 45000;
          while (!existsSync(join(root, "switched"))) {
            if (res.destroyed) return;
            if (Date.now() >= until) {
              console.error("Timed out waiting for desktop chat switches");
              for (const r of clients.values()) r.destroy();
              return;
            }
            await wait(40);
          }
        }
        for (const r of clients.values()) write(r, part);
        await wait(35);
      }
      for (const [key, r] of clients) {
        if (responses) {
          // Last lines only exist in completion events. A second snapshot must not duplicate them.
          const text = key + "\n" + part.repeat(120) + suffix(key);
          const item = {
            type: "message",
            content: [{ type: "output_text", text }],
          };
          if (Number(key.at(-1)) % 2)
            frame(r, { type: "response.output_text.done", text });
          frame(r, { type: "response.output_item.done", item });
          frame(r, {
            type: "response.completed",
            response: {
              status: "completed",
              output: [],
              usage: {
                total_tokens: 1250,
                input_tokens: 500,
                input_tokens_details: { cached_tokens: 300 },
                output_tokens: 750,
              },
            },
          });
        } else {
          write(r, suffix(key));
          frame(r, { choices: [{ finish_reason: "stop", delta: {} }] });
          frame(r, {
            choices: [],
            usage: {
              total_tokens: 1250,
              prompt_tokens: 500,
              prompt_tokens_details: { cached_tokens: 300 },
              completion_tokens: 750,
            },
          });
        }
        r.end("data: [DONE]\n\n");
      }
    }
  } catch (e) {
    console.error(e.message);
    res.writeHead(400);
    res.end();
  }
});
mkdirSync(root);
const env = {
  ...process.env,
  DH_SMOKE_ID: token,
  DH_LOAD_CLOSE: responses ? "titlebar" : "system",
  DH_LOAD_MAGPIE: magpie ? "1" : "0",
  DH_LOAD_LOCAL_MAGPIE: process.argv.includes("--detect-local-magpie")
    ? "1"
    : "0",
  DH_LOAD_LONG: long ? "1" : "0",
  DH_LOAD_SOAK: soak ? "1" : "0",
  WEBVIEW2_USER_DATA_FOLDER: join(root, "WebView2"),
};
let db;
try {
  for (const file of ["DH.exe", "WebView2Loader.dll"])
    if (existsSync("DH-Windows/" + file))
      copyFileSync("DH-Windows/" + file, join(root, file));
  mkdirSync(join(root, "data"));
  db = new DatabaseSync(join(root, "data", "dh.sqlite"), { timeout: 2000 });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const model = {
    id: "bench",
    name: "Loopback",
    protocol,
    template: "claude",
    model_template: "codex",
    ...(magpie ? { connector: "magpie" } : {}),
    model: magpie ? "group/daily" : "test",
    url: `http://127.0.0.1:${server.address().port}/v1`,
    limit: long ? 1000000 : 65536,
    output: long ? 65536 : 16384,
    parallel: 8,
    stream: true,
    effort: "high",
  };
  db.exec(
    "CREATE TABLE config(id INTEGER PRIMARY KEY, data TEXT NOT NULL); PRAGMA user_version=4",
  );
  db.prepare("INSERT INTO config VALUES(1,?)").run(
    JSON.stringify({
      models: [model],
      default: model.id,
      theme: "system",
      prefs: {
        locale: "zh",
        ui_size: 13,
        appearance: { content_size: 13 },
        code_size: 15,
        retries: 0,
        files_only: true,
        permission: "read",
      },
    }),
  );
  if (long) seedHistory(db);
  const ps = spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-File", "scripts/windows-load.ps1"],
    { env, stdio: "inherit", windowsHide: true },
  );
  const [code] = await once(ps, "exit");
  if (code !== 0)
    console.error(
      "Last records in isolated fixture:",
      db
        .prepare(
          "SELECT sid,kind,length(body) AS chars,CASE WHEN kind IN ('error','interrupted') THEN substr(body,1,240) END AS problem FROM messages ORDER BY id DESC LIMIT 10",
        )
        .all(),
    );
  assert.equal(code, 0, "desktop run failed");
  assert.equal(sessions.size, total);
  if (!long) {
    const unseen = db
      .prepare("SELECT count(*) AS n FROM sessions WHERE unread=1")
      .get().n;
    // If the test desktop is unfocused, the selected chat is also unread.
    assert.ok(
      unseen === total - 1 || unseen === total,
      "incorrect background completion count " + unseen,
    );
    console.log(
      `PASS: ${unseen} distinct unread chat completions persisted by WebView2`,
    );
  }
  if (long) {
    const saved = db
      .prepare(
        `
      SELECT b.sid, m.body FROM turn_bookmarks b JOIN messages m ON m.id=b.message
      ORDER BY b.message
    `,
      )
      .all();
    assert.deepEqual(
      saved.map(({ sid, body }) => ({ sid, body })),
      [
        { sid: "bench-7", body: "bench-7 question 8000" },
        { sid: "bench-7", body: "bench-7 question 10000" },
      ],
    );
    console.log(
      "PASS: the WebView bookmark persisted the exact historical user message in SQLite",
    );
  }
  const { prefs } = JSON.parse(
    db.prepare("SELECT data FROM config WHERE id=1").get().data,
  );
  assert.deepEqual(
    [prefs.ui_size, prefs.appearance.content_size, prefs.code_size],
    [14, 14, 15],
  );
  console.log(
    "PASS: 14 px desktop defaults preserve the custom code font size",
  );
  const usage = db
    .prepare(
      "SELECT sum(tokens) AS tokens, sum(reported) AS reported, sum(requests) AS requests, sum(cache_input) AS input, sum(cache_hits) AS hits, sum(cache_reports) AS reports FROM model_usage",
    )
    .get();
  assert.equal(usage.tokens, total * 1250);
  assert.equal(usage.reported, total);
  assert.equal(usage.requests, total);
  assert.deepEqual(
    [usage.input, usage.hits, usage.reports],
    [500 * total, 300 * total, total],
  );
  console.log(
    `PASS: ${protocol} usage trailers: exact simulated input and cached token counts in SQLite`,
  );
  if (magpie) {
    assert.equal(catalogs, 1);
    assert.equal(probes, 1);
    assert.equal(affinities.size, total + 1);
  }
  console.log(
    magpie
      ? "PASS: Magpie, 8 separate affinity tokens and 10,000 reported tokens"
      : "PASS: model-specific UA replaces connection template and default, 8 usage trailers = 10,000 tokens",
  );
  const rows = db
    .prepare(
      `SELECT u.body AS prompt, a.body AS reply, a.activity
       FROM messages u JOIN messages a ON u.sid=a.sid AND u.job=a.job
       WHERE u.kind='user' AND a.kind='assistant'`,
    )
    .all();
  assert.equal(rows.length, total);
  assert.deepEqual(new Set(rows.map((row) => row.prompt)), sessions);
  for (const { prompt, reply, activity } of rows) {
    assert.ok(
      reply === prompt + "\n" + part.repeat(120) + suffix(prompt),
      `Incomplete or mismatched answer: ${prompt}`,
    );
    const meta = JSON.parse(activity);
    assert.equal(meta.gateway, magpie);
    assert.equal(meta.target, magpie ? "group/daily" : "Loopback/test");
    assert.equal(meta.requests, 1);
    assert.equal(meta.protocol, protocol);
    if (magpie) assert.equal(meta.member, "test/member");
    assert.equal(meta.summary, publicNote(prompt));
    assert.equal(meta.thinking, true);
    assert.equal(meta.streamed, true);
    assert.ok(Number.isInteger(meta.wait) && meta.wait >= 0);
    assert.ok(Number.isInteger(meta.elapsed) && meta.elapsed > meta.wait);
  }
  assert.equal(
    db
      .prepare(
        "SELECT count(*) AS n FROM messages WHERE instr(body,'private-fixture') OR instr(activity,'private-fixture')",
      )
      .get().n,
    0,
  );
  console.log(
    `PASS: ${protocol}, exact per-chat public summaries, elapsed vs first output, no private marker in stored messages or activity`,
  );
  console.log(
    `PASS: ${protocol}, ${total} independent desktop chats, 120 streamed chunks each, ${Buffer.byteLength(rows[0].reply)} bytes in first answer, replies match exactly`,
  );
} finally {
  server.closeAllConnections();
  server.close();
  db?.close();
  // WebView2 helpers can outlive the main process and keep profile files open briefly.
  for (let attempt = 0; ; attempt++) {
    await wait(400);
    try {
      rmSync(root, { recursive: true, force: true });
      break;
    } catch (e) {
      if (attempt >= 24 || !["EBUSY", "ENOTEMPTY", "EPERM"].includes(e.code))
        throw e;
    }
  }
}
