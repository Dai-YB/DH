// Exercise production chunks in an isolated browser with a local, in-memory Tauri bridge.
import assert from "node:assert/strict";

import { chromium } from "playwright-core";
import { preview } from "vite";

function bridge() {
  const remote = [];
  const project = { id: "p", name: "项目一", path: "D:\\临时项目", host: "" };
  const make = (id, title, pid = "", archived = false) => ({
    id,
    title,
    project: pid,
    archived,
    model: "a",
    pending: 0,
    running: false,
    paused: false,
    unread: false,
    pinned: false,
    effort: null,
  });
  const sessions = [
    make("one", "第一条"),
    make("two", "第二条"),
    make("three", "项目聊天", "p"),
    make("four", "项目归档", "p", true),
    make("five", "独立归档", "", true),
  ];
  sessions[1].unread = true;
  let config = {
    theme: "system",
    shortcut: "",
    prefs: {
      code_size: 13,
      locale: "zh",
      ui_size: 14,
      smart_teams: true,
      permission: "ask",
      code_font: "Consolas",
      delivery: "queue",
      code_theme: "auto",
    },
    models: ["a", "b"].map((id) => ({
      id,
      provider: "provider",
      name: "测试提供商",
      url: "http://127.0.0.1:3425",
      limit: 65536,
      output: 4096,
      parallel: 2,
      stream: true,
      model: `model-${id}`,
      protocol: "chat",
      effort: "",
      tools: true,
    })),
    default: "a",
    routes: {},
    delegates: false,
    child_limit: 2,
    extensions: [],
  };
  window.calls = [];
  Object.defineProperty(navigator, "clipboard", {
    value: {
      writeText: async (text) => {
        window.lastCopy = text;
      },
    },
  });

  let personal = null;
  const notes = new Map();
  const taskId = "ee28349e-bbcf-419c-b9c7-a23556f14c89";
  window.isTauri = true;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  const callbacks = [],
    listeners = new Map();
  window.setSteps = (states) => {
    const titles = [
      "核对项目依赖与入口",
      "完成文件修改并运行本地测试",
      "审查变更，核对回归结果",
      "汇总修改和验证结果",
    ];
    window.todos = states.map((status, i) => ({
      id: i + 1,
      job: "a",
      status,
      role: ["explore", "coder", "reviewer", "summary"][i],
      ...(i === 1 ? { branch: "dh/example", tree: "tree", messages: 2 } : {}),
      title: titles[i],
      after: i ? [i] : [],
    }));
    listeners.get("changed")({ payload: "one" });
  };
  window.pushPreview = (sid, revision, text) => {
    window.preview = { sid, revision, text };
    listeners.get("delta")({ payload: { sid } });
  };
  window.seedQueue = () => {
    window.testQueue = ["原排队消息", "第二条排队消息"].map((body, i) => ({
      body,
      id: "queued-" + i,
      status: "queued",
      model: "a",
      role: "",
      permission: "ask",
    }));
    listeners.get("changed")({ payload: "one" });
  };
  window.finishTask = (sid) =>
    listeners.get("task-completed")({ payload: { sid, ok: true } });
  window.pushChunk = (d) => listeners.get("delta")({ payload: d });
  window.phoneTransition = (next) => {
    Object.assign(window.shared,next);
    listeners.get("phone-status")({payload:next});
  };
  window.requestClose = () => listeners.get("tauri://close-requested")({});
  let approval;
  window.askWindow = (id) => {
    approval = id;
    listeners.get("changed")({ payload: "one" });
  };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" } },
    transformCallback: (fn) => callbacks.push(fn) - 1,
    unregisterCallback: () => {},
    async invoke(command, { cmd, p, event, handler } = {}) {
      if (command === "plugin:event|listen")
        listeners.set(event, callbacks[handler]);
      if (
        command === "plugin:window|minimize" ||
        command === "plugin:window|close"
      )
        window.calls.push({ cmd: command, p: {} });
      if (command !== "dh") return 1;
      p = JSON.parse(JSON.stringify(p));
      window.calls.push({ cmd, p });
      if (cmd === "storage_paths") return {rollout:"C:\\DH\\rollout",log:"C:\\DH\\log",cache:"C:\\DH\\cache",today:"C:\\DH\\log\\dh-2026-12-30.jsonl"};
      if (cmd === "trace_export") return {path:"C:\\DH\\rollout\\session-"+p.sid+".jsonl",rows:2,clipped:false};
      if (cmd === "trace_reference") return {text:'{"kind":"progress","body":"已检查目录"}\n{"kind":"tool","activity":{"name":"read_file"}}\n',clipped:true};
      if (cmd === "trace_clear_cache") return {removed:1};
      if (cmd === "phone") {
        if (p.action === "open_login" || p.action === "open_workspace") {
          if (window.phoneOpenFails)
            throw Error("https://example.invalid/?token=private-browser-error");
          return null;
        }
        if (p.action === "start")
          window.shared = {
            ...p,
            active: true,
            url: "https://v3.agents-anywhere.com/authorize?code=TEST",
            code: "TEST",
            seconds: 600,
          };
        if (p.action === "approve")
          Object.assign(window.shared, { approved: true, paired: true, remembered:window.shared.remember });
        if (p.action === "share_outputs" && window.shared.account === p.account)
          window.shared.outputs = p.enabled;
        if (p.action === "stop") window.shared = null;
        return structuredClone(window.shared || { active: false });
      }
      if (window.longHistory && ["one", "two"].includes(p.sid)) {
        const total = 20000;
        const fragment = (i) =>
          (p.sid === "two" ? "B" : "") +
          `${i}:` +
          "中🌿".repeat(4600) +
          `DONE-${p.sid}-${i}`;
        if (cmd === "latest_reply")
          return Array.from({ length: 64 }, (_, i) => fragment(i)).join("");
        if (cmd === "message_part") {
          if (p.id !== total) throw Error("wrong message");
          if (p.whole)
            return Array.from({ length: 64 }, (_, i) => fragment(i)).join("");
          return fragment(p.part);
        }
        if (cmd === "turns") {
          const start = Math.min(
            9745,
            Math.floor((p.anchor ?? total) / 2) - 127,
          );
          return Array.from({ length: 256 }, (_, i) => ({
            id: (start + i) * 2 - 1,
            number: start + i,
            label: `Prompt ${start + i}`,
          }));
        }
        if (cmd === "page" || cmd === "window") {
          const first = p.from ?? (p.before ?? total + 1) - 32;
          const items = Array.from({ length: 32 }, (_, i) => {
            const id = first + i;
            if (id === total)
              return { id, kind: "assistant", body: fragment(0), parts: 64 };
            if (id === total - 2)
              return {
                id,
                kind: "assistant",
                body: "```ts\n" + "const x = '🌿';\n".repeat(3500) + "```",
              };
            if (id === total - 4)
              return {
                id,
                kind: "assistant",
                body:
                  "x|".repeat(800) +
                  "\n" +
                  "---|".repeat(800) +
                  "\n" +
                  "a|b\n".repeat(1000),
              };
            if (id >= total - 30 && id % 2 === 0)
              return {
                id,
                kind: "assistant",
                body: `Message ${id} ` + "长对话 🌿".repeat(1400),
              };
            return {
              id,
              kind: id % 2 ? "user" : "assistant",
              body: `Message ${id}`,
            };
          });
          return {
            items,
            queue: [],
            more: p.from ? first + 31 < total : first > 1,
            earlier: first > 1,
          };
        }
      }
      switch (cmd) {
        case "taskbar_badge":
        case "attention":
          return null;
        case "chat_folder":
          return p.clear ? "" : "D:\\测试 文件夹";
        case "platform":
          return {
            output_dir: "C:\\Users\\Alex\\.dh\\workspace\\default",
            os: "windows",
            shell: "PowerShell",
            version: "test",
            updates: true,
          };
        case "browser":
          return p.op === "screenshot" ? { jpeg: "/9j/2Q==" } : null;
        case "web_open":
          return null;
        case "web_fetch":
          return {
            url: p.url,
            title: "独立阅读",
            text: "来源正文",
            truncated: false,
          };
        case "update_check":
          if (p.confirming && window.updateCase === "offline")
            throw Error("更新源不可达");
          if (p.confirming && window.updateCase === "withdrawn")
            window.update = null;
          if (p.confirming && window.updateCase === "changed")
            window.update = {
              ...window.update,
              version: "0.3.0",
              ready: false,
            };
          return structuredClone(window.update ?? null);
        case "update_status":
          return structuredClone(window.update ?? null);
        case "update_download":
          if (window.updateCase === "hold")
            await new Promise((resolve) => (window.finishUpdate = resolve));
          window.update.ready = true;
          return structuredClone(window.update);
        case "update_install":
          if (window.updateCase === "busy") throw Error("仍有任务运行中");
          if (window.updateCase === "corrupt") {
            window.update.ready = false;
            throw Error("更新包校验失败，未执行更新");
          }
          return;
        case "workflow_preview":
          if (p.source === "bad.flow.json") throw Error("工作流 JSON 格式错误");
          return [
            { role: "explore", prompt: "梳理项目入口和风险", after: [] },
            {
              role: "coder",
              prompt: "根据上一步结果落实修改",
              after: [0],
              scope: "src",
            },
            { role: "reviewer", prompt: "核对变更与回归测试", after: [0, 1] },
          ];
        case "import_preview":
          return [{ kind: "user", body: "preview-only" }];
        case "config":
          return structuredClone(config);
        case "preferences":
          Object.assign(config, p);
          return;
        case "hide_to_tray":
        case "exit_app":
          return;
        case "probe":
          if (window.stallProbe && p.model.model === "model-a")
            await new Promise((resolve) => (window.releaseProbe = resolve));
          return `成功 · ${p.model.model}`;
        case "probe_tools":
          return "工具通过 · " + p.model.model;
        case "skill_install":
          return {
            name: "review",
            body: "Draft skill instructions",
            source: p.url,
          };
        case "magpie_detect":
          return {
            found: true,
            url: "http://127.0.0.1:3425/v1",
            requires_key: false,
            models: ["studio/code", "group/daily"],
          };
        case "models":
          if (p.model.connector === "magpie")
            return {
              base: p.model.url,
              models: ["studio/code", "models/flash", "group/daily"],
              metadata: { "group/daily": { limit: 128000, output: 2048 } },
            };
          return {
            base: p.model.url,
            models: [
              "model-a",
              "model-b",
              "model-c",
              "old-model",
              "gpt-6.3-astra",
            ],
            metadata: {
              "model-c": { limit: 262144 },
              "old-model": { date: "2025-12-31" },
            },
          };
        case "save":
          config = structuredClone(p.settings);
          return structuredClone(config);
        case "request_presets":
          return [
            ["dh", "DH", "DH/0.1.0"],
            ["codex", "Codex CLI", "Codex-CLI-compatible/0.180.0"],
            ["claude", "Claude Code", "Claude-Code-compatible/2.1.358"],
            [
              "claude-vscode",
              "Claude Code · VS Code",
              "Claude-Code-VSCode-compatible/2.1.358",
            ],
            ["gemini", "Gemini CLI", "Gemini-CLI-compatible/0.74.1"],
            [
              "antigravity",
              "Antigravity CLI",
              "Antigravity-CLI-compatible/1.6.4",
            ],
          ].map(([id, name, ua]) => ({
            name,
            id,
            ua,
            headers: {},
            parallel_tools: null,
          }));
        case "project": {
          const entry = { id: "remote", name: "远程工作台", ...p.item };
          remote.push(entry);
          return entry;
        }
        case "ssh_check":
          return p.item.path;
        case "tool_output":
          return `sample file text
完整结果`;
        case "index":
          return structuredClone({ projects: [project, ...remote], sessions });
        case "turn_preview":
          if (p.id === 1 && window.streamingTurn)
            return {
              prompt: "测试消息",
              reply: window.finishedReply?.slice(0, 440) ?? null,
              running: !window.finishedReply,
            };
          if (p.id === -16 && window.holdTurn)
            await new Promise((resolve) => (window.releaseTurn = resolve));
          return {
            prompt:
              p.id === 1 ? "测试消息".repeat(40) : `之前的问题 ${p.id + 23}`,
            reply:
              p.id === -16
                ? "旧轮次延迟回复"
                : "已核对 result.json 和运行记录，**评分结果与原始数据一致**。完整的检查过程和相关文件保留在本轮会话中。若要复查某次运行，可以从历史记录中找到对应的任务，查看当时的输入和结果。",
            running: false,
          };
        case "turn_bookmark":
          window.savedTurn = p.saved ? p.id : null;
          return p.saved;
        case "turn_bookmarks":
          return window.savedTurn == null
            ? []
            : [
                {
                  id: window.savedTurn,
                  label: `之前的问题 ${window.savedTurn + 23}`,
                },
              ];
        case "turns":
          return p.sid === "one"
            ? [
                ...Array.from({ length: 23 }, (_, i) => ({
                  id: i - 22,
                  label: `之前的问题 ${i + 1}`,
                })),
                { id: 1, label: "测试消息" },
              ]
            : [];
        case "window":
          return {
            items: [
              { id: p.from, kind: "user", body: "已定位历史问题", time: 1 },
              {
                id: p.from + 1,
                kind: "assistant",
                body: "之前的消息正文",
                time: 1,
              },
            ],
            more: true,
          };
        case "share_preview":
          return {
            text: "## 我\n\n测试消息\n\n## 助手\n\n完整回复 🌱",
            count: 2,
            last: 424,
          };
        case "share_publish":
          return "ab12345678901234";
        case "share_save":
          return true;
        case "usage": {
          const today = "2026-12-25";
          const count = 52 * 7 + 5; // Friday
          const a = Array.from(
            { length: 65 },
            (_, i) => ((i * 149) % 401) * 12,
          );
          const b = Array.from({ length: 30 }, (_, i) => i * 230);
          const sum = (points) => points.reduce((n, v) => n + v, 0);
          const chart = (range) => {
            const models = [a, b]
              .map((src, i) => {
                const points = src.slice(-range);
                return {
                  provider: "本地模拟",
                  model: i ? "模型 B" : "模型 A",
                  points,
                  total: sum(points),
                  other: 0,
                };
              })
              .sort((x, y) => y.total - x.total);
            return {
              models,
              chart_peak: Math.max(...models.flatMap((m) => m.points)),
              chart_total: sum(models.map((m) => m.total)),
            };
          };
          const days = a.map((v, i) => ({
            index: count - 65 + i,
            tokens: v + (b[i - 35] || 0),
            reported: i >= 35 ? 2 : 1,
            requests: i >= 35 ? 2 : 1,
          }));
          const activity = days.map((d) => d.tokens);
          const weekly = Array(53).fill(0);
          for (const d of days) weekly[Math.floor(d.index / 7)] += d.tokens;
          let cumulative = 0;
          return {
            today,
            days,
            count,
            weeks: weekly.map((value) => [value, (cumulative += value)]),
            peaks: [
              Math.max(...activity),
              Math.max(...weekly),
              sum(activity),
            ],
            totals: {
              tokens: sum(activity),
              peak: Math.max(...activity),
              reported: 95,
              requests: 95,
              streak: 65,
              longest_streak: 65,
            },
            ...chart(30),
            recent: chart(7),
            longest: 35721000,
            cache: { hits: 700, input: 1000, reports: 2 },
          };
        }
        case "artifact_read":
          if (p.message === 3) return "本地文本";
          return '<!doctype html><meta http-equiv="refresh" content="0;url=https://invalid.example/redirect"><style>h1{color:navy}</style><h1>会话作品</h1><svg viewBox="0 0 20 20"><circle cx="8" cy="8" r="6"><animate attributeName="cx" from="4" to="16" dur="2s" repeatCount="indefinite"/><animate attributeName="href" to="https://invalid.example/blocked"/></circle></svg><script>parent.alert(1)</script><img src="https://invalid.example/blocked"><a href="https://invalid.example/">站点</a>';
        case "output_location":
          if (p.action === "image")
            return "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
          return "C:\\Users\\Alex\\.dh\\workspace\\default\\会话\\任务\\我的 页面.html";
        case "artifact_export":
          return false;
        case "page":
          if (window.testTimeline && p.sid === "two")
            return {
              more: false,
              queue: [],
              items: [
                { id: 1, kind: "user", body: "检查构建结果" },
                {
                  id: 2,
                  kind: "progress",
                  job: "job",
                  body: "我会先查项目配置，再验证修改。",
                },
                ...["成员 #1", "成员 #2"].map((name, i) => ({
                  id: 3 + i,
                  kind: "tool",
                  job: "job",
                  label: "协作消息",
                  body: "核对构建配置",
                  activity: {
                    name: "member_brief",
                    ok: true,
                    description: "已向" + name + " 发送消息",
                  },
                })),
                ...["git status -sb", "npm run build", "npm test"].map(
                  (command, i) => ({
                    id: 5 + i,
                    kind: "tool",
                    job: "job",
                    label: "shell",
                    body: "检查通过",
                    activity: { name: "shell", command, ok: true },
                  }),
                ),
                {
                  id: 8,
                  kind: "progress",
                  job: "job",
                  body: "构建和测试通过了。我再核对一下改动范围。",
                },
                {
                  id: 9,
                  kind: "tool",
                  job: "job",
                  body: "diff",
                  activity: {
                    name: "edit_file",
                    path: "src/diagram.svg",
                    ok: true,
                    added: 2,
                    removed: 1,
                  },
                },
              ],
            };
          if (window.testArtifacts && p.sid === "two")
            return {
              more: false,
              queue: [],
              items: [
                { id: 1, kind: "user", body: "生成页面", time: 1 },
                ...["我的 页面.html", "说明.txt"].map((path, i) => ({
                  id: i + 2,
                  job: "file",
                  kind: "tool",
                  label: "save_artifact",
                  time: 2,
                  body: "已核对",
                  activity: {
                    name: i === 0 ? "save_artifact" : "write_file",
                    storage: i === 0 ? "output" : "folder",
                    ok: true,
                    artifact: i === 0 ? "v0" : undefined,
                    owner: "two",
                    path,
                    bytes: 256,
                  },
                })),
                {
                  id: 4,
                  job: "file",
                  kind: "assistant",
                  time: 3,
                  body: "已生成 [点击查看或下载 HTML 动画](sandbox:/mnt/data/我的%20页面.html?download=1)，附说明.txt。",
                },
              ],
            };
          if (window.failedRequest && p.sid === "one")
            return {
              items: [
                { id: 1, kind: "user", job: "http", body: "给我画一个鹈鹕骑自行车，要动态 SVG，输出为 HTML" },
                ...(window.failedRequest === "tool"
                  ? [{ id: 2, kind: "tool", job: "http", body: "ok", activity: { name: "shell", ok: true } }]
                  : []),
                { id: 3, kind: "error", job: "http", body: window.failureReason || "模型请求未完成: HTTP 403 · POST /v1/responses：Magpie 或上游拒绝了请求，请检查网关访问范围、模型或路由组授权以及 Magpie 请求记录", activity: { requests: 1 } },
              ],
              more: false,
              queue: [],
            };
          if (window.resuming && p.sid === "one" && p.last != null)
            return { unchanged: true, todos: [], queue: [] };
          if (
            (window.finishedReply && p.sid === "one") ||
            (window.projectReply && p.sid === "three")
          )
            return {
              items: [
                { id: 1, kind: "user", body: "测试消息" },
                {
                  id: 6,
                  kind: "assistant",
                  body: window.projectReply ?? window.finishedReply,
                },
              ],
              more: false,
              queue: [],
            };
          return {
            goal:
              approval === "ask" && p.sid === "one"
                ? { text: "确认检查范围", state: "active", updated: 1 }
                : null,
            todos: p.sid === "one" ? window.todos : [],
            items: [
              {
                id: 1,
                kind: "user",
                body:
                  window.calls.find(
                    (c) => c.cmd === "send" && c.p.sid === p.sid,
                  )?.p.body ?? "测试消息",
                time: 1,
              },
              ...(p.sid === "one" ||
              p.sid === "forked" ||
              (p.sid === "three" && window.testDelivery)
                ? [
                    {
                      id: 1.5,
                      job: "a",
                      kind: "progress",
                      body: "先检查聊天工具栏的样式，再运行界面测试。",
                      activity: {
                        summary: "需要兼顾键盘操作和窄窗口下的布局。",
                        thinking: true,
                      },
                    },
                    {
                      id: 2,
                      job: "a",
                      kind: "tool",
                      label: "model-a · read_file",
                      activity: {
                        more: true,
                        wait: 1200,
                        name: "read_file",
                        path: "src/style.css",
                        ok: true,
                      },
                      body: "sample file text",
                    },
                    {
                      id: 3,
                      job: "a",
                      kind: "tool",
                      label: "model-a · shell",
                      activity: {
                        wait: 900,
                        name: "shell",
                        command: "Write-Output OK",
                        project: "p",
                        duration: 1240,
                        ok: true,
                      },
                      body: 'OK https://github.com/Dai-YB/DH/releases\n"dist/测试 文件.html" release/test.zip ../private.txt https://user:password@invalid.example/',
                    },
                    {
                      id: 4,
                      job: "a",
                      kind: "tool",
                      label: "model-a · write_file",
                      activity: {
                        wait: 1600,
                        name: "write_file",
                        project: "p",
                        path: "src/ChatControls.tsx",
                        ok: true,
                        added: 12,
                        removed: 2,
                      },
                      body: "diff text",
                    },
                    {
                      id: 5,
                      job: "a",
                      kind: "assistant",
                      label: "model-a",
                      activity: {
                        wait: 1100,
                        elapsed: 70150,
                        requests: 2,
                        target: "group/daily",
                        gateway: true,
                        member: "studio/code",
                        protocol: "chat",
                        thinking: true,
                        summary: "界面测试通过，快捷键保持不变。",
                      },
                      body: [
                        "已更新 **聊天工具栏**，并保留原来的快捷键。",
                        "",
                        String.raw`公式 \(E=mc^2\)，行内 $x_i$，金额 $20 和 $30。`,
                        "",
                        "$$",
                        String.raw`\frac{1}{\sqrt{2}}`,
                        "$$",
                        "",
                        String.raw`\[\sum_{j=1}^{5}j\]`,
                        "",
                        "原样 `$x_i$` 与 " + String.raw`\(\unknownmacro{1}\)`,
                        "",
                        "```rust",
                        'fn main() { println!("代码 <test>"); }',
                        "```",
                        "",
                        "```powershell",
                        'Write-Output "你好"',
                        "```",
                        "",
                        "|字段|值|",
                        "|---|---|",
                        "|模式|只读|",
                      ].join(String.fromCharCode(10)),
                    },
                  ]
                : []),
            ],
            queue:
              p.sid === "one" && window.testQueue
                ? structuredClone(window.testQueue)
                : [],
            more: false,
          };
        case "delta": {
          const snapshot = window.preview;
          if (snapshot?.sid !== p.sid) return null;
          const bytes = new TextEncoder().encode(snapshot.text);
          const from = p.revision === snapshot.revision ? p.offset : 0;
          return {
            phase: "正在生成",
            revision: snapshot.revision,
            from,
            size: bytes.length,
            part: new TextDecoder().decode(bytes.slice(from)),
          };
        }
        case "search":
          return p.term === "正文关键词" ? ["two"] : [];
        case "window_choices":
          return [{ title: "临时窗口", pid: 42, window: 1234, born: "100" }];
        case "approve":
          window.askWindow(p.allow && p.id !== "ask" ? "next" : null);
          return null;
        case "live":
          if (window.resuming && p.sid === "one")
            return {
              phase: "正在思考",
              running: "active-one",
              revision: 6,
              text: "",
              elapsed: window.resuming,
              summary: "核对接口和返回数据",
              requests: [],
              waiting: [],
            };
          return {
            phase: null,
            text: null,
            running: null,
            requests:
              p.sid === "one" && approval
                ? [
                    {
                      id: approval,
                      kind: approval === "ask" ? "ask" : undefined,
                      title:
                        approval === "ask"
                          ? "检查范围？"
                          : "电脑操作 · 仅限本次",
                      detail:
                        approval === "long-review"
                          ? "请核对授权内容\n".repeat(100)
                          : approval,
                      project: "",
                      window: !["ask", "long-review", "short-review"].includes(
                        approval,
                      ),
                    },
                  ]
                : [],
            waiting: [],
          };
        case "delete_archived": {
          for (const id of p.ids) {
            const at = sessions.findIndex(
              (s) =>
                s.id === id &&
                s.archived &&
                (p.project === null || p.project === s.project),
            );
            if (at < 0) throw Error("unexpected archive scope");
            sessions.splice(at, 1);
          }
          return;
        }
        case "session": {
          const i = sessions.findIndex((s) => s.id === p.sid),
            s = sessions[i];
          if (p.op === "fork") {
            sessions.push(make("forked", "分支 · 第一条"));
            return "forked";
          }
          if (p.op === "delete") sessions.splice(i, 1);
          if (p.op === "archive" || p.op === "restore")
            s.archived = p.op === "archive";
          if (p.op === "dispatch") s.auto_delegate = p.value;
          if (p.op === "pin") s.pinned = p.value;
          if (p.op === "unread") s.unread = p.value;
          if (p.op === "rename") s.title = p.title;
          if (p.op === "compact") return "压缩完成";
          return null;
        }
        case "memory": {
          const key = p.scope === "global" ? "global" : `project-${p.project}`;
          if ("text" in p) {
            if ((notes.get(key) ?? null) !== p.old) throw Error("记忆已变更");
            if (p.text.trim()) notes.set(key, p.text);
            else notes.delete(key);
          }
          return { text: notes.get(key) ?? null, path: `memory/${key}.md` };
        }
        case "personalization":
          if ("text" in p) {
            if (p.old !== personal) throw Error("指令已变更");
            personal = p.text;
          }
          return { text: personal, path: "D:\\DH 测试\\AGENTS.md" };
        case "latest_job":
          return taskId;
        case "history_export": {
          if (p.lookup && !["one", taskId].includes(p.lookup))
            throw Error("本机未找到对应会话或任务");
          const job =
            p.job || (p.latest || p.lookup === taskId ? taskId : null);
          return {
            sid: p.sid || "one",
            job,
            project: "独立会话",
            title: "第一条",
            count: 2,
            text: `> DH 历史引用 · 第一条\n> ${job ? "任务日志样例" : "会话记录样例"}\n> 已验证文件保存`,
          };
        }
        case "trajectory":
          return {
            items: [
              {
                id: 6,
                kind: "tool",
                label: "read_file",
                body: "临时文件",
                job: taskId,
                time: 1,
                length: 4,
              },
            ],
            more: false,
          };
        case "list":
          return [{ name: "sample.txt", dir: false }];
        case "code_search":
          return {
            files: 1,
            hits: [
              { path: "demo.cpp", line: 2, column: 6, text: "🌿中文 hello" },
            ],
            truncated: false,
          };
        case "code_intel":
          return {
            server: "clangd",
            hits: [{ line: 1, column: 5, text: "hello" }],
            truncated: false,
          };
        case "stop_child":
          return null;
        case "read":
          return p.path === "demo.cpp" ? "int hello;\n🌿中文 hello" : "test";
        case "member_details":
          return {
            prompt: "核对活动费用",
            receipts: "",
            messages: [{ from: 1, to: p.idx, text: "场地报价已确认" }],
          };
        case "member_brief":
          return null;
        case "child_runs":
          return [
            {
              origin: "original",
              attempt: "a",
              idx: 3,
              role: "reviewer",
              title: "审查变更",
              status: "failed",
              model: "a",
              permission: "full",
              ready: true,
              receipts: "读取 sample.txt",
            },
            {
              origin: "original",
              attempt: "a",
              idx: 4,
              role: "summary",
              title: "汇总结果",
              status: "skipped",
              model: "a",
              permission: "read",
              ready: false,
            },
          ];
        case "resume_child":
          return null;
        case "worktree_add": {
          const tree = {
            id: "tree",
            source: "p",
            branch: "dh/smoke",
            base: "abc12345",
            host: "",
            name: "项目一 · dh/smoke",
            path: "D:\\test\\tree",
          };
          remote.push(tree);
          return structuredClone(tree);
        }
        case "worktree_remove":
          remote.splice(
            remote.findIndex((t) => t.id === p.project),
            1,
          );
          return { source: "p", branch: "dh/smoke" };
        case "git":
          return "## main";

        case "send": {
          let s = sessions.find((s) => s.id === p.sid);
          if (!s) {
            s = make(p.sid, "新任务", p.project);
            sessions.push(s);
          }
          if (s.running) s.pending++;
          else {
            s.running = true;
            s.job = p.id;
          }
          return;
        }
        case "queue":
          if (window.testQueue && p.sid === "one" && p.id) {
            const items = window.testQueue;
            const at = items.findIndex((q) => q.id === p.id);
            const item = items[at];
            if (p.op === "hold") {
              item.status = "held";
              return item.body;
            }
            if (p.op === "release" || p.op === "save") {
              if (p.op === "save") item.body = p.body;
              item.status = "queued";
            } else if (p.op === "first" || p.op === "move") {
              items.splice(at, 1);
              items.splice(
                p.op === "first"
                  ? 0
                  : items.findIndex((q) => q.id === p.before),
                0,
                item,
              );
            } else if (p.op === "remove" || p.op === "side") {
              items.splice(at, 1);
              if (p.op === "side") {
                sessions.push(make("side-session", item.body));
                listeners.get("changed")({ payload: p.sid });
                return "side-session";
              }
            }
            return;
          }
          sessions.find((s) => s.id === p.sid).paused = p.op === "pause";
          return;
        case "stop":
          sessions.find((s) => s.id === p.sid).running = false;
          return;
        default:
          throw Error(`Unexpected request: ${cmd}`);
      }
    },
  };
}

const browser = await chromium.launch({
  channel: process.env.DH_TEST_BROWSER || "msedge",
  headless: true,
});
let server;
try {
  server = await preview({
    configFile: false,
    preview: { host: "127.0.0.1", port: 0 },
  });
  const base = `http://127.0.0.1:${server.httpServer.address().port}`;
  const page = await browser.newPage({
    viewport: { width: 1320, height: 900 },
  });
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(String(e));
    console.error(e);
  });
  page.on("dialog", (d) => {
    errors.push(d.message());
    void d.dismiss();
  });
  await page.route("**/*", (r) =>
    r
      .request()
      .url()
      .startsWith(base + "/")
      ? r.continue()
      : r.abort(),
  );
  await page.addInitScript(bridge);
  await page.goto(base);
  const setting = (name) => page.getByLabel(name, { exact: true });
  const button = (name, container = page) =>
    container.getByRole("button", { name, exact: true });
  const click = (name, container) => button(name, container).click();
  const chooseView = async (name) => {
    await click("视图", page.locator(".titlebar"));
    await click(name, page.locator(".menu .popover"));
  };
  const title = (s) => page.getByTitle(s, { exact: true }).first().click();
  const row = (s) =>
    page
      .locator(".session-line")
      .filter({ has: page.getByText(s, { exact: true }) })
      .first();
  const menu = async (name) => {
    await row(name).locator("button.spacer").click({ button: "right" });
  };
  const calls = (cmd) =>
    page.evaluate(
      (cmd) => window.calls.filter((c) => c.cmd === cmd).map((c) => c.p),
      cmd,
    );
  const waitCall = (cmd) =>
    page.waitForFunction((cmd) => window.calls.some((c) => c.cmd === cmd), cmd);
  const escape = () => page.keyboard.press("Escape");
  const snapshot = async (name) => {
    if (process.env.DH_UI_SNAPSHOTS)
      await page.screenshot({
        path: process.env.DH_UI_SNAPSHOTS + "/" + name + ".png",
        animations: "disabled",
      });
  };
  const finish = (id) => page.evaluate((s) => window.finishTask(s), id);
  const waitBadge = (count) =>
    page.waitForFunction(
      (n) =>
        window.calls.filter((c) => c.cmd === "taskbar_badge").at(-1)?.p
          .count === n,
      count,
    );
  await row("第一条").click();
  await waitBadge(1);
  await finish("one");
  await finish("three");
  await waitBadge(2);
  await finish("three");
  await row("第二条").click();
  await waitBadge(1);
  await row("项目聊天").click();
  await waitBadge(0);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await finish("three");
  await waitBadge(1);
  await waitCall("attention");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await waitBadge(0);
  await click("设置");
  await finish("three");
  await waitBadge(1);
  await click("返回应用");
  await waitBadge(0);
  console.log(
    "PASS: completion badges deduplicate by session and clear on open, focus and return from settings",
  );
  const testRow = row("第二条");
  const quick = testRow.locator(".session-quick");
  await testRow.hover();
  await quick.getByTitle("置顶聊天").click();
  await quick.getByTitle("取消置顶").click();
  assert.equal((await calls("session")).at(-1).value, false);
  await testRow.locator("button.spacer").focus();
  await page.keyboard.press("Shift+F10");
  await page.locator(".session-actions").waitFor();
  await escape();
  await testRow.hover();
  await quick.getByTitle("归档聊天").hover();
  await snapshot("sidebar-hover");
  await quick.getByTitle("归档聊天").click();
  await testRow.waitFor({ state: "detached" });
  assert.equal((await calls("session")).at(-1).op, "archive");
  assert.equal(await row("项目聊天").locator("[aria-current=page]").count(), 1);
  console.log(
    "PASS: quick pin, unpin and archive, keyboard menu and current session preserved",
  );
  const sample = [
    "# 九、智能体工作报告",
    "> 本节为排版示例，用于检查正文、代码、表格与文件链接。",
    "### 文件变更",
    "已核对项目中的 **聊天工具栏**，使用 `read_file` 查看文件。请查阅 [GitHub](https://github.com) 和 [测试报告](D:/临时项目/资料/测试 文件.md)。",
    "",
    "| 文件 | 修改内容 | 新增 | 删除 |",
    "| --- | --- | ---: | ---: |",
    "| [src/Chat.tsx](src/Chat.tsx) | 消息渲染 | `+69` | `-12` |",
    "| [src/format.ts](src/format.ts) | 语法高亮 | `+38` | `-8` |",
    "| [styles.css](styles.css) | 字体与布局 | `+15` | `-3` |",
    "",
    "```ts",
    "interface AgentTask {",
    "  prompt: string;",
    "  completed: boolean;",
    "}",
    "",
    "const task: AgentTask = { prompt: '优化界面', completed: false };",
    "```",
    "### 检查结果",
    "- [x] 完成项目结构分析",
    "- [ ] 复核桌面应用界面",
    "",
    "[目录](D:/临时项目/) · [越界](../data.txt) · [其他项目](D:/外部/notes.md) · [下载 ZIP](release/demo.zip) · [查看截图](资料/测试 图.png) · [DH.exe](release/DH.exe)",
  ].join("\n");
  await page.evaluate((text) => (window.projectReply = text), sample);
  await row("第一条").click();
  await row("项目聊天").click();
  const projectLink = page.locator(
    '.project-source[data-path="资料/测试 文件.md"]',
  );
  await projectLink.waitFor();
  const md = page.locator("article.assistant .markdown").last();
  await md.locator(".hljs-keyword").first().waitFor();
  assert.equal(await md.locator(".project-source").count(), 8);
  assert.equal(await md.locator(".web-source").innerText(), "GitHub");
  assert.equal(
    await md.getByText("越界", { exact: true }).getAttribute("role"),
    null,
  );
  await projectLink.hover();
  assert.equal(
    await page.locator(".link-tooltip").textContent(),
    "D:\\临时项目\\资料\\测试 文件.md",
  );
  assert.equal(await page.locator(".project-bar > button.ellipsis").count(), 0);
  await snapshot("reference-links");
  const projectExe = md.locator('[data-path="release/DH.exe"]');
  assert.equal(await projectExe.getAttribute("data-icon"), "file");
  await projectExe.click({ button: "right" });
  const fileMenu = page.locator(".file-menu");
  await fileMenu.waitFor();
  assert.equal(await fileMenu.getByText("复制文件内容").count(), 0);
  await fileMenu.getByText("在文件夹中显示").click();
  assert.deepEqual((await calls("output_location")).at(-1), {
    project: "p",
    path: "release/DH.exe",
    action: "reveal",
  });
  await md.locator('[data-icon="image"]').click();
  await page.waitForFunction(
    () => document.querySelector(".artifact-image")?.naturalWidth === 1,
  );
  assert.deepEqual((await calls("output_location")).at(-1), {
    project: "p",
    path: "资料/测试 图.png",
    action: "image",
  });
  await click("放大预览");
  await click("还原预览");
  await click("更多打开方式");
  await fileMenu.waitFor();
  await escape();
  await click("关闭预览 测试 图.png");
  assert.equal(await page.locator(".artifact-image").count(), 0);
  console.log("PASS: preview tab, expand, restore, file menu and close");
  console.log(
    "PASS: project image preview, scoped EXE reveal without execution",
  );
  await page.mouse.move(0, 0);
  await md.locator("table").hover();
  await click("复制表格", md);
  assert.match(
    await page.evaluate(() => window.lastCopy),
    /src\/Chat.tsx\t消息渲染\t\+69\t-12/,
  );
  await click("展开表格", md);
  await page.locator(".table-dialog[open] table").waitFor();
  await escape();
  await md.locator("table").waitFor();
  const wrapButton = button("自动换行", md);
  await wrapButton.click();
  assert.equal(
    await md
      .locator("pre code")
      .evaluate((el) => getComputedStyle(el).whiteSpace),
    "pre-wrap",
  );
  await wrapButton.click();
  assert.equal(
    await md
      .locator("pre code")
      .evaluate((el) => getComputedStyle(el).whiteSpace),
    "pre",
  );
  await page.mouse.move(0, 0);
  if (process.env.DH_UI_SNAPSHOTS)
    await md.screenshot({
      path: process.env.DH_UI_SNAPSHOTS + "/typography.png",
      animations: "disabled",
    });
  await projectLink.click();
  await page.getByLabel("文件路径").waitFor();
  assert.equal(
    await page.getByLabel("文件路径").inputValue(),
    "资料/测试 文件.md",
  );
  await click("关闭工作区面板");
  console.log(
    "PASS: local and web links, anchors, tooltips, code wrapping and table controls",
  );
  const prompt = page.locator("#prompt");
  const longText = "正文🌿".repeat(700);
  await prompt.evaluate((box, text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    box.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, longText);
  await prompt.fill("请检查上面的内容");
  await page.locator(".paste-card").waitFor();
  await prompt.press("Enter");
  await waitCall("send");
  const submitted = await calls("send");
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].body, longText + "\n\n请检查上面的内容");
  await page.locator(".paste-card").waitFor({ state: "detached" });
  assert.equal(await prompt.inputValue(), "");
  console.log(
    "PASS: folded text and instructions submitted in order exactly once",
  );
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await click("设置");
  assert.equal(
    await page.locator(".view-preference,.terminal-pane,.agent-screen").count(),
    0,
  );
  assert.equal(await setting("智能体仅限项目文件").count(), 0);
  await snapshot("general");
  const outputSetting = page
    .locator(".setting-row")
    .filter({ hasText: "项目外聊天文件夹" });
  await outputSetting
    .getByText("C:\\Users\\Alex\\.dh\\workspace\\default")
    .waitFor();
  await click("更改", outputSetting);
  await click("选择目录", page.locator("dialog[open]"));
  await outputSetting.getByText("D:\\测试 文件夹").waitFor();
  await click("恢复默认", outputSetting);
  await click("恢复默认", page.locator("dialog[open]"));
  await outputSetting
    .getByText("C:\\Users\\Alex\\.dh\\workspace\\default")
    .waitFor();
  assert.deepEqual(await calls("chat_folder"), [
    { clear: false },
    { clear: true },
  ]);
  console.log("PASS: per-user workspace, change folder and restore default");
  await click("返回应用");
  await prompt.fill("请帮我排查");
  await click("设置");
  await page.locator(".storage-manage").click();
  {
  const panel = page.locator("#storage-panel");
  await page.locator("#trace-source").selectOption("three");
  assert.equal(await page.locator('#trace-source option[value="four"]').count(),0);
  await click("生成并复制路径",panel);
  await panel.locator(".storage-file code").waitFor();
  assert.equal(await page.evaluate(()=>window.lastCopy),"C:\\DH\\rollout\\session-three.jsonl");
  await click("复制路径 · 当日日志",panel);
  await page.waitForFunction(()=>window.lastCopy.endsWith("dh-2026-12-30.jsonl"));
  await click("清理缓存",panel);
  await click("取消",page.locator("dialog[open]"));
  assert.equal((await calls("trace_clear_cache")).length,0);
  await click("清理缓存",panel);
  await click("清理缓存",page.locator("dialog[open]"));
  await waitCall("trace_clear_cache");
  await click("预览轨迹",panel);
  const excerpt=await panel.locator("pre").innerText();
  assert.ok(excerpt.includes("已检查目录") && excerpt.startsWith("> "));
  await panel.scrollIntoViewIfNeeded();
  await snapshot("storage-traces");
  await click("引用到输入框",panel);
  await prompt.waitFor();
  assert.equal(await prompt.inputValue(),"请帮我排查\n\n"+excerpt+"\n\n");
  assert.equal((await calls("send")).length,0);
  await prompt.fill("");
  await click("设置");
  }
  console.log("PASS: selected session JSONL path, dated log, cache confirmation and quoted preview preserves draft without sending");
  await page.evaluate(() => localStorage.setItem("dh.viewMode", "terminal"));
  await click("返回应用");
  await page.locator("#prompt").waitFor();
  assert.equal((await calls("send")).length, 0);
  await page.reload();
  await page.locator("#prompt").waitFor();
  assert.equal(await button("Shell").count(), 0);
  assert.equal(
    await page.locator(".side nav").getByText("后台任务").count(),
    0,
  );
  console.log(
    "PASS: retired terminal preference cannot replace the agent workspace",
  );
  await click("视图", page.locator(".titlebar"));
  await escape();
  await page.locator(".menu .popover").waitFor({ state: "detached" });
  await click("帮助", page.locator(".titlebar"));
  assert.equal(await page.locator(".menu .popover").getByText("第三方许可").count(), 0);
  await click("关于 DH", page.locator(".menu .popover"));
  assert.equal(await page.locator(".modal details").count(), 0);
  await page.evaluate(() => {
    window.update = {
      version: "0.2.0",
      notes: "更新测试",
      size: 1048576,
      ready: false,
    };
  });
  const panel = page.locator(".update-panel");
  const install = async (mode) => {
    await page.evaluate((v) => (window.updateCase = v), mode);
    await panel.getByRole("button", { name: /更新并重启/ }).click();
  };
  await click("检查更新", panel);
  await button("Dai-YB/DH", panel).waitFor();
  await button("Releases", panel).waitFor();
  await page
    .locator(".update-badge")
    .filter({ hasText: "更新 0.2.0" })
    .waitFor();
  await install("hold");
  await page.waitForFunction(() => !!window.finishUpdate);
  await escape();
  await page.locator(".update-badge").click();
  await page.evaluate(() => window.finishUpdate());
  await button("已校验 · 更新并重启", panel).waitFor();
  assert.equal(
    (await calls("update_check")).filter((p) => p.confirming).length,
    0,
  );
  await install("offline");
  await panel.getByText(/更新源不可达/).waitFor();
  await install("changed");
  await panel.getByText(/发布内容已变化/).waitFor();
  await panel.getByText("新版本 0.3.0").waitFor();
  assert.deepEqual(await calls("update_install"), []);
  await install("busy");
  await panel.getByText(/仍有任务运行中/).waitFor();
  await install("corrupt");
  await panel.getByText(/更新包校验失败/).waitFor();
  await install("withdrawn");
  await panel.getByText(/该更新已不再发布/).waitFor();
  assert.equal(await page.locator(".update-badge").count(), 0);
  assert.deepEqual(await calls("update_install"), [
    { version: "0.3.0" },
    { version: "0.3.0" },
  ]);
  await page.evaluate(() => {
    window.update = {
      version: "0.4.0",
      notes: "正常更新",
      size: 1048576,
      ready: false,
    };
  });
  await click("检查更新", panel);
  await install("normal");
  await page.waitForFunction(() =>
    window.calls.some(
      (c) => c.cmd === "update_install" && c.p.version === "0.4.0",
    ),
  );
  assert.deepEqual(
    (await calls("update_download")).filter((c) => c.version === "0.4.0"),
    [{ version: "0.4.0" }],
  );
  await page.evaluate(() => {
    window.update = null;
  });
  await click("检查更新", panel);
  console.log(
    "PASS: update action, close during download, offline, replaced, busy, corrupt and withdrawn releases",
  );
  await escape();
  await menu("第一条");
  assert.doesNotMatch(
    await page.locator(".session-actions").innerText(),
    /模型与 API 设置|查看模型轨迹/,
  );
  await click("复制任务 ID");
  await page.waitForFunction(
    () => window.lastCopy === "ee28349e-bbcf-419c-b9c7-a23556f14c89",
  );
  const taskId = await page.evaluate(() => window.lastCopy);
  await menu("第一条");
  await click("复制任务日志");
  await page.waitForFunction(() => window.lastCopy.includes("任务日志样例"));
  await page.locator("#prompt").fill("/ref " + taskId);
  await page.locator("#prompt").press("Enter");
  await page.locator(".reference-preview").waitFor();
  await snapshot("reference");
  await click("在新聊天中引用");
  const composer = page.locator("#prompt");
  assert.match(await composer.inputValue(), /任务日志样例/);
  await composer.fill("");
  await menu("第一条");
  await click("复制会话 ID");
  assert.equal(await page.evaluate(() => window.lastCopy), "one");
  await menu("第一条");
  await click("复制会话内容");
  await page.waitForFunction(() => window.lastCopy.includes("会话记录样例"));
  await menu("第一条");
  await snapshot("session-actions");
  await click("复制任务 ID");
  await page.waitForFunction((id) => window.lastCopy === id, taskId);
  await composer.fill(taskId);
  await button("预览本机记录").waitFor();
  await composer.press("Enter");
  await page.locator(".reference-preview").waitFor();
  await escape();
  await click("读取本机记录");
  await click("加入当前草稿");
  assert.match(await composer.inputValue(), /^> DH 历史引用/);
  await composer.fill("/ref missing");
  await composer.press("Enter");
  await page.getByRole("alert").filter({ hasText: "未找到" }).waitFor();
  await escape();
  assert.equal(await composer.inputValue(), "/ref missing");
  await composer.fill("/ref one 请总结未完成的工作");
  await composer.press("Enter");
  await click("加入当前草稿");
  assert.match(
    await composer.inputValue(),
    /^请总结未完成的工作[\s\S]+会话记录样例/,
  );
  await composer.fill("新要求");
  await click("添加");
  await click("引用会话或任务");
  await page.getByLabel("会话或任务 ID").fill("one/" + taskId);
  await click("读取");
  await click("加入当前草稿");
  assert.match(await composer.inputValue(), /^新要求[\s\S]+任务日志样例/);
  assert.equal((await calls("send")).length, 0);
  await composer.fill("");
  console.log(
    "PASS: scoped task logs, session copies, ID preview, new chat, drafts, /ref and missing ID without sending",
  );
  await menu("第一条");
  await click("压缩上下文");
  await click("取消");
  await menu("第一条");
  await click("删除聊天");
  await page.locator("dialog[open]").waitFor();
  assert.match(await page.locator("dialog").innerText(), /第一条/);
  await escape();
  await page.locator("dialog").waitFor({ state: "detached" });
  assert.equal((await calls("session")).length, 0);
  await composer.focus();
  await page.keyboard.press("Control+k");
  const chatSearch = setting("搜索标题和聊天内容");
  const focused = async (el) =>
    el.evaluate((node) => node === document.activeElement);
  assert.ok(await focused(chatSearch));
  await chatSearch.fill("先前的查询");
  await chatSearch.fill("   正文关键词  ");
  await page
    .locator(".modal [role=status]")
    .filter({ hasText: "正在搜索聊天内容" })
    .waitFor();
  assert.equal(await page.getByText("没有找到聊天。").count(), 0);
  await page
    .locator(".modal .task-line")
    .filter({ hasText: "第二条" })
    .waitFor();
  assert.deepEqual(await calls("search"), [{ term: "正文关键词" }]);
  await page.keyboard.press("Shift+Tab");
  assert.ok(await focused(button("关闭弹窗")));
  await page.keyboard.press("Shift+Tab");
  assert.ok(await focused(page.locator(".modal .task-line button")));
  await page.keyboard.press("Tab");
  assert.ok(await focused(button("关闭弹窗")));
  await escape();
  assert.ok(await focused(composer));
  console.log(
    "PASS: keyboard search autofocus, bidirectional modal tab cycle and focus restoration",
  );
  console.log(
    "PASS: search trims input, debounces keystrokes and waits for body matches",
  );
  await click("第一条");
  await page.locator("article.user").first().waitFor();
  assert.ok((await calls("live")).some((c) => c.sid === "one" && c.watch > 0));
  await page.evaluate(() => window.askWindow("first"));
  const allow = button("允许一次");
  await allow.waitFor();
  assert.equal(await allow.isDisabled(), true);
  assert.equal((await calls("window_choices")).length, 0);
  await click("选择本机窗口");
  await setting("授权窗口").selectOption("1234");
  await allow.click();
  await page.locator(".approval pre").filter({ hasText: "next" }).waitFor();
  assert.equal((await calls("approve"))[0].target.window, 1234);
  assert.equal(await allow.isDisabled(), true);
  assert.equal(await setting("授权窗口").count(), 0);
  await click("拒绝");
  await allow.waitFor({ state: "detached" });
  assert.deepEqual((await calls("approve"))[1], {
    sid: "one",
    id: "next",
    allow: false,
  });
  console.log(
    "PASS: selecting a window authorizes only one request, the next request starts empty",
  );
  await page.evaluate(() => window.askWindow("ask"));
  await page
    .locator(".goal-badge")
    .filter({ hasText: "确认检查范围" })
    .waitFor();
  assert.ok(await button("回复并继续").isDisabled());
  await setting("回复模型的问题").fill("只看当前项目");
  await click("回复并继续");
  await page.locator(".approval").waitFor({ state: "detached" });
  assert.equal((await calls("approve")).at(-1).target.answer, "只看当前项目");
  const approvals = (await calls("approve")).length;
  await page.evaluate(() => window.askWindow("long-review"));
  await page.locator(".approval:visible").waitFor();
  assert.equal((await calls("approve")).length, approvals);
  await click("拒绝");
  await page.locator(".approval").waitFor({ state: "detached" });
  console.log(
    "PASS: agent questions and permission denials target the active request",
  );
  const upload = page.locator(".composer input[type=file]");
  const fileCount = (await calls("send")).length;
  await composer.fill("核对内容");
  const fileA = {
    name: "a.ts",
    mimeType: "text/plain",
    buffer: Buffer.from("const count = 1;"),
  };
  const fileB = {
    name: "b.md",
    mimeType: "text/plain",
    buffer: Buffer.from("\x60\x60\x60\n/team example\n\x60\x60\x60"),
  };
  await upload.setInputFiles([fileA, fileB]);
  await page.waitForFunction(() =>
    document.querySelector("#prompt").value.includes("文件：b.md"),
  );
  const batchDraft = await composer.inputValue();
  assert.match(
    batchDraft,
    /核对内容[\s\S]+文件：a.ts[\s\S]+文件：b.md\n\x60{4}\n/,
  );
  await composer.press("Control+z");
  assert.equal(await composer.inputValue(), "核对内容");
  await composer.press("Control+y");
  assert.equal(await composer.inputValue(), batchDraft);
  await upload.setInputFiles([
    fileA,
    { ...fileB, buffer: Buffer.from([0xff]) },
  ]);
  await page.getByText(/b.md 无法读取为 UTF-8/).waitFor();
  assert.equal(await composer.inputValue(), batchDraft);
  await composer.fill("");
  assert.equal((await calls("send")).length, fileCount);
  console.log(
    "PASS: multiple attachments, nested fences, undo, atomic invalid UTF-8 rejection",
  );
  const stream = page.locator(".stream .plain");
  const pushPreview = async (revision, text) => {
    await page.evaluate(
      ([rev, t]) => window.pushPreview("one", rev, t),
      [revision, text],
    );
    await page.waitForFunction(
      (t) => document.querySelector(".stream .plain")?.textContent === t,
      text,
    );
  };
  const prefix = "正文🌿 ".repeat(250);
  await pushPreview(1, prefix);
  const sentBeforeSwitch = (await calls("send")).length;

  assert.equal(await stream.textContent(), prefix);
  const streamEnd = "代码\nDH_LIVE_42";
  await pushPreview(1, prefix + streamEnd);

  assert.equal((await calls("send")).length, sentBeforeSwitch);
  assert.equal(await stream.textContent(), prefix + streamEnd);
  console.log("PASS: agent keeps a live UTF-8 stream without submitting again");
  assert.ok(await stream.evaluate((el) => el.childNodes.length > 1));
  await page.evaluate(
    (t) => window.pushPreview("one", 1, t),
    prefix + streamEnd + "\n```ts\nconst x = 1;",
  );
  await page
    .locator(".stream-content pre code.language-ts")
    .waitFor({ state: "attached" });
  await page.evaluate(() => window.pushPreview("two", 3, "后台"));
  await pushPreview(2, "重试后的新内容");
  assert.equal(await stream.textContent(), "重试后的新内容");
  const beforePush = (await calls("delta")).length;
  await page.evaluate(() => {
    const fire = (revision, from, part) =>
      window.pushChunk({
        sid: "one",
        phase: "正在响应",
        revision,
        from,
        part,
        size: from + new TextEncoder().encode(part).length,
      });
    fire(5, 0, "新");
    fire(5, 3, "🌿");
    fire(3, 0, "晚到的片段");
  });
  assert.equal(await stream.textContent(), "新🌿");
  assert.equal((await calls("delta")).length, beforePush);
  const putSummary = async (summary) =>
    page.evaluate(
      (text) =>
        window.pushChunk({
          sid: "one",
          phase: "正在思考",
          revision: 6,
          running: "active-one",
          elapsed: 931000,
          from: 0,
          size: 0,
          part: "",
          summary: text,
        }),
      summary,
    );
  await putSummary("核对接口");
  const line = page.locator(".stream .activity-line");
  await line.scrollIntoViewIfNeeded();
  await line
    .locator(".running-label")
    .filter({ hasText: "正在思考" })
    .waitFor();
  const clock = line.getByRole("timer");
  await clock.filter({ hasText: "15 分 31 秒" }).waitFor();
  const rotation = () =>
    line
      .locator(".working-mark .orbit")
      .first()
      .evaluate((el) => getComputedStyle(el).transform);
  const initialAngle = await rotation();
  if (process.env.DH_UI_SNAPSHOTS)
    await line.screenshot({
      path: process.env.DH_UI_SNAPSHOTS + "/working.png",
    });
  await clock.filter({ hasText: /15 分 3[2-6] 秒/ }).waitFor();
  assert.notEqual(await rotation(), initialAngle);
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await rotation(), "none");
  assert.notEqual(
    await line
      .locator(".running-label")
      .evaluate((el) => getComputedStyle(el).color),
    "rgba(0, 0, 0, 0)",
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.locator(".live-summary summary").click();
  await putSummary("**核对接口和返回数据**");
  await page.locator(".live-summary[open] .summary-body strong").waitFor();
  await snapshot("live-summary");

  await page
    .locator(".live-summary[open] .summary-body")
    .filter({ hasText: "核对接口和返回数据" })
    .waitFor();
  assert.equal(await stream.textContent(), "");
  assert.notEqual(await clock.textContent(), "15 分 31 秒");
  await putSummary("核对");
  assert.equal(
    await page.locator(".live-summary .summary-body").textContent(),
    "核对接口和返回数据",
  );
  console.log(
    "PASS: active dot animation, reduced motion, elapsed time continuity and no rollback on stale summaries",
  );
  await page.evaluate(() => {
    window.resuming = 950000;
    window.askWindow(null);
  });
  await clock.filter({ hasText: /15 分 5\d 秒/ }).waitFor();
  assert.ok((await calls("page")).at(-1).last > 0);
  assert.match(
    await page.locator("article.user").first().innerText(),
    /测试消息/,
  );
  await click("设置");
  await line.waitFor({ state: "detached" });
  await clock.waitFor({ state: "detached" });
  await click("返回应用");
  await clock.filter({ hasText: /15 分 5\d 秒/ }).waitFor();
  await click("新聊天");
  await line.waitFor({ state: "detached" });
  await page.evaluate(() => {
    window.resuming = 1250000;
  });
  await click("第一条");
  await clock.filter({ hasText: /20 分 5\d 秒/ }).waitFor();
  await page.evaluate(() => {
    window.resuming = null;
  });
  console.log(
    "PASS: no history loss on metadata refresh; timer survives settings and restores after switching chats",
  );
  await page.evaluate(() =>
    window.pushChunk({
      sid: "one",
      phase: "正在响应",
      revision: 7,
      from: 0,
      size: 3,
      part: "答",
    }),
  );
  assert.equal(await page.locator(".live-summary").count(), 0);
  assert.equal(await stream.textContent(), "答");
  console.log(
    "PASS: streamed public summary updates while expanded and resets on a new response",
  );

  const mixed = "Continuous local output 中文 🌿 ";
  const atLatest = () =>
    page.waitForFunction(() => {
      const scroller = document.querySelector(".history");
      return (
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 2
      );
    });
  await page
    .locator(".history")
    .evaluate((el) => (el.scrollTop = el.scrollHeight));
  await atLatest();
  // Collapse and restore before the browser delivers the scroll event for
  // the clamped short preview. Delayed events must keep following the tail.
  for (let i = 1; i <= 3; i++) {
    await pushPreview(7 + 2 * i - 1, mixed.repeat(500));
    await atLatest();
    await pushPreview(7 + 2 * i, "答");
    await page
      .locator(".history")
      .evaluate((el) => (el.scrollTop = el.scrollHeight));
  }
  await pushPreview(14, mixed.repeat(600));
  await atLatest();
  const card = page.getByRole("region", { name: "轮次预览" });
  const latestTurn = button("第 24 轮 · 测试消息");
  await page.evaluate(() => (window.streamingTurn = true));
  const beforeCompletion = (await calls("turn_preview")).length;
  await latestTurn.hover();
  await card.getByText("正在生成回复…").waitFor();
  await page.evaluate(
    (text) => {
      window.finishedReply = text;
      window.askWindow(null);
    },
    mixed.repeat(1080) + "\n\n```rust\nfn main() {}\n```",
  );
  await stream.waitFor({ state: "detached" });
  await page.locator('[data-msg="6"] .markdown p').waitFor();
  await card.getByText(/Continuous local output/).waitFor();
  assert.equal((await calls("turn_preview")).length, beforeCompletion + 2);
  await page.evaluate(() => (window.streamingTurn = false));
  await page.mouse.move(1, 1);
  await card.waitFor({ state: "hidden" });
  console.log("PASS: open preview refreshes once when the reply completes");
  await atLatest();
  assert.equal(await button("展开全文").count(), 0);
  await button("复制代码").waitFor();
  await atLatest();
  await page.locator(".history").evaluate((el) => (el.scrollTop = 0));
  await button("回到底部").waitFor();
  await pushPreview(15, mixed.repeat(510));
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  assert.equal(
    await page.locator(".history").evaluate((el) => el.scrollTop),
    0,
  );
  console.log(
    "PASS: follow the tail through preview, full Markdown and code layout, respect manual scroll",
  );
  await click("新聊天");
  await stream.waitFor({ state: "detached" });
  const railBefore = await page.locator(".side").boundingBox();
  await page.locator(".welcome .hero-mark").waitFor();
  await snapshot("chat-start");
  const fullSize = page.viewportSize();
  await click("梳理需求");
  assert.equal(await composer.inputValue(), "/grill-me ");
  await composer.fill("");
  await click("制定计划");
  assert.equal(await composer.inputValue(), "/plan ");
  await composer.fill("");
  console.log("PASS: task starters fill the draft");
  await page.evaluate(() => {
    window.finishedReply = null;
    window.longHistory = true;
  });
  await click("第一条");
  const longReply = page.locator('article[data-msg="20000"]');
  const fragment = (i) => `${i}:` + "中🌿".repeat(4600) + `DONE-one-${i}`;
  const continuous = longReply.locator(".continuous-reply");
  await continuous.locator(".reply-section:last-child .plain").waitFor();
  assert.equal(await longReply.locator("select,pre,.message-parts").count(), 0);
  assert.ok((await continuous.textContent()).endsWith("DONE-one-63"));
  assert.ok(
    (await continuous.locator(".plain").count()) < 8,
    "avoid mounting every page",
  );
  await continuous
    .locator(".reply-section")
    .first()
    .evaluate((el) => el.scrollIntoView({ block: "start" }));
  await continuous.locator(".reply-section:first-child .plain").waitFor();
  const firstText = await continuous
    .locator(".reply-section:first-child .plain")
    .textContent({ timeout: 1500 });
  assert.equal(firstText.slice(0, 50), fragment(0).slice(0, 50));
  await click("回到底部");
  await continuous.locator(".reply-section:last-child .plain").waitFor();
  await click("复制消息", longReply);

  await continuous.locator(".reply-section:last-child .plain").waitFor();
  assert.ok((await continuous.textContent()).endsWith("DONE-one-63"));
  console.log(
    "PASS: continuous long reply, virtualized first and last, and scroll position",
  );
  await click("复制消息", longReply);
  const fullLength = Array.from({ length: 64 }, (_, i) => fragment(i)).join(
    "",
  ).length;
  assert.equal(await page.evaluate(() => window.lastCopy.length), fullLength);
  await page.evaluate(() => (window.lastCopy = ""));
  await page.locator("#prompt").fill("/copy");
  await page.locator("#prompt").press("Enter");
  await page.waitForFunction((n) => window.lastCopy.length === n, fullLength);
  const largeCode = page.locator('article[data-msg="19998"]');
  await largeCode.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await click("复制代码", largeCode);
  assert.equal(
    await page.evaluate(() => window.lastCopy),
    "const x = '🌿';\n".repeat(3500).trimEnd(),
  );
  assert.equal(
    await largeCode.locator("button").filter({ hasText: "展开全文" }).count(),
    0,
  );
  const table = page.locator('[data-msg="19996"] .markdown');
  await table.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.waitForFunction(() =>
    document
      .querySelector('[data-msg="19996"] .markdown')
      ?.textContent.startsWith("x|x|x|"),
  );
  assert.equal(await table.locator("td").count(), 0);
  const deferred = page.locator("article.assistant .markdown:empty");
  assert.ok(
    (await deferred.count()) > 0,
    "loaded every long paragraph at once",
  );
  const target = await deferred.first().evaluate((el) => {
    el.scrollIntoView({ block: "center" });
    return el.closest("article").dataset.msg;
  });
  await page.waitForFunction(
    (id) =>
      document.querySelector(`[data-msg="${id}"] .markdown p`)?.textContent ===
      `Message ${id} ` + "长对话 🌿".repeat(1400),
    target,
  );
  console.log(
    "PASS: offscreen long paragraphs mount on scroll with intact Unicode text",
  );
  console.log(
    "PASS: 64-part Unicode reply, raw part and whole copy, /copy, long fenced code, oversized table fallback",
  );
  const checkRows = async (first) => {
    await page.waitForFunction(
      (id) =>
        document.querySelector("article[data-msg]")?.dataset.msg === String(id),
      first,
    );
    const ids = await page
      .locator("article[data-msg]")
      .evaluateAll((nodes) => nodes.map((e) => Number(e.dataset.msg)));
    assert.ok(ids.length <= 96 && ids.length >= 32);
    assert.deepEqual(
      ids,
      Array.from({ length: ids.length }, (_, i) => first + i),
    );
  };
  for (let i = 1; i <= 8; i++) {
    await click("加载更早的消息");
    await checkRows(19969 - i * 32);
  }
  const rail = page.locator(".turn-rail");
  await rail.locator('button[aria-current="step"]').waitFor();
  const count = await rail.locator("button").count();
  assert.ok(count > 10 && count < 96);
  await rail.locator('button[aria-current="step"]').press("Home");
  await rail.locator('[data-turn="0"]:focus').waitFor();
  await page.keyboard.press("End");
  await rail.locator('[data-turn="255"]:focus').waitFor();
  await page.keyboard.press("ArrowUp");
  await rail.locator('[data-turn="254"]:focus').waitFor();
  await rail.hover();
  await rail.evaluate((el) => (el.scrollTop = el.scrollHeight / 2));
  await rail.locator('[data-turn="128"]').waitFor();
  await page.mouse.move(1, 1);
  console.log(
    `PASS: virtual turn rail, ${count}/256 controls, wheel position, first/last and arrow keys`,
  );
  assert.ok((await calls("turns")).some((p) => p.anchor === 19713));
  for (let i = 1; i <= 6; i++) {
    await click("查看后续消息");
    await checkRows(19713 + i * 32);
  }
  await click("回到底部");
  await checkRows(19969);
  await page.locator('.turn-rail [aria-label^="第 10000 轮"]').waitFor();
  console.log(
    "PASS: 10000-turn window, eight pages back, six forward, absolute rail numbers and return to latest",
  );
  // Measure the frontend separately from WebView2's UI Automation tree traversal.
  // The bridge is in-memory; this does not include SQLite or production IPC.
  const wholeReads = async () =>
    (await calls("message_part")).filter((p) => p.whole).length;
  const beforeReopen = await wholeReads();
  const timings = await page.evaluate(async () => {
    const frame = () =>
      new Promise((resolve) => requestAnimationFrame(resolve));
    const results = [];
    for (let i = 0; i < 20; i++) {
      const title = i % 2 ? "第一条" : "第二条";
      const suffix = i % 2 ? "DONE-one-63" : "DONE-two-63";
      const button = document.querySelector(
        `.session-line button[title="${title}"]`,
      );
      const start = performance.now();
      button.click();
      for (;;) {
        await frame();
        if (performance.now() - start > 4500) {
          const viewport = document.querySelector(".history");
          const last = viewport.querySelector(
            '[data-msg="20000"] .continuous-reply',
          );
          throw Error(
            `Long chat did not open: ${title}, switch ${i + 1} ` +
              JSON.stringify({
                current: document.querySelector(".session-line.active")
                  ?.textContent,
                top: viewport.scrollTop,
                max: viewport.scrollHeight - viewport.clientHeight,
                sections: last?.childElementCount,
                shown: last?.querySelectorAll(".plain").length,
                tail: last?.textContent.slice(-24),
                busy: last?.getAttribute("aria-busy"),
                back: !!document.querySelector('button[aria-label="回到底部"]'),
              }),
          );
        }
        const content = document.querySelector(
          '[data-msg="20000"] .continuous-reply .reply-section:last-child .plain',
        );
        if (!content?.textContent.endsWith(suffix)) continue;
        const bounds = content.getBoundingClientRect();
        const view = content.closest(".history").getBoundingClientRect();
        if (bounds.top < view.bottom && bounds.bottom > view.top) break;
      }
      await frame();
      results.push(Math.round(performance.now() - start));
    }
    return results.sort((a, b) => a - b);
  });
  console.log(
    `PASS: 20 long chat switches, in-memory click to visible content + next frame (ms): median ${timings[9]}, p95 ${timings[18]}, max ${timings[19]}`,
  );
  const reads = (await wholeReads()) - beforeReopen;
  assert.ok(reads <= 2, `Repeated full reply reads: ${reads}`);
  console.log(
    `PASS: ${reads} full reads for 20 reopens; same message ID in two chats stays isolated`,
  );
  await page.evaluate(() => (window.longHistory = false));
  // Opening the second chat marks it read; restore the unread filter fixture via UI.
  await menu("第二条");
  await click("标为未读");
  await row("第二条").getByTitle("未读").waitFor();
  await click("新聊天");
  await click("第一条");
  console.log(
    "PASS: UTF-8 stream append, retry reset, background isolation and chat switching",
  );
  await page.locator("article.user").first().hover();
  await click("编辑消息");
  await page.getByLabel("编辑此消息").fill("重写这条消息");
  await escape();
  assert.equal(
    await page.locator("article.user .plain").innerText(),
    "测试消息",
  );
  assert.equal(
    await page.locator(".thought-summary,.tool-entry,.tool-result").count(),
    0,
  );
  const narration = page
    .locator(".progress-note")
    .filter({ hasText: "先检查聊天工具栏" });
  await narration.waitFor();
  assert.equal(await narration.count(), 1);
  const worked = page.locator(".turn-activity.completed > .activity-toggle");
  assert.match(await worked.innerText(), /用时 1 分 10 秒/);
  assert.match(
    await worked.locator(".action-duration").getAttribute("title"),
    /查阅 1 项，执行 1 个命令，修改 1 个文件/,
  );
  await snapshot("worked");
  await worked.click();
  await narration.waitFor();
  assert.equal(await narration.count(), 1);
  await worked.click();
  await page.locator(".thought-summary").first().waitFor({ state: "detached" });
  assert.ok(await narration.isVisible());
  await worked.click();
  assert.equal(await page.locator(".thought-summary").count(), 2);
  await page.locator(".tool-entry").first().waitFor();
  assert.equal(await page.locator(".tool-entry").count(), 3);
  await page.locator(".thought-summary > summary").first().click();
  await page.locator(".thought-summary .markdown").first().waitFor();
  await snapshot("work-expanded");
  assert.equal(await page.locator(".trace-details,.request-trace").count(), 0);
  assert.match(
    await page.locator(".cmd-preview").innerText(),
    /Write-Output OK/,
  );

  await page.locator(".cmd-preview").click();
  assert.equal(
    await page.locator(".command-source").innerText(),
    "Write-Output OK",
  );
  await snapshot("magpie-trace");
  const releaseLink = page.locator('.tool-result .dh-link[data-icon="github"]');
  assert.equal(
    await releaseLink.innerText(),
    "https://github.com/Dai-YB/DH/releases",
  );
  assert.equal(await page.locator(".tool-result .dh-link").count(), 1);
  await releaseLink.click();
  await button("打开网页").waitFor();
  await escape();
  assert.deepEqual(
    await page
      .locator(".timeline > .tool-entry, .timeline > .progress-note")
      .evaluateAll((nodes) =>
        nodes.map((n) => getComputedStyle(n).borderLeftWidth),
      ),
    ["0px", "1px", "1px", "1px"],
  );
  await page.locator(".cmd-preview").click();
  console.log(
    "PASS: turn duration, chronological preambles, public summaries and nested tool groups",
  );
  assert.match(
    await page.locator(".timeline").innerText(),
    /style.css[\s\S]+ChatControls.tsx[\s\S]+12/,
  );
  await page.locator(".tool-entry > summary").first().click();
  await page.getByText("sample file text").waitFor();
  await click("查看完整输出");
  await page.getByText(/完整结果/).waitFor();
  await page.locator(".code-frame .hljs-keyword").first().waitFor();
  assert.equal(await page.locator(".markdown table").count(), 1);
  const rich = page.locator("article.assistant .markdown").last();
  assert.equal(await rich.locator("math").count(), 4, await rich.innerHTML());
  assert.equal(await rich.locator('math[display="block"]').count(), 2);
  assert.equal(await rich.locator("mfrac msqrt").count(), 1);
  assert.ok((await rich.textContent()).includes("金额 $20 和 $30"));
  assert.ok(
    (await rich.textContent()).includes(String.raw`\(\unknownmacro{1}\)`),
  );
  assert.equal(await rich.locator("p code").textContent(), "$x_i$");
  console.log(
    "PASS: inline and display TeX, literal currency, code and unsupported macro fallback",
  );
  await page.locator(".code-bar button").last().click();
  assert.equal(
    await page.evaluate(() => window.lastCopy),
    'Write-Output "你好"',
  );
  await snapshot("code");
  await page.locator(".tool-entry > summary").first().click();
  await click("复制消息", page.locator("article.assistant"));
  assert.match(await page.evaluate(() => window.lastCopy), /聊天工具栏/);
  await page.locator(".toast").click();
  await click("更多回复操作");
  await snapshot("timeline");
  await escape();
  await click("更多回复操作");
  await composer.focus();
  await button("分支到新聊天").waitFor({ state: "detached" });
  await click("更多回复操作");
  await button("更多回复操作").evaluate((el) => el.blur());
  await button("分支到新聊天").focus();
  await click("分支到新聊天");
  await row("分支 · 第一条").waitFor();
  assert.equal((await calls("session")).at(-1).through, 5);
  assert.equal((await calls("send")).length, 0);
  await click("第一条");
  await composer.fill("短句");
  assert.equal(
    await composer.evaluate((el) => getComputedStyle(el).fontSize),
    "15px",
  );
  assert.equal(
    await page
      .locator("article.user")
      .first()
      .evaluate((el) => getComputedStyle(el).fontSize),
    "15px",
  );
  assert.equal(
    await page
      .locator(".side nav button")
      .first()
      .evaluate((el) => getComputedStyle(el).fontSize),
    "14px",
  );
  await composer.focus();
  assert.equal(
    await composer.evaluate((el) => getComputedStyle(el).outlineStyle),
    "none",
  );
  assert.equal(await button("展开输入框").count(), 0);
  const shortHeight = await composer.evaluate((el) => el.clientHeight);
  await composer.fill("一行\n二行\n三行\n四行");
  await page.waitForFunction(
    (h) => document.querySelector("#prompt").clientHeight > h,
    shortHeight,
  );
  assert.equal(await button("展开输入框").count(), 0);
  const pastedCards = page.locator(".composer .paste-card");
  const largeDraft = ("源码🌿".repeat(25) + "-----\n").repeat(4096);
  assert.equal(Buffer.byteLength(largeDraft), 1024 * 1024);
  const paste = (text) =>
    composer.evaluate((el, value) => {
      const data = new DataTransfer();
      data.setData("text/plain", value);
      return !el.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, text);
  await composer.fill("保留草稿");
  await composer.evaluate((el) => el.setSelectionRange(2, 4));
  assert.ok(await paste(largeDraft));
  assert.equal(await composer.inputValue(), "保留草稿");
  await page.getByText("加入后消息超过 1 MiB，请分段输入").click();
  assert.ok(await paste("\n".repeat(40000)));
  await page.getByText("一次最多加入 32768 行，请分段输入").click();
  assert.equal(await composer.inputValue(), "保留草稿");
  await composer.evaluate((el) => el.setSelectionRange(1, 3));
  const middle = "中🌿\n".repeat(160);
  assert.ok(await paste(middle));
  assert.equal(await composer.inputValue(), "保稿");
  assert.equal(await pastedCards.locator(".paste-title").innerText(), "中🌿");
  await composer.press("Control+z");
  assert.equal(await composer.inputValue(), "保留草稿");
  assert.equal(await pastedCards.count(), 0);
  await composer.press("Control+y");
  await click("在文本框中显示");
  assert.equal(await composer.inputValue(), "保" + middle + "稿");
  await composer.press("Control+z");
  await click("移除粘贴文本");
  assert.equal(await composer.inputValue(), "保稿");
  await composer.press("Control+z");
  assert.equal(await pastedCards.count(), 1);
  await click("移除粘贴文本");
  await composer.fill("保留草稿");
  await composer.selectText();
  const started = performance.now();
  assert.ok(await paste(largeDraft.replaceAll("\n", "\r\n")));
  await pastedCards.waitFor();
  await snapshot("paste-card");
  assert.equal(await composer.inputValue(), "");
  console.log(
    "1 MiB bulk paste to card (ms):",
    Math.round(performance.now() - started),
  );
  await composer.press("Control+z");
  assert.equal(await composer.inputValue(), "保留草稿");
  await composer.press("Control+y");
  assert.equal(await pastedCards.count(), 1);
  assert.ok(await paste("再加一字"));
  await page.getByText("加入后消息超过 1 MiB，请分段输入").click();
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.restoreStorage = () => (Storage.prototype.setItem = original);
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("dh.draft."))
        throw new DOMException("Storage full", "QuotaExceededError");
      return original.call(this, key, value);
    };
  });
  await click("新聊天");
  await page.getByText("本地草稿空间不足，请先复制或缩短当前草稿").click();
  assert.equal(await pastedCards.count(), 1, "quota failure lost the draft");
  await page.evaluate(() => window.restoreStorage());
  await click("新聊天");
  assert.equal(await pastedCards.count(), 0);
  await click("第一条");
  await pastedCards.waitFor();
  const insertTime = performance.now();
  await click("在文本框中显示");
  assert.equal(await pastedCards.count(), 0);
  assert.ok(
    (await composer.inputValue()) === largeDraft,
    "1 MiB draft changed",
  );
  await page.waitForFunction(() => {
    const input = document.querySelector("#prompt");
    return (
      input.scrollHeight > input.clientHeight &&
      input.scrollHeight - input.clientHeight - input.scrollTop < 4
    );
  });
  console.log(
    "1 MiB card to editor (ms):",
    Math.round(performance.now() - insertTime),
  );
  assert.equal((await calls("send")).length, 0);
  assert.equal(await button("展开输入框").count(), 0);
  await composer.fill("");
  assert.ok(await paste(middle));
  assert.ok(await paste("下一个".repeat(700)));
  assert.equal(await pastedCards.count(), 2);
  await composer.fill("追加说明");
  await pastedCards.first().getByText("在文本框中显示").click();
  await click("在文本框中显示");
  assert.equal(
    await composer.inputValue(),
    middle + "\n" + "下一个".repeat(700) + "\n\n追加说明",
  );
  await composer.fill("");
  console.log(
    "PASS: 1 MiB draft card, selection, undo/redo, quota guard, line cap, unfolding, multiple pastes and session switching",
  );
  await page.locator(".turn-rail").waitFor();
  assert.equal(await page.locator(".turn-rail button").count(), 24);
  await snapshot("turns");
  const marker = button("第 8 轮 · 之前的问题 8");
  await page.evaluate(() => (window.holdTurn = true));
  await button("第 7 轮 · 之前的问题 7").hover();
  await page.waitForFunction(() => !!window.releaseTurn);
  await marker.hover();
  await card.getByText(/已核对 result.json/).waitFor();
  await page.evaluate(() => {
    window.releaseTurn();
    window.holdTurn = false;
  });
  await card.locator("strong").filter({ hasText: "评分结果" }).waitFor();
  await page.waitForFunction(() => {
    const width = (index) =>
      document
        .querySelector(`[data-turn="${index}"] span`)
        .getBoundingClientRect().width;
    return (
      width(7) >= 23.9 &&
      width(7) > width(6) &&
      width(6) > width(5) &&
      width(5) > width(4)
    );
  });
  await snapshot("turn-hover");
  await click("为本轮添加书签", card);
  await button("移除本轮书签", card).waitFor();
  await snapshot("turn-saved");
  await click("对话书签");
  const bookmarks = page.getByRole("region", { name: "已保存的轮次" });
  await button("之前的问题 8", bookmarks).waitFor();
  // A focus handoff without a related target must not remove the list item.

  await button("之前的问题 8", bookmarks).focus();
  await snapshot("turn-bookmarks");
  await click("之前的问题 8", bookmarks);
  await page.getByText("已定位历史问题", { exact: true }).waitFor();
  assert.equal((await calls("window")).at(-1).from, -15);
  await click("回到底部");
  await page
    .locator(".history article.user")
    .getByText("测试消息", { exact: true })
    .waitFor();
  const savedMarker = button("第 8 轮 · 之前的问题 8 · 已加书签");
  await savedMarker.focus();
  await card.getByText(/已核对 result.json/).waitFor();
  await savedMarker.press("b");
  await marker.waitFor();
  await marker.press("Escape");
  await card.waitFor({ state: "hidden" });
  assert.equal((await calls("turn_bookmark")).at(-1).saved, false);
  console.log(
    "PASS: turn preview, bookmark, exact historical jump, keyboard removal and dismiss",
  );
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.setViewportSize({ width: 880, height: 550 });
  await latestTurn.focus();
  await card.getByText(/已核对 result.json/).waitFor();
  assert.ok(
    await card.evaluate((el) => {
      const bounds = el.getBoundingClientRect(),
        frame = el.closest(".history-frame").getBoundingClientRect();
      const title = el.querySelector(".turn-card-prompt");
      return (
        bounds.top >= frame.top &&
        bounds.bottom <= frame.bottom &&
        bounds.right <= frame.right &&
        title.scrollWidth > title.clientWidth
      );
    }),
  );
  assert.equal(
    await latestTurn
      .locator("span")
      .evaluate((el) => getComputedStyle(el).transitionDuration),
    "0s",
  );
  await snapshot("turn-chat-narrow");

  await page.setViewportSize({ width: 1320, height: 900 });
  await page.emulateMedia({
    colorScheme: "light",
    reducedMotion: "no-preference",
  });
  console.log(
    "PASS: delayed reply isolation, neighboring ticks, compact preview bounds and reduced motion",
  );
  await page.locator(".turn-rail button").first().click();
  await page.getByText("已定位历史问题", { exact: true }).waitFor();
  await click("回到底部");
  await page
    .locator(".history article.user")
    .getByText("测试消息", { exact: true })
    .waitFor();
  await click("分享对话");
  await page.locator(".share-preview").waitFor();
  assert.equal(await page.locator(".share-preview").textContent(), "## 我\n\n测试消息\n\n## 助手\n\n完整回复 🌱");
  assert.equal(await page.locator(".share-actions button").count(), 2);
  await snapshot("share");
  await click("保存 Markdown");
  assert.deepEqual((await calls("share_save")).at(-1), {sid: "one", last: 424});
  assert.equal((await calls("share_publish")).length, 0);
  await click("分享链接");
  await page.waitForFunction(() => window.lastCopy?.startsWith("https://privatebin.net/?ab12345678901234#"));
  const published = (await calls("share_publish")).at(-1);
  assert.deepEqual(Object.keys(published).sort(), ["ct", "iv", "salt"]);
  assert.doesNotMatch(JSON.stringify(published), /完整回复|测试消息/);
  assert.equal(await page.getByLabel("只读分享链接").inputValue(), await page.evaluate(() => window.lastCopy));
  await click("复制链接");
  assert.equal((await calls("share_publish")).length, 1);
  await escape();
  console.log(
    "PASS: no nested editor outline, four-line expansion, turn jump, full chat link and local export",
  );
  await page.locator("#prompt").fill("/tasks");
  await page.locator("#prompt").press("Enter");
  await page.getByRole("heading", { name: "后台任务" }).waitFor();
  await escape();
  const workspaceChoices = page.locator(
    '.project-bar > button:is([title="选择工作区"],[title="选择项目"])',
  );
  assert.equal(await workspaceChoices.count(), 0);
  await click("新聊天");
  assert.equal(await workspaceChoices.count(), 2);
  await title("选择项目");
  await page.getByRole("dialog", { name: "选择项目" }).waitFor();
  const checkSearch = async (input) => {
    await input.focus();
    assert.ok(
      await input.evaluate((el) => {
        const field = el.parentElement;
        const icon = field.querySelector("svg").getBoundingClientRect();
        const box = field.getBoundingClientRect(),
          text = el.getBoundingClientRect();
        return (
          getComputedStyle(el).outlineStyle === "none" &&
          getComputedStyle(field).outlineStyle === "solid" &&
          text.left >= icon.right + 4 &&
          box.right >= text.right + 4 &&
          Math.abs(icon.top + icon.height / 2 - text.top - text.height / 2) < 2
        );
      }),
    );
  };
  const projectQuery = setting("搜索项目");
  await projectQuery.fill("找不到");
  await page.getByText("未找到匹配项目").waitFor();
  await checkSearch(projectQuery);
  await projectQuery.fill("");
  await snapshot("project-picker");
  await page.setViewportSize({ width: 760, height: 580 });
  await projectQuery.fill("项目一");
  await checkSearch(projectQuery);
  await snapshot("project-search-small");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => {
    if (document.documentElement.dataset.palette !== "dark") return false;
    const style = getComputedStyle(document.querySelector(".project-picker"));
    // Canvas normalizes CSS color-mix and legacy rgb() to the same sRGB bytes.
    const ctx = document.createElement("canvas").getContext("2d");
    const color = (css) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      return ctx.getImageData(0, 0, 1, 1).data;
    };
    const [r, g, b, a] = color(style.backgroundColor);
    return (
      a === 255 &&
      Math.max(r, g, b) < 65 &&
      Math.min(...color(style.color)) > 160
    );
  });
  await checkSearch(projectQuery);
  await snapshot("project-search-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await escape();
  await page.setViewportSize(fullSize);
  console.log(
    "PASS: project search keeps one focus ring around the icon and input at both widths",
  );
  await row("第一条").click();
  await page.locator("article.user").first().waitFor();
  assert.equal(await workspaceChoices.count(), 0);
  console.log(
    "PASS: workspace choices only in blank chats, absent from settled and reopened sessions",
  );
  await menu("第一条");
  await click("删除聊天");
  await click("永久删除");
  await row("第一条").waitFor({ state: "detached" });
  assert.equal((await calls("session")).at(-1).op, "delete");
  await title("筛选最近聊天");
  await page.getByLabel("最近聊天的状态").selectOption("unread");
  assert.equal(await page.locator(".scrollside > .session-line").count(), 1);
  await page.getByLabel("最近聊天的状态").selectOption("all");
  await page.getByLabel("最近聊天的项目").selectOption("p");
  assert.match(
    await page.locator(".scrollside > .session-line").innerText(),
    /项目聊天/,
  );
  await title("清除筛选");
  await menu("第二条");
  await click("归档聊天", page.locator(".session-actions"));
  await row("第二条").waitFor({ state: "detached" });
  await click("设置");
  await setting("应用语言").selectOption("en");
  await button("Back to app").waitFor();
  await setting("App language").selectOption("zh");
  assert.equal(await button("通知").count(), 0);
  await setting("搜索设置").fill("通知");
  await click("常规", page.locator(".settings-side"));
  await click("清空设置搜索");
  await setting("任务完成提醒").waitFor();
  await setting("任务完成提醒").selectOption("always");
  await click("导入");
  await page.locator('.settings-panel input[type="file"]').setInputFiles({
    name: "sample.jsonl",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  });
  await page
    .locator(".import-list summary")
    .filter({ hasText: "preview-only" })
    .waitFor();
  await click("导入聊天");
  await click("取消", page.locator(".confirm-dialog"));
  assert.equal((await calls("import_chat")).length, 0);
  await snapshot("import");
  await click("已归档的聊天");
  await snapshot("archive-list");
  assert.deepEqual(
    await page.locator(".archive-controls label").evaluateAll((labels) =>
      labels.map((label) => {
        const center = (node) => {
          const r = node.getBoundingClientRect();
          return r.y + r.height / 2;
        };
        return (
          Math.abs(
            center(label.querySelector("svg")) -
              center(label.querySelector("input,select")),
          ) <= 1
        );
      }),
    ),
    [true, true, true],
  );
  await click("归档操作");
  await click("删除全部归档聊天");
  await click("取消", page.locator(".confirm-dialog"));
  await page.getByLabel("聊天类型").selectOption("remote");
  assert.equal(await page.locator(".archive-group").count(), 0);
  await page.getByLabel("聊天类型").selectOption("*");
  await page.getByLabel("归档项目").selectOption("p");
  assert.equal(await page.locator(".archive-group").count(), 1);
  await click("取消归档");
  await click("取消");
  await click("取消归档");
  await click("确认恢复");
  await page.getByLabel("归档项目").selectOption("");
  await page.getByLabel("搜索归档").fill("独立归档");
  await click("删除聊天：独立归档");
  await click("取消");
  assert.equal((await calls("delete_archived")).length, 0);
  await click("独立会话归档操作");
  await click("删除 1 个本地聊天");
  await click("永久删除");
  await page.getByText("没有匹配的归档聊天。").waitFor();
  assert.deepEqual((await calls("delete_archived")).at(-1), {
    ids: ["five"],
    project: "",
  });
  await click("返回应用");
  await row("项目归档").waitFor();
  console.log(
    "PASS: active delete, Escape, recent filters, project archives, restore, cancel",
  );
  await click("新聊天");
  const requiredProject = page.locator('.project-picker[aria-modal="true"]');
  const chooseFirstProject = () =>
    requiredProject
      .locator(".project-options button")
      .filter({ hasText: "项目一" })
      .click();
  await title("Git");
  await requiredProject.getByText("代码审查").waitFor();
  const projectPosition = await requiredProject.boundingBox();
  assert.ok(
    Math.abs(
      projectPosition.x + projectPosition.width / 2 - fullSize.width / 2,
    ) < 2,
  );
  await projectQuery.fill("无匹配项目");
  await requiredProject.getByText("未找到匹配项目").waitFor();
  assert.equal((await requiredProject.boundingBox()).y, projectPosition.y);
  await escape();
  assert.equal(await page.locator(".work").count(), 0);
  await title("项目文件");
  await requiredProject.getByText("项目文件").waitFor();
  await chooseFirstProject();
  await setting("搜索代码").waitFor();
  const divider = page.getByRole("separator", { name: "调整工作区宽度" });
  const workWidth = () =>
    page.locator(".work").evaluate((el) => el.offsetWidth);
  const startDrag = async (dx) => {
    const { x, y, width, height } = await divider.boundingBox();
    const start = x + width / 2;
    const middle = y + height / 2;
    await page.mouse.move(start, middle);
    await page.mouse.down();
    await page.mouse.move(start + dx, middle, { steps: 4 });
  };
  const initialWidth = await workWidth();
  await startDrag(-84);
  await page.mouse.up();
  assert.equal(await workWidth(), initialWidth + 84);
  await click("关闭工作区面板");
  await click("新聊天");
  await click("代码审查", page.locator(".side nav"));
  await requiredProject.getByText("代码审查").waitFor();
  await snapshot("workspace-project");
  await chooseFirstProject();
  await page.locator(".project-bar").getByText("项目一").waitFor();
  await waitCall("git");
  assert.equal(await workWidth(), initialWidth + 84);
  await divider.press("Home");
  assert.equal(
    await workWidth(),
    Number(await divider.getAttribute("aria-valuemin")),
  );
  await divider.press("End");
  assert.equal(
    await workWidth(),
    Number(await divider.getAttribute("aria-valuemax")),
  );
  await divider.dblclick();
  assert.equal(await workWidth(), initialWidth);
  await startDrag(55);
  await escape();
  await page.mouse.up();
  assert.equal(await workWidth(), initialWidth);
  console.log(
    "PASS: stable project dialog resumes files/review, adjustable and restorable workspace",
  );
  for (const name of ["工作区", "已暂存", "提交记录", "状态"])
    await click(name, page.locator(".work"));
  assert.deepEqual(
    (await calls("git")).map((x) => x.command),
    ["status", "diff", "cached", "log", "status"],
  );

  await click("文件", page.locator(".tabs"));
  await setting("搜索代码").fill("hello");
  await title("正则表达式");
  await setting("搜索代码").press("Enter");
  await page.locator(".code-hit").click();
  assert.deepEqual((await calls("code_search")).at(-1), {
    project: "p",
    path: "",
    query: "hello",
    regex: true,
  });
  await page.waitForFunction(
    () => document.querySelector(".file-editor")?.selectionStart === 16,
  );
  assert.equal(await setting("语言服务操作").count(), 0);
  await title("返回文件列表");
  console.log(
    "PASS: code search respects project, regex, and UTF-16 cursor position",
  );
  await click("sample.txt");
  await page.locator("textarea.code").fill("unsaved");
  await title("最小化");
  assert.equal((await calls("hide_to_tray")).length, 0);
  await title("最小化到系统托盘");
  assert.equal((await calls("hide_to_tray")).length, 1);
  assert.equal((await calls("exit_app")).length, 0);
  assert.equal((await calls("plugin:window|minimize")).length, 1);
  assert.equal((await calls("plugin:window|close")).length, 0);
  assert.equal(await page.locator(".confirm-dialog").count(), 0);
  assert.equal(await page.locator("textarea.code").inputValue(), "unsaved");
  await click("文件", page.locator(".titlebar"));
  await click("退出 DH");
  await click("取消");
  assert.equal((await calls("exit_app")).length, 0);
  assert.equal(await page.locator("textarea.code").inputValue(), "unsaved");
  await title("关闭工作区面板");
  await click("取消");
  assert.equal(await page.locator("textarea.code").inputValue(), "unsaved");
  await title("关闭工作区面板");
  await click("放弃修改");
  await composer.fill("原草稿");
  await page.evaluate(() => {
    window.requestClose();
    window.requestClose();
  });
  await waitCall("exit_app");
  assert.equal((await calls("exit_app")).length, 1);
  assert.ok(
    await page.evaluate(() =>
      Object.keys(localStorage).some(
        (key) =>
          key.startsWith("dh.draft.") && localStorage.getItem(key) === "原草稿",
      ),
    ),
  );
  console.log(
    "PASS: cancel exit with unsaved edits, flush draft and deduplicate window close",
  );
  await click("选择模型");
  const slider = page.getByRole("slider", { name: "思考强度" });
  assert.equal(
    await page.locator(".provider-options,.model-search").count(),
    0,
  );
  await snapshot("effort-compact");
  await page.locator(".effort-current").click();
  assert.equal(await page.locator(".provider-options button").count(), 2);
  await page
    .locator(".provider-options button")
    .filter({ hasText: "model-b" })
    .click();
  assert.equal(await page.locator(".provider-options").count(), 0);
  await slider.focus();
  assert.equal(await slider.getAttribute("max"), "4");
  await slider.press("End");
  assert.equal(await slider.getAttribute("aria-valuetext"), "Max");
  for (const name of ["model-a", "model-b"]) {
    await page.locator(".effort-current").click();
    await page
      .locator(".provider-options button")
      .filter({ hasText: name })
      .click();
    assert.equal(await slider.getAttribute("aria-valuetext"), "Max");
  }
  await slider.press("ArrowLeft");
  assert.equal(await slider.getAttribute("aria-valuetext"), "极高");
  await slider.press("ArrowLeft");
  assert.equal(await slider.getAttribute("aria-valuetext"), "高");
  await page.keyboard.press("Control+t");
  assert.equal(await slider.getAttribute("aria-valuetext"), "极高");
  await click("重置思考强度");
  assert.equal(
    await page.evaluate(() => localStorage.getItem("dh.effort")),
    null,
  );
  assert.equal(await slider.getAttribute("aria-valuetext"), "中");
  await page.locator(".effort-current").click();
  await click("选择供应商");
  await button("管理模型").waitFor();
  await snapshot("effort");
  await escape();
  await button("管理模型").waitFor({ state: "detached" });
  const track = await slider.boundingBox();
  assert.ok(track && track.width > 150 && track.height > 18);
  const at = (position) => [
    track.x + 14 + (track.width - 28) * position,
    track.y + track.height / 2,
  ];
  await page.mouse.move(...at(1));
  await page.mouse.down();
  await page.mouse.move(...at(0), { steps: 10 });
  assert.equal(await slider.getAttribute("aria-valuetext"), "轻度");
  await page.mouse.move(...at(0.5), { steps: 8 });
  await page.mouse.up();
  assert.equal(await slider.getAttribute("aria-valuetext"), "高");
  await page.locator(".effort-label").filter({ hasText: "高" }).waitFor();
  console.log(
    "PASS: model disclosure, provider flyout, nested Escape, Ctrl+T, slider arrows and pointer drag",
  );
  await page.locator(".chat-head").click({ position: { x: 4, y: 4 } });
  await page.locator(".model-panel").waitFor({ state: "detached" });
  console.log(
    "PASS: model effort, click-outside, direct UTF-8 events, app language, notifications, import cancellation",
  );
  await click("按需确认");
  await page.locator(".permission-option").filter({ hasText: "只读" }).click();
  await click("工作流");
  await click("启用子智能体与工作流");
  await click("粘贴或从项目加载");
  await setting("工作流内容或路径").fill("bad.flow.json");
  await click("加载并预览");
  await page.getByText(/工作流 JSON 格式错误/).waitFor();
  await click("活动筹备示例");
  const eventFlow = JSON.parse(await setting("工作流内容或路径").inputValue());
  assert.deepEqual(
    eventFlow.map((x) => x.role),
    ["research", "analyst", "planner", "summary"],
  );
  assert.deepEqual(eventFlow[2].after, [0, 1]);
  await click("填入示例");
  await click("加载并预览");
  await setting("步骤 3 任务").waitFor();
  assert.equal(await setting("步骤 2 模块").inputValue(), "src");
  assert.equal(await setting("步骤 3 依赖").inputValue(), "pick");
  await click("复制运行命令");
  const copiedFlow = await page.evaluate(() => window.lastCopy);
  assert.ok(copiedFlow.startsWith("/run "));
  assert.deepEqual(JSON.parse(copiedFlow.slice(5))[2].after, [0, 1]);
  assert.equal((await calls("send")).length, 0);
  await snapshot("workflow-import");
  await click("另存为模板");
  assert.equal(await setting("工作流模板范围").inputValue(), "p");
  await setting("工作流模板名称").fill("验收");
  await click("保存并启用");
  await setting("工作流模板名称").waitFor({ state: "detached" });
  const savedFlow = (await calls("save"))
    .at(-1)
    .settings.extensions.find((e) => e.kind === "flow");
  assert.equal(savedFlow.name, "验收");
  assert.equal(savedFlow.project, "p");
  assert.deepEqual(JSON.parse(savedFlow.body), JSON.parse(copiedFlow.slice(5)));
  await click("粘贴或从项目加载");
  await setting("选择工作流模板").selectOption(savedFlow.id);
  assert.equal(
    (await setting("工作流内容或路径").inputValue()).trim(),
    ":验收",
  );
  assert.equal((await calls("send")).length, 0);
  console.log(
    "PASS: saving and selecting a scoped workflow template does not start a model request",
  );
  await escape();
  await click("工作流");
  await page.locator(".workflow-row textarea").first().fill("检查");
  await click("添加步骤");
  await page.locator(".workflow-row textarea").last().fill("总结");
  await click("并行");
  assert.equal(await setting("步骤 2 依赖").inputValue(), "");
  const assignment = "核对工作区。".repeat(300) + "最后的验收标准";
  await setting("步骤 2 任务").fill(assignment);
  await click("串行");
  assert.equal(await setting("步骤 2 依赖").inputValue(), "0");
  assert.ok((await setting("步骤 2 任务").inputValue()).length < 200);
  await click("展开全文");
  assert.equal(await setting("步骤 2 任务").inputValue(), assignment);
  await setting("步骤 2 任务").fill("总结");
  console.log(
    "PASS: workflow serial/parallel dependencies, folded preview and intact assignment",
  );
  await click("添加步骤");
  await click("删除步骤 3");
  assert.equal(await page.locator(".workflow-row").count(), 2);
  await snapshot("workflow");
  await click("运行工作流");
  await waitCall("send");
  const flow = (await calls("send"))[0];
  assert.equal(flow.project, "p");
  assert.deepEqual(JSON.parse(flow.body.slice(10))[1].after, [0]);
  assert.equal(flow.model, "b");
  assert.equal(flow.effort, "high");
  assert.equal(flow.permission, "read");
  assert.equal(await page.locator("#prompt").inputValue(), "原草稿");
  const rendered = page
    .locator("article.user .plain")
    .filter({ hasText: "工作流" });
  await rendered.waitFor({ state: "visible" });
  const summary = await rendered.textContent();
  assert.match(summary, /工作流[\s\S]+领域专家[\s\S]+依赖步骤 1/);
  assert.doesNotMatch(summary, /\/workflow|"prompt"/);
  const primaryActions = page.locator(".composer .toolbar > button.circle");
  const onlyAction = async (name) => {
    await button(name, page.locator(".composer .toolbar")).waitFor();
    assert.equal(await primaryActions.count(), 1);
    assert.equal(await primaryActions.getAttribute("aria-label"), name);
  };
  await composer.fill("   ");
  await onlyAction("停止生成");
  await composer.fill("123");
  await onlyAction("加入队列");
  await snapshot("one-action-queue");
  await click("添加");
  await button("停止生成",page.locator(".composer .popover")).waitFor();
  await escape();
  assert.equal(await composer.inputValue(), "123");
  await composer.fill("");
  await onlyAction("停止生成");
  await snapshot("one-action-stop");
  assert.ok(await paste(middle));
  await onlyAction("加入队列");
  await composer.fill("原草稿");
  assert.equal(
    await page
      .locator('.toolbar [data-composer-menu="roles"], .toolbar .lucide-bot')
      .count(),
    0,
  );
  await click("添加");
  await click("会话调度");
  await page.locator(".popover button").filter({ hasText: "项目探索" }).click();
  await click("加入队列");
  await page.waitForFunction(
    () => window.calls.filter((c) => c.cmd === "send").length === 2,
  );
  assert.equal((await calls("send"))[1].role, "explore");
  assert.equal((await calls("send"))[1].body, middle + "\n原草稿");
  await pastedCards.waitFor({ state: "detached" });
  assert.equal(await composer.inputValue(), "");
  await onlyAction("停止生成");
  assert.equal((await calls("stop")).length, 0);
  console.log("PASS: one composer action for running tasks, blank drafts, queued replies and folded input");
  await chooseView("后台任务");
  await title("暂停队列");
  await title("恢复队列");
  assert.deepEqual(
    (await calls("queue")).map((c) => c.op),
    ["pause", "resume"],
  );
  await title("停止当前任务");
  await waitCall("stop");
  assert.equal((await calls("stop"))[0].running, flow.id);
  await escape();
  assert.equal(
    await page.locator(".side nav").getByText("智能体调度").count(),
    0,
  );
  await click("设置");
  await click("子智能体");
  await page.locator(".agent-settings").waitFor();
  assert.equal(await page.locator(".agent-settings details[open]").count(), 0);
  assert.equal(await setting("协作人数").count(), 0);
  assert.equal(await setting("子任务并发数").count(), 0);
  const savedNotice = page.locator(".toast");
  if (await savedNotice.isVisible()) await savedNotice.click();
  await page.mouse.move(1, 1);
  await snapshot("dispatch");
  await page
    .locator(".agent-settings summary")
    .filter({ hasText: "高级选项" })
    .click();
  await setting("让主模型规划分工").waitFor();
  await page
    .locator(".agent-settings summary")
    .filter({ hasText: "角色模型" })
    .click();
  for (const label of [
    "资料调研",
    "分析研判",
    "方案策划",
    "内容创作",
    "领域专家",
    "独立复核",
  ])
    await setting(label).waitFor();
  const beforeRoutes = (await calls("save")).length;
  await setting("通用助手").selectOption("b");
  await setting("项目探索").selectOption("a");
  await page.waitForFunction(
    (start) =>
      window.calls.filter((c) => c.cmd === "save").length === start + 2,
    beforeRoutes,
  );
  const config = (await calls("save")).at(-1).settings;
  assert.deepEqual(
    config.extensions.find((e) => e.kind === "flow"),
    savedFlow,
  );
  assert.equal(config.child_limit, 2);
  assert.deepEqual(config.routes, { general: "b", explore: "a" });
  assert.deepEqual(errors, []);
  console.log(
    "PASS: enable, run dependency workflow, preserve draft, queue role, stop, rapid routing changes",
  );
  await click("个性化");
  const instructions = page.locator("#personal-instructions");
  await instructions.fill("请先给结论，附上运行过的测试。");
  await click("常规");
  await click("个性化");
  assert.equal(
    await instructions.inputValue(),
    "请先给结论，附上运行过的测试。",
  );
  await instructions.press("Control+s");
  await page.waitForFunction(() =>
    window.calls.some((c) => c.cmd === "personalization" && c.p.old === null),
  );
  await snapshot("personalization");
  await instructions.fill("汉".repeat(34500));
  assert(await button("保存").isDisabled());
  await click("取消");
  assert.equal(
    await instructions.inputValue(),
    "请先给结论，附上运行过的测试。",
  );
  await instructions.fill("");
  await click("保存");
  assert.equal((await calls("personalization")).at(-1).text, "");
  console.log(
    "PASS: personalization draft retained, Ctrl+S, UTF-8 size limit, cancel and clear",
  );
  await click("记忆");
  await click("全局记忆");
  const note = page.locator("#memory-note");
  await note.fill("全局偏好☀️");
  await click("项目记忆");
  await note.fill("项目独有");
  await click("保存记忆");
  assert.equal((await calls("memory")).at(-1).project, "p");
  await click("全局记忆");
  assert.equal(await note.inputValue(), "全局偏好☀️");
  await note.press("Control+s");
  await page.waitForFunction(() =>
    window.calls.some(
      (c) => c.cmd === "memory" && c.p.scope === "global" && c.p.old === null,
    ),
  );
  await click("项目记忆");
  await page.waitForFunction(
    () => document.querySelector("#memory-note").value === "项目独有",
  );
  await snapshot("memory-project");
  await note.fill("汉".repeat(5500));
  assert.ok(await button("保存记忆").isDisabled());
  await click("撤销修改");
  assert.equal(await note.inputValue(), "项目独有");
  console.log(
    "PASS: separate global and project Markdown notes, drafts, Ctrl+S, UTF-8 budget",
  );
  const beforeClear = (await calls("memory")).length;
  await note.fill("");
  await click("保存记忆");
  await click("取消", page.locator("dialog[open]"));
  assert.equal((await calls("memory")).length, beforeClear);
  await click("保存记忆");
  await click("清除", page.locator("dialog[open]"));
  assert.deepEqual((await calls("memory")).at(-1), {
    scope: "project",
    project: "p",
    old: "项目独有",
    text: "",
  });
  await click("全局记忆");
  await page.getByText("memory/global.md", { exact: true }).waitFor();
  assert.equal(await note.inputValue(), "全局偏好☀️");
  await click("项目记忆");
  await page.getByText("memory/project-p.md", { exact: true }).waitFor();
  assert.equal(await note.inputValue(), "");
  console.log(
    "PASS: cancelling clear preserves the project note; confirming deletes only that scope",
  );
  await click("工具权限");
  const languageServers = setting("本地语言服务");
  assert.equal(await languageServers.isChecked(), false);
  await languageServers.check();
  assert.equal(
    (await calls("preferences")).at(-1).prefs.language_servers,
    true,
  );
  const sandbox = setting("Windows 系统沙箱");
  assert.equal(await sandbox.isChecked(), false);
  await sandbox.check();
  assert.equal((await calls("preferences")).at(-1).prefs.sandbox, true);
  await sandbox.uncheck();
  assert.equal((await calls("preferences")).at(-1).prefs.sandbox, false);
  await click("常规");
  assert.equal(await setting("断线重试次数").inputValue(), "10");
  for (const n of ["0", "5", "10", "20"]) {
    await setting("断线重试次数").selectOption(n);
    assert.equal((await calls("preferences")).at(-1).prefs.retries, +n);
  }
  await setting("断线重试次数").selectOption("custom");
  await setting("自定义重试次数").fill("3");
  await click("保存重试次数");
  await setting("启动界面").selectOption("last");
  await snapshot("general");
  if (await page.evaluate(() => CSS.supports("appearance: base-select"))) {
    await setting("启动界面").click();
    await page.locator("select:open").waitFor();
    await snapshot("start-picker");
    await escape();
    await page.locator("select:open").waitFor({ state: "detached" });
    assert.equal(await setting("启动界面").inputValue(), "last");
    console.log(
      "PASS: custom desktop dropdown opens, retains selected option and dismisses with Escape",
    );
  }
  await page.locator(".toast").click();
  await click("使用统计");
  await page.locator(".heat-grid").waitFor();
  assert.equal(
    await page.locator(".metrics strong").last().innerText(),
    "65 天",
  );
  assert.equal(await page.locator(".plot polyline").count(), 2);
  assert.equal(await page.getByText("输入缓存命中率").count(), 0);
  assert.equal(await page.locator(".metrics + .heatmap").count(), 1);
  await snapshot("usage");
  await click("每周");
  assert.equal(await page.locator(".heat-grid span").count(), 53);
  const lastWeek = page.locator(".heat-grid span").last();
  await lastWeek.hover();
  const precise = (await lastWeek.getAttribute("aria-label")).split(" · ")[1];
  await page.locator(".heat-tip").getByText(precise, { exact: true }).waitFor();
  assert.match(
    await page.locator(".heat-tip strong").innerText(),
    /K\s*Token$/,
  );
  assert.ok(
    await page
      .locator(".heat-tip")
      .evaluate((el) => el.getBoundingClientRect().right <= innerWidth),
  );
  await snapshot("usage-tip");
  await click("累计");
  assert.equal(await page.locator(".heat-tip").count(), 0);
  const totals = await page.locator(".heat-grid span").evaluateAll((els) =>
    els.map(
      (el) =>
        +el
          .getAttribute("aria-label")
          .split(" · ")[1]
          .replace(/[^0-9]/g, ""),
    ),
  );
  assert.ok(
    totals.at(-1) > 0 && totals.every((n, i) => !i || n >= totals[i - 1]),
  );
  await click("近 30 天");
  assert.equal(
    await page
      .locator(".plot polyline")
      .first()
      .evaluate((el) => el.points.length),
    30,
  );
  await click("刷新使用统计");
  assert.equal((await calls("usage")).length, 2);
  console.log(
    "PASS: usage metrics, daily/weekly/cumulative heatmap, model trends, refresh and time range",
  );
  assert.equal(await button("请求模板").count(), 0);
  await click("模型设置");
  const advanced = page.locator("button.model-advanced");
  await advanced.waitFor();
  assert.equal(await setting("默认请求模板").count(), 0);
  assert.equal(await setting("供应商请求模板").count(), 0);
  await advanced.scrollIntoViewIfNeeded();
  await snapshot("models-closed");
  await advanced.click();
  await setting("供应商请求模板").waitFor();
  await button("复制 Codex CLI 模板").waitFor();
  assert.equal(await setting("默认请求模板").inputValue(), "dh");
  for (const [id, version] of [
    ["codex", "0.180.0"],
    ["claude", "2.1.358"],
    ["claude-vscode", "2.1.358"],
    ["gemini", "0.74.1"],
    ["antigravity", "1.6.4"],
  ]) {
    assert.ok(
      (
        await setting("默认请求模板")
          .locator(`option[value="${id}"]`)
          .textContent()
      ).includes(version),
    );
  }
  await click("复制 Codex CLI 模板");
  assert.equal(
    await setting("User-Agent").inputValue(),
    "Codex-CLI-compatible/0.180.0",
  );
  await click("取消", page.locator(".profile-settings"));
  await click("复制 DH 模板");
  await setting("模板名称").fill("自定义网关");
  await click("关闭高级设置");
  assert.equal(await setting("模板名称").isVisible(), false);
  await advanced.click();
  assert.equal(await setting("模板名称").inputValue(), "自定义网关");
  await setting("User-Agent").fill("Integration/2");
  await setting("附加请求头").fill("X-Client-Name: Integration");
  await click("保存新模板");
  const profile = (await calls("preferences")).at(-1).prefs.templates.custom[0];
  assert.equal(profile.headers["x-client-name"], "Integration");
  await setting("默认请求模板").selectOption(profile.id);
  await escape();
  await click("常规");
  await button("程序目录").waitFor();
  await button("会话与设置目录").waitFor();
  await setting("搜索设置").fill("轨迹目录");
  await setting("搜索设置").press("Enter");
  await page.locator("#storage-panel").waitFor();
  await click("清空设置搜索");
  await setting("搜索设置").fill("SSH");
  await setting("搜索设置").press("Enter");
  await setting("SSH 主机").waitFor();
  await click("清空设置搜索");
  await click("常规");
  console.log("PASS: settings search opens storage management and the SSH tab");
  await setting("搜索设置").fill("请求模板");
  await setting("搜索设置").press("Enter");
  await setting("默认请求模板").waitFor();
  assert.equal(await setting("默认请求模板").inputValue(), profile.id);
  await page.mouse.move(1, 1);
  await snapshot("templates");
  await page.setViewportSize({ width: 680, height: 720 });
  assert.equal(
    await page
      .locator("dialog.profile-dialog[open]")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
    true,
  );
  await snapshot("templates-small");
  await click("关闭高级设置");
  await page.setViewportSize({ width: 1320, height: 900 });
  await click("清空设置搜索");
  console.log(
    "PASS: model settings advanced request profiles, search, draft retention, saved default and narrow layout",
  );
  await click("连接");
  await snapshot("connections");
  await page.getByLabel("允许智能体请求操作窗口").check();
  await page.getByLabel("允许智能体请求操作窗口").uncheck();
  await click("控制其他设备");
  await button("打开远程桌面连接").waitFor();
  assert.equal((await calls("desktop_settings")).length, 0);
  assert.equal(await button("手机连接").count(), 0);
  await click("SSH");
  await setting("SSH 主机").fill("demo@example");
  await setting("远程项目目录").fill("/home/demo");
  await click("测试连接");
  await page.getByText(/目录可读/).waitFor();
  await click("添加远程项目");
  await page.getByText("demo@example:/home/demo").waitFor();
  await snapshot("remote");
  await click("返回应用");
  const entry = button("手机控制");
  await entry.waitFor();
  assert.ok(await entry.evaluate(el=>el.nextElementSibling?.textContent.includes("设置")));
  await entry.click();
  await page.locator("dialog.phone-login[open]").waitFor();
  await snapshot("phone-entry");
  const autoPhone=setting("启动 DH 时自动重连");
  assert.equal(await autoPhone.isChecked(),false);
  await autoPhone.check();
  assert.equal(await page.locator(".settings-side").count(), 0);
  const phoneDialog = page.locator("dialog.phone-login[open]");
  assert.equal(await setting("手机连接方式").count(), 0);
  assert.doesNotMatch(await phoneDialog.innerText(), /同 Wi-Fi|仅本机演示/);
  const phoneActions = async (action) =>
    (await calls("phone")).filter((c) => c.action === action);
  const starts = () => phoneActions("start");
  const testPhoneOpen = async (label, action, link) => {
    assert.equal((await phoneActions(action)).length, 0);
    await page.evaluate(() => { window.phoneOpenFails = true; });
    await click(label, phoneDialog);
    await phoneDialog.getByRole("alert").filter({hasText:"未能打开"}).waitFor();
    assert.doesNotMatch(await phoneDialog.innerText(),/private-browser-error/);
    assert.deepEqual(await phoneActions(action), [{action}]);
    await click("复制链接",phoneDialog);
    await button("已复制链接",phoneDialog).waitFor();
    assert.equal(await page.evaluate(() => window.lastCopy),link);
    await page.evaluate(() => { window.phoneOpenFails = false; });
    await click(label,phoneDialog);
    await button(label,phoneDialog).waitFor();
    assert.deepEqual(await phoneActions(action), [{action},{action}]);
    assert.equal(await phoneDialog.getByRole("alert").count(),0);
  };
  await click("登录并使用智能体");
  await page.getByAltText("手机配对二维码").waitFor();
  assert.deepEqual(await starts(), [{
    action:"start", cloud:true, scope:"global", control:true, remember:true,
  }]);
  assert.equal(await setting("共享会话").count(), 0);
  await testPhoneOpen("在浏览器中登录","open_login","https://v3.agents-anywhere.com/authorize?code=TEST");
  await escape();
  await page.locator("dialog.phone-login").waitFor({ state:"detached" });
  await entry.click();
  await page.getByAltText("手机配对二维码").waitFor();
  assert.equal((await starts()).length, 1);
  await page.evaluate(() => {
    Object.assign(window.shared, {account: "Demo user", code: null, url: null});
  });
  await click("确认是我的账号并连接");
  await page.getByText("已开启自动重连，断开后忘记授权").waitFor();
  assert.equal(await page.getByText(/授权剩余|配对剩余|1 小时/).count(),0);
  const shareDocs = phoneDialog.getByLabel("共享独立会话生成的文件");
  assert.equal(await shareDocs.isChecked(),false);
  await shareDocs.click();
  await page.waitForFunction(()=>window.shared.outputs === true);
  assert.equal(await shareDocs.isChecked(),true);
  await shareDocs.click();
  await page.waitForFunction(()=>window.shared.outputs === false);
  await testPhoneOpen("打开官方工作台","open_workspace","https://v3.agents-anywhere.com/");
  await click("完成");
  await page.locator('.phone-badge[data-state="online"]').waitFor();
  await page.evaluate(()=>window.phoneTransition({active:true,paired:false,reconnecting:true,error:"网络暂时不可用"}));
  await page.locator('.phone-badge[data-state="retry"]').waitFor();
  await entry.click();
  await page.getByText("正在重连",{exact:true}).first().waitFor();
  await phoneDialog.getByRole("alert").filter({hasText:"网络暂时不可用"}).waitFor();
  await page.evaluate(()=>window.phoneTransition({active:true,paired:true,reconnecting:false,error:null}));
  await button("完成").waitFor();
  await click("断开连接");
  assert.equal(await autoPhone.isChecked(),false);
  await click("仅查看");
  await page.getByAltText("手机配对二维码").waitFor();
  assert.deepEqual((await starts()).at(-1), {
    action:"start", cloud:true, scope:"global", control:false, remember:false,
  });
  assert.equal((await phoneActions("open_login")).length, 2);
  assert.equal((await phoneActions("open_workspace")).length, 2);
  await click("关闭连接");
  await page.mouse.click(10,10);
  await page.locator("dialog.phone-login").waitFor({ state:"detached" });
  assert.equal(await page.locator(".settings-side").count(),0);
  console.log("PASS: cloud-only phone login, explicit browser actions, copy on failure, reconnect status, revoke and view-only");
  await click("新聊天");
  await page.locator(".project-bar button").nth(1).click();
  await setting("搜索项目").fill("demo@");
  assert.equal(await page.locator(".project-options button").count(), 1);
  await page.keyboard.press("Enter");
  await page.locator(".project-bar").getByText("demo@example").waitFor();
  await page.locator(".project-bar button").nth(1).click();
  await page.locator(".toast").click();
  await page.locator(".project-search").waitFor({ state: "detached" });
  await page.locator(".project-bar button").nth(1).click();
  const search = await page
    .locator(".project-search")
    .evaluate((el) =>
      [...el.children].map(
        (n) =>
          n.getBoundingClientRect().y + n.getBoundingClientRect().height / 2,
      ),
    );
  assert.ok(Math.abs(search[0] - search[1]) < 2);
  await snapshot("project-remote");
  await click("不在项目中工作");
  const beforeLocal = (await calls("send")).length;

  assert.equal((await calls("send")).length, beforeLocal);
  await page.locator("#prompt").fill("");
  await title("选择项目");
  await page
    .locator(".project-options button")
    .filter({ hasText: "项目一" })
    .click();

  await title("项目文件");
  await setting("搜索代码").fill("hello");
  await click("执行搜索");
  await page.locator(".code-hit").click();
  await page.waitForFunction(
    () => document.querySelector(".file-editor")?.selectionStart === 16,
  );
  await setting("语言服务操作").selectOption("definition");
  await click("分析文件");
  await click("取消", page.locator(".confirm-dialog"));
  assert.equal((await calls("code_intel")).length, 0);
  await click("分析文件");
  await click("开始分析");
  await page.locator(".code-hit").click();
  await page.waitForFunction(
    () => document.querySelector(".file-editor")?.selectionStart === 4,
  );
  assert.deepEqual((await calls("code_intel")).at(-1), {
    project: "p",
    path: "demo.cpp",
    line: 2,
    column: 6,
    action: "definition",
  });
  await snapshot("code-intel");
  const priorDraft = await composer.inputValue();
  const beforeQuote = (await calls("send")).length;
  await page
    .locator(".file-editor")
    .evaluate((el) => el.setSelectionRange(0, 0));
  await click("引用路径");
  assert.ok((await composer.inputValue()).includes("项目文件：demo.cpp"));
  await page
    .locator(".file-editor")
    .evaluate((el) => el.setSelectionRange(11, el.value.length));
  await click("引用选区");
  assert.match(
    await composer.inputValue(),
    /项目选区：demo.cpp · 第 2 行[\s\S]+🌿中文 hello/,
  );
  assert.equal((await calls("send")).length, beforeQuote);
  await snapshot("quote-selection");
  await composer.fill(priorDraft);
  console.log(
    "PASS: editor quotes only the selected lines or relative path without sending",
  );
  await page.locator(".file-editor").fill("unsaved");
  assert.equal(await setting("语言服务操作").count(), 0);
  await title("关闭工作区面板");
  await click("放弃修改");
  console.log(
    "PASS: language service approval, jump to definition, unsaved edit protection",
  );
  await click("设置");
  console.log(
    "PASS: code/text integrity, SSH settings and shared project picker, template inheritance, custom retry count",
  );
  await setting("搜索设置").fill("高对比度");
  await checkSearch(setting("搜索设置"));
  await setting("搜索设置").press("ArrowDown");
  await page.keyboard.press("Enter");
  await click("清空设置搜索");
  await click("深色");
  await page.locator("html[data-theme=dark]").waitFor();
  await setting("主题").selectOption("深海");
  await click("浅色");
  await page.locator("html[data-theme=light]").waitFor();
  assert.equal(await setting("终端字号").count(), 0);
  await snapshot("appearance");
  assert.equal(await setting("界面字体").isVisible(), false);
  await setting("搜索设置").fill("界面字体");
  await setting("搜索设置").press("Enter");
  await setting("界面字体").waitFor();
  await click("清空设置搜索");
  assert.equal(await setting("界面字体").inputValue(), "system");
  assert.equal(await setting("内容字体").inputValue(), "inherit");
  assert.equal(await page.locator(".font-notice").count(), 0);
  assert.equal(
    await setting("界面字体").evaluate((el) => el.clientHeight),
    await setting("界面字号").evaluate((el) => el.clientHeight),
  );
  await page.locator(".appearance-advanced > summary").click();
  assert.equal(await setting("界面字体").isVisible(), false);
  await page.locator(".appearance-advanced > summary").click();
  await setting("内容字号").selectOption("19");
  await setting("拼写检查").check();
  await setting("页面全宽显示").check();
  await click("返回应用");

  assert.equal(
    await page
      .locator("#prompt")
      .evaluate((el) => getComputedStyle(el).fontSize),
    "19px",
  );
  assert.equal(
    await page.locator("#prompt").evaluate((el) => el.spellcheck),
    true,
  );
  assert.equal((await calls("preferences")).at(-1).prefs.retries, 3);
  assert.equal((await calls("preferences")).at(-1).prefs.restore_chat, true);
  await click("项目", page.locator(".scrollside"));
  assert.equal(await page.locator(".project-row").count(), 0);
  await click("设置");
  await click("外观");
  await click("恢复默认外观");
  await click("取消", page.locator(".confirm-dialog"));
  assert.equal(await setting("内容字号").inputValue(), "19");
  await click("恢复默认外观");
  await click("确认恢复");
  assert.equal(await setting("界面字号").inputValue(), "14");
  assert.equal(await setting("内容字号").inputValue(), "15");

  await click("模型设置");
  await snapshot("providers");
  await page.setViewportSize({ width: 800, height: 650 });
  await snapshot("providers-small");
  assert.equal(
    await page
      .locator(".settings-panel")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
    true,
  );
  await page.setViewportSize({ width: 1320, height: 900 });
  await click("获取模型列表");
  assert.equal(await page.getByLabel("old-model", { exact: true }).count(), 0);
  await click("今年 4 月起");
  await page.getByLabel("old-model", { exact: true }).waitFor();
  await click("全部日期");
  const modelC = page.getByLabel("model-c", { exact: true });
  await modelC.check();
  await modelC.uncheck();
  await modelC.check();
  await click("收起模型列表");
  await click("编辑 model-c");
  assert.equal(await setting("上下文窗口").inputValue(), "262144");
  await setting("上下文窗口").fill("131072");
  const defaultEffort = page.getByRole("slider", { name: "默认思考强度" });
  await defaultEffort.press("End");
  assert.equal(await defaultEffort.getAttribute("aria-valuetext"), "Max");
  await click("重置思考强度");
  assert.equal(await defaultEffort.getAttribute("aria-valuetext"), "中");
  await defaultEffort.press("ArrowRight");
  assert.equal(await defaultEffort.getAttribute("aria-valuetext"), "高");
  await advanced.click();
  await setting("供应商请求模板").selectOption("auto");
  assert.equal(await setting("指定模型").inputValue(), "model-c");
  await setting("模型请求模板").selectOption("codex");
  await setting("指定模型").selectOption("model-b");
  assert.equal(await setting("模型请求模板").inputValue(), "");
  await setting("指定模型").selectOption("model-c");
  assert.equal(await setting("模型请求模板").inputValue(), "codex");
  await click("关闭高级设置");
  await click("收起模型参数");
  await click("测试 model-c");
  await page.getByText("成功 · model-c").waitFor();
  await click("默认模型 model-c");
  await setting("启用 model-b").uncheck();
  await click("常规");
  await page.locator("dialog[open]").waitFor();
  await click("取消", page.locator("dialog[open]"));
  await click("保存供应商");
  await page.locator("dialog[open]").waitFor();
  await click("确认保存");
  await page.locator(".toast").filter({ hasText: "已保存" }).waitFor();
  const saved = (await calls("save")).at(-1).settings;
  assert.equal(saved.models.length, 3);
  assert.ok(saved.models.every((m) => m.template === "auto"));
  assert.equal(
    saved.models.find((m) => m.model === "model-c").model_template,
    "codex",
  );
  assert.equal(
    saved.models.find((m) => m.model === "model-b").model_template,
    "",
  );
  assert.equal(
    saved.default,
    saved.models.find((x) => x.model === "model-c").id,
  );
  assert.equal(saved.models.find((x) => x.model === "model-c").limit, 131072);
  assert.equal(saved.models.find((x) => x.model === "model-c").effort, "high");
  assert.equal(saved.models.find((x) => x.id === "a").limit, 65536);
  assert.equal(saved.models.find((x) => x.id === "a").effort, "medium");
  assert.equal((await calls("probe")).at(-1).model.limit, 131072);
  assert(saved.models.find((x) => x.id === "b").disabled);
  assert(!saved.routes.general);
  await click("返回应用");
  assert.equal(await page.locator(".project-row").count(), 0);
  await click("项目", page.locator(".scrollside"));
  await click("选择模型");
  await page.locator(".effort-current").click();
  const picker = await page.locator(".picker-list").innerText();
  assert.match(picker, /model-c/);
  assert.doesNotMatch(picker, /model-b/);
  await escape();
  await click("设置");
  await click("模型设置");
  await setting("启用供应商").uncheck();
  const beforeDisable = (await calls("save")).length;
  await click("保存供应商");
  await click("确认保存");
  await page.waitForFunction(
    (start) =>
      window.calls.filter((c) => c.cmd === "save").length === start + 1,
    beforeDisable,
  );
  await click("返回应用");
  await click("选择模型");
  await page.getByText("暂无可用模型").waitFor();
  await escape();
  await click("新聊天");
  const beforeNoModel = (await calls("send")).length;

  assert.equal((await calls("send")).length, beforeNoModel);

  await click("设置");
  await click("模型设置");
  assert.equal(
    await page.locator(".provider-form select").first().inputValue(),
    "chat",
  );
  await click("添加供应商");
  assert.equal(
    await page.locator(".provider-form select").first().inputValue(),
    "responses",
  );
  console.log(
    "PASS: new providers default to Responses; saved Chat Completions providers retain their protocol",
  );
  const previousFetches = (await calls("models")).length;
  await click("检测本机 Magpie");
  await page.getByLabel("group/daily", { exact: true }).waitFor();
  assert.equal((await calls("magpie_detect")).length, 1);
  assert.equal((await calls("models")).length, previousFetches);
  console.log(
    "PASS: Magpie detection uses one catalog request without polling",
  );
  await click("接入 Magpie");
  assert.equal((await calls("models")).length, previousFetches);
  await advanced.click();
  await setting("默认请求模板").waitFor();
  assert.equal(await setting("供应商请求模板").count(), 0);
  await click("关闭高级设置");
  assert.equal(
    await setting("Magpie 网关地址").inputValue(),
    "http://127.0.0.1:3425/v1",
  );
  assert.equal(
    await page.locator(".provider-form select").first().inputValue(),
    "chat",
  );
  await click("获取模型列表");
  await click("路由组");
  assert.equal(
    await page.getByLabel("studio/code", { exact: true }).count(),
    0,
  );
  await page.getByLabel("group/daily", { exact: true }).check();
  await snapshot("magpie-settings");
  await click("供应商模型");
  await page.getByLabel("models/flash", { exact: true }).check();
  await click("收起模型列表");
  await click("测试 group/daily");
  await page.getByText("成功 · group/daily").waitFor();
  const probe = (await calls("probe")).at(-1);
  assert.equal(probe.model.connector, "magpie");
  assert.equal(probe.model.output, 2048);
  assert.equal(probe.key, "");
  await click("默认模型 group/daily");
  await click("保存供应商");
  await page.locator(".toast").filter({ hasText: "已保存 DH 路由" }).waitFor();
  const via = (await calls("save")).at(-1).settings;
  assert.equal(
    via.models.find((m) => m.id === via.default).model,
    "group/daily",
  );
  await click("返回应用");
  await click("选择模型");
  await page.locator(".effort-current").click();
  assert.match(await page.locator(".provider-trigger").innerText(), /DH 路由/);
  await snapshot("magpie-picker");
  assert.match(
    await page.locator(".provider-options").innerText(),
    /models\/flash/,
  );
  assert.match(
    await page.locator(".provider-options").innerText(),
    /group\/daily/,
  );
  console.log(
    "PASS: Magpie connector, group filter, gateway probe, saved default and provider/model IDs",
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: retry settings, sidebar persistence, themes, fonts, provider form guard, list, test, default and disabled models",
  );
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.locator('.session-line button[title="第一条"]').first().click();
  const command = async (text) => {
    await composer.fill(text);
    await composer.press("Enter");
  };
  await command("/browser localhost:5173");
  const webOp = async (op) =>
    page.waitForFunction(
      (op) => window.calls.some((c) => c.cmd === "browser" && c.p.op === op),
      op,
    );
  await webOp("show");
  const creations = async () =>
    (await calls("browser")).filter((p) => p.op === "create");
  const webFirst = (await creations())[0];
  assert.equal(webFirst.sid, "one");
  assert.equal(webFirst.url, "http://localhost:5173/");
  assert.ok(webFirst.width > 100 && webFirst.height > 90);
  await startDrag(-60);
  await webOp("hide");
  await page.mouse.up();
  await page.waitForFunction(
    (width) =>
      window.calls.some(
        (c) => c.cmd === "browser" && c.p.op === "show" && c.p.width > width,
      ),
    webFirst.width,
  );
  await divider.press("Enter");
  await click("新建网页");
  await webOp("hide");
  assert.equal(await setting("网页地址").inputValue(), "");
  await click("输入本地端口");
  assert.equal(await setting("网页地址").inputValue(), "http://localhost:");
  assert.equal((await creations()).length, 1);
  await page.keyboard.press("Control+l");
  assert.equal(
    await setting("网页地址").evaluate(
      (el) => el.selectionEnd - el.selectionStart,
    ),
    17,
  );
  await setting("网页地址").fill("https://example.org/article");
  await click("访问网页");
  await page.waitForFunction(
    () =>
      window.calls.filter((c) => c.cmd === "browser" && c.p.op === "create")
        .length === 2,
  );
  await click("正文", page.locator(".web-panel"));
  await page.getByText("来源正文", { exact: true }).waitFor();
  await snapshot("browser-reader");
  await click("返回网页");
  await click("展开网页");
  assert.equal(await divider.isVisible(), false);
  await page.evaluate(() => window.askWindow("short-review"));
  await page.locator(".web-panel .approval").waitFor();
  assert.equal(await page.locator(".approval").count(), 1);
  await click("拒绝", page.locator(".web-panel"));
  await page.locator(".approval").waitFor({ state: "detached" });
  await click("恢复分栏");
  await divider.waitFor();
  await setting("外部浏览器").selectOption("edge");
  await click("用外部浏览器打开");
  await click("取消", page.locator(".confirm-dialog"));
  assert.equal((await calls("web_open")).length, 0);
  await click("用外部浏览器打开");
  await click("打开网页", page.locator(".confirm-dialog"));
  await waitCall("web_open");
  assert.deepEqual((await calls("web_open"))[0], {
    url: "https://example.org/article",
    target: "edge",
  });
  await click("关闭网页 example.org");
  await webOp("close");
  await click("关闭工作区面板");
  await click("内置浏览器");
  await setting("网页地址").waitFor();
  assert.equal(await setting("网页地址").inputValue(), webFirst.url);
  assert.equal((await creations()).length, 2);

  assert.equal(await setting("网页地址").inputValue(), webFirst.url);
  await click("关闭网页 localhost:5173");
  assert.equal(
    await page
      .locator(".web-empty")
      .evaluate((el) =>
        [el, ...el.querySelectorAll("p, small")].every(
          (node) => node.scrollWidth <= node.clientWidth,
        ),
      ),
    true,
    "Browser guidance must fit the side panel",
  );
  await page.keyboard.press("Control+l");
  const border = () =>
    setting("网页地址").evaluate((el) => {
      const s = getComputedStyle(el);
      return [
        s.borderTopWidth,
        s.borderRadius,
        s.outlineStyle,
        s.boxShadow,
        getComputedStyle(el.parentElement).borderTopWidth,
      ];
    });
  assert.deepEqual(await border(), ["0px", "0px", "none", "none", "1px"]);
  await snapshot("browser-panel");
  await page.keyboard.press("Escape");
  assert.deepEqual(await border(), ["0px", "0px", "none", "none", "1px"]);
  await page.emulateMedia({ colorScheme: "dark" });
  await snapshot("browser-dark");
  await page.setViewportSize({ width: 760, height: 580 });
  assert.equal(await divider.isVisible(), false);
  await page.evaluate(() => window.askWindow("short-review"));
  await page.locator(".web-panel .approval").waitFor();
  await click("拒绝", page.locator(".web-panel"));
  await page.locator(".approval").waitFor({ state: "detached" });
  await snapshot("browser-small");
  for (const selector of [
    ".web-actions",
    ".web-nav",
    ".web-empty",
    ".web-panel",
  ]) {
    assert.ok(
      await page
        .locator(selector)
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
      selector,
    );
  }
  await page.setViewportSize({ width: 1320, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await click("关闭工作区面板");
  assert.equal((await calls("send")).length, 0);
  console.log(
    "PASS: browser tab lifetime, external open approval, anonymous reader without model traffic",
  );

  await page.locator("#prompt").waitFor();
  await command("/skills");
  await click("添加", page.locator(".settings-panel"));
  await setting("技能 HTTPS 地址").fill("https://example.org/docs/SKILL.md");
  await click("下载并检查");
  await page.getByText(/请检查内容后保存并启用/).waitFor();
  assert.equal(await setting("名称").inputValue(), "my-review");
  assert.equal(
    await setting("技能内容").inputValue(),
    "Draft skill instructions",
  );
  assert.equal(await setting("启用").isChecked(), false);
  await setting("扩展生效范围").selectOption("p");
  await snapshot("skill-draft");
  await setting("启用").check();
  await click("保存", page.locator(".settings-panel"));
  await page.getByText("my-review", { exact: true }).waitFor();
  await click("返回应用");
  await composer.fill("/my-rev");
  assert.equal(
    await page
      .locator(".slash-menu")
      .getByText("/my-review", { exact: true })
      .count(),
    0,
  );
  await composer.fill("");
  await command("/skills");
  await click("编辑", page.locator(".settings-panel"));
  assert.equal(await setting("扩展生效范围").inputValue(), "p");
  await setting("扩展生效范围").selectOption("");
  await click("保存", page.locator(".settings-panel"));
  await page.getByText("my-review", { exact: true }).waitFor();
  await click("返回应用");
  await composer.fill("/my-rev");
  await composer.press("Tab");
  assert.equal((await composer.inputValue()).trim(), "/my-review");
  assert.equal((await calls("send")).length, 0);
  console.log(
    "PASS: skill download remains disabled until review, name conflicts and completion",
  );
  await command("/commands");
  await page
    .locator(".command-filters")
    .getByText("协作", { exact: true })
    .click();
  await page
    .locator(".command-list")
    .getByText("/swarm", { exact: true })
    .waitFor();
  await snapshot("command-cooperation");
  const previousSize = page.viewportSize();
  await page.setViewportSize({ width: 410, height: 660 });
  await snapshot("commands-narrow");
  assert.equal(
    await page
      .locator(".command-list")
      .evaluate(
        (el) =>
          el.scrollWidth > el.clientWidth ||
          Array.from(el.querySelectorAll("small")).some(
            (c) => c.scrollWidth > c.clientWidth + 1,
          ),
      ),
    false,
  );
  await page.setViewportSize(previousSize);
  assert.equal(
    await page
      .locator(".command-list")
      .getByText("/model", { exact: true })
      .count(),
    0,
  );
  await page
    .locator(".command-list")
    .getByText("/grill-me", { exact: true })
    .click();
  assert.equal(await composer.inputValue(), "/grill-me ");
  await composer.fill("/");
  await snapshot("slash-groups");
  const leftEdges = await page
    .locator(".slash-menu .slash-section, .slash-menu button > span")
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getBoundingClientRect().x;
      }),
    );
  assert.ok(
    leftEdges.length > 5 &&
      Math.max(...leftEdges) - Math.min(...leftEdges) <= 1,
    String(leftEdges),
  );
  const slashSections = await page
    .locator(".slash-menu .slash-section")
    .allTextContents();
  for (const name of [
    "常用",
    "协作",
    "工作流",
    "会话",
    "工作区",
    "设置",
    "技能",
  ])
    assert.ok(slashSections.includes(name), name);
  const slashNames = await page
    .locator(".slash-menu button span")
    .allTextContents();
  assert.equal(new Set(slashNames).size, slashNames.length);
  await composer.fill("已有任务/pla");
  assert.equal(await page.locator(".slash-menu").count(), 0);
  await composer.fill("已有任务 /pla");
  await page
    .locator(".slash-menu button")
    .filter({ hasText: "/plan" })
    .first()
    .click();
  assert.equal(await composer.inputValue(), "/plan 已有任务 ");
  await composer.fill("保留这段 /mod");
  await composer.press("Enter");
  await page.locator(".provider-options").waitFor();
  await escape();
  assert.equal(await composer.inputValue(), "保留这段 ");
  await composer.fill("https://example.org/a/b");
  assert.equal(await page.locator(".slash-menu").count(), 0);
  console.log(
    "PASS: whitespace slash completion preserves existing text and ignores path separators",
  );
  await composer.fill("/swarm 你能做什么");
  assert.equal(
    await page.locator(".cmd-overlay .cmd-token").innerText(),
    "/swarm",
  );
  assert.equal(await page.locator(".cmd-overlay a").count(), 0);
  await snapshot("command-token");
  await composer.fill("/swa");
  await composer.press("Tab");
  assert.equal(await composer.inputValue(), "/swarm");
  await command("/help agent");
  await page
    .locator(".command-list")
    .getByText("/agent", { exact: true })
    .waitFor();
  await escape();
  await composer.fill("/wor");
  await composer.press("Tab");
  assert.equal(await composer.inputValue(), "/workflow");
  await command("/unknown-command");
  assert.equal(await composer.inputValue(), "/unknown-command");
  await page.locator(".toast").filter({ hasText: "未发送给模型" }).click();
  await command("/permissions full");
  await page.locator(".modal").waitFor();
  await escape();
  await command("/model 测试提供商/model-b");
  await command("/effort max");
  await page.locator(".effort-label").filter({ hasText: "Max" }).waitFor();
  await command("/effort high");
  await page.locator(".effort-label").filter({ hasText: "高" }).waitFor();
  await command("/agents");
  await page
    .locator(".agent-settings summary")
    .filter({ hasText: "高级选项" })
    .click();
  const autoTrees = setting("为编程子任务创建独立工作树");
  assert.equal(await autoTrees.isChecked(), false);
  await autoTrees.check();
  assert.equal((await calls("preferences")).at(-1).prefs.auto_worktrees, true);
  await setting("启用子智能体与工作流").check();
  await waitCall("save");
  await click("返回应用");
  await command("/agent off");
  await page.locator(".toolbar").filter({ hasText: "仅主模型" }).waitFor();
  assert.equal((await calls("session")).at(-1).value, false);
  await page.evaluate(() =>
    window.setSteps(["done", "running", "pending", "pending"]),
  );
  assert.equal(await page.locator(".todo-badge").count(), 0);
  await command("/swarm 检查任务");
  await page.locator(".toast").filter({ hasText: "调度已关闭" }).click();
  await command("/team 2 审查");
  assert.equal((await calls("send")).length, 0);
  await page.locator(".toast").filter({ hasText: "调度已关闭" }).click();
  await command("/agent auto");
  await page.waitForFunction(() =>
    window.calls.some(
      (c) => c.cmd === "session" && c.p.op === "dispatch" && c.p.value,
    ),
  );
  await command("/swarm board");
  await page.locator(".todo-sheet").waitFor();
  await escape();
  await command("/swarm tell 2 budget 30000");
  await waitCall("member_brief");
  assert.deepEqual((await calls("member_brief")).at(-1), {
    sid: "one",
    job: "a",
    idx: 2,
    message: "budget 30000",
  });
  assert.equal((await calls("send")).length, 0);
  await command("/swarm cancel 2");
  await click("取消", page.locator(".confirm-dialog"));
  assert.equal((await calls("stop_child")).length, 0);

  console.log(
    "PASS: agent team board shows roles and dependencies; off and cancelled actions do not send",
  );
  await command("/crew");
  await page.locator(".todo-sheet").waitFor();
  assert.equal(await page.locator(".todo-item[data-status=done]").count(), 1);
  await page.getByText(/收到 2 条消息/).waitFor();
  await button("dh/example").waitFor();
  const member = page.locator('.todo-item[data-status="running"]').first();
  await click("查看交接", member);
  await member.getByText(/场地报价已确认/).waitFor();
  await setting("补充给成员 2").fill("预算不超过三万元");
  await click("发送给 #2", member);
  await page.waitForFunction(
    () => window.calls.filter((c) => c.cmd === "member_brief").length === 2,
  );
  assert.equal(
    (await calls("member_brief")).at(-1).message,
    "预算不超过三万元",
  );
  await snapshot("member-inbox");
  await click("收起交接", member);
  console.log(
    "PASS: user briefs from commands and board reach the same member without another parent turn",
  );
  await click("停止第 2 项");
  await click("取消", page.locator(".confirm-dialog"));
  assert.equal((await calls("stop_child")).length, 0);
  if (!(await page.locator(".todo-sheet").isVisible())) await command("/crew");
  await click("停止第 4 项");
  await click("停止子任务", page.locator(".confirm-dialog"));
  assert.deepEqual(await calls("stop_child"), [
    { sid: "one", job: "a", idx: 4 },
  ]);
  if (!(await page.locator(".todo-sheet").isVisible())) await command("/crew");
  console.log(
    "PASS: worktree setting, team inbox counter, isolated child cancellation and confirmation",
  );
  await page.evaluate(() =>
    window.setSteps(["done", "done", "running", "pending"]),
  );
  await page.locator(".todo-item[data-status=done]").nth(1).waitFor();
  await page.evaluate(() =>
    window.setSteps(["done", "done", "failed", "skipped"]),
  );
  await page.locator(".todo-item[data-status=failed]").waitFor();
  await page.evaluate(() => window.setSteps(["done", "done", "done", "done"]));
  await page.locator(".todo-item[data-status=done]").nth(3).waitFor();
  await escape();
  await command("/resume two");
  await command("/resume one");
  assert.equal(await page.locator(".todo-badge,.todo-sheet").count(), 0);
  console.log(
    "PASS: team board is opt-in, without a persistent checklist or completion badge",
  );
  await command("/workflow 只规划，不执行");
  assert.equal(
    await page.locator(".workflow-row textarea").first().inputValue(),
    "只规划，不执行",
  );
  for (let k = 0; k < 3; k++) await click("添加步骤");
  assert.equal(await setting("步骤 3 依赖").inputValue(), "1");
  await setting("步骤 3 依赖").selectOption("0");
  await setting("步骤 3 角色").selectOption("summary");
  assert.equal(await setting("步骤 3 依赖").inputValue(), "0");
  await setting("步骤 4 角色").selectOption("summary");
  assert.equal(await setting("步骤 4 依赖").inputValue(), "all");
  await setting("步骤 4 依赖").selectOption("pick");
  const deps = page.locator(".flow-deps");
  await click("步骤 1", deps);
  await click("步骤 3", deps);
  await click("删除步骤 2");
  assert.equal(await deps.locator("[aria-pressed=true]").count(), 2);
  await escape();
  await command("/review 核对输出");
  assert.equal(await composer.inputValue(), "核对输出");
  assert.equal((await calls("send")).length, 0);
  await command("/recover");
  await page.locator(".recover-list section").first().waitFor();
  assert.ok(await button("等待前置步骤").isDisabled());
  await click("恢复此项", page.locator(".recover-list"));
  await click("取消", page.locator(".confirm-dialog"));
  assert.equal((await calls("resume_child")).length, 0);
  await click("恢复此项", page.locator(".recover-list"));
  await click("恢复此项", page.locator(".confirm-dialog"));
  await waitCall("resume_child");
  assert.deepEqual(
    (await calls("resume_child")).map((p) => [
      p.sid,
      p.idx,
      p.origin,
      p.attempt,
    ]),
    [["one", 3, "original", "a"]],
  );
  console.log(
    "PASS: recover only the selected child, dependency guard and explicit approval",
  );
  await command("/resume three");
  await command("/worktree");
  await click("新建独立工作树");
  await click("创建并打开");
  await click("移除工作树");
  await click("取消", page.locator(".confirm-dialog"));
  assert.equal((await calls("worktree_remove")).length, 0);
  await click("移除工作树");
  await click("移除目录");
  await button("新建独立工作树").waitFor();
  assert.equal((await calls("worktree_add")).at(-1).project, "p");
  assert.deepEqual((await calls("worktree_remove")).at(-1), {
    project: "tree",
    branch: "dh/smoke",
  });
  console.log(
    "PASS: Git worktree creation, navigation, removal confirmation and return to source",
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: local commands, arguments, confirm permissions, no implicit send, task progress, settings and session isolation",
  );
  await page.reload();
  await page.evaluate(() => (window.testTimeline = true));
  await row("第二条").click();
  const underway = page.locator(".underway");
  await underway.locator(".tool-group").nth(1).waitFor();
  assert.equal(await underway.locator(".progress-note").count(), 2);
  assert.equal(await underway.locator(".tool-result").count(), 0);
  const svgMark = underway.locator('.file-mark[data-ext="svg"]');
  await svgMark.waitFor();
  assert.equal(
    await svgMark.evaluate((mark) => {
      const range = document.createRange();
      range.selectNodeContents(mark);
      return range.getClientRects().length;
    }),
    1,
    "SVG file mark must fit on one line",
  );
  await snapshot("timeline-live");
  await underway.getByText("已发送 2 条协作消息").click();
  await underway.getByText("已向成员 #2 发送消息").waitFor();
  await underway.getByText("已运行 3 条命令").click();
  assert.equal(await underway.locator(".tool-result").count(), 0);
  await underway.getByText("npm run build", { exact: true }).click();
  await underway
    .locator(".command-outcome")
    .filter({ hasText: "成功" })
    .waitFor();
  assert.equal(await underway.locator(".tool-result").count(), 1);
  await snapshot("timeline-open");
  console.log(
    "PASS: interleaved updates, nested team and command details, collapsed raw output",
  );
  await page.reload();
  await page.evaluate(() => (window.testArtifacts = true));
  await row("第二条").click();
  const cards = page.locator(".artifact-card");
  await cards.nth(1).waitFor();
  assert.equal((await calls("artifact_export")).length, 0);
  assert.equal((await calls("artifact_read")).length, 0);
  assert.equal(
    await cards.first().locator(".artifact-meta small").textContent(),
    "已保存到本机 · 网站 · HTML",
  );
  const savedLink = page
    .locator('.markdown .artifact-source-link[data-message="2"]')
    .first();
  await savedLink.filter({ hasText: "预览 HTML 动画" }).waitFor();
  await savedLink.hover();
  await page
    .locator(".link-tooltip")
    .filter({
      hasText:
        "C:\\Users\\Alex\\.dh\\workspace\\default\\会话\\任务\\我的 页面.html",
    })
    .waitFor();
  await snapshot("file-hover");
  const popupFile = page.locator(".file-menu");
  const actionFile = (name) =>
    popupFile.getByRole("menuitem", { name, exact: true });
  await savedLink.click({ button: "right" });
  await popupFile.waitFor();
  assert.equal(await page.locator(".link-tooltip").count(), 0);
  await snapshot("file-context");
  await actionFile("打开方式").click();
  await actionFile("选择其他应用…").waitFor();
  await escape();
  await actionFile("复制文件内容").click();
  await page.waitForFunction(() =>
    window.lastCopy?.includes("<h1>会话作品</h1>"),
  );
  assert.deepEqual((await calls("artifact_read")).at(-1), {
    sid: "two",
    message: 2,
  });
  await savedLink.press("Shift+F10");
  await actionFile("复制路径").click();
  await page.waitForFunction(
    () =>
      window.lastCopy ===
      "C:\\Users\\Alex\\.dh\\workspace\\default\\会话\\任务\\我的 页面.html",
  );
  assert.deepEqual((await calls("output_location")).at(-1), {
    sid: "two",
    message: 2,
    action: "path",
  });
  await cards.first().click({ button: "right" });
  await actionFile("另存为…").click();
  assert.deepEqual((await calls("output_location")).at(-1), {
    sid: "two",
    message: 2,
    action: "save_as",
  });
  await savedLink.click({ button: "right" });
  await page.mouse.click(387, 165);
  await popupFile.waitFor({ state: "detached" });
  console.log(
    "PASS: exact receipt path, keyboard and mouse file actions, copy source and save as",
  );
  await savedLink.click();
  await page.locator("iframe.artifact-preview").waitFor();
  assert.equal((await calls("artifact_export")).length, 0);
  await click("关闭工作区面板");
  await page.locator(".artifact-delivery .action-trigger").first().click();
  await click("查看源码", page.locator(".action-menu"));
  await page.locator(".artifact-source").waitFor();
  await click("关闭工作区面板");
  await cards.first().getByText("打开").click();
  const previewFrame = page.locator("iframe.artifact-preview");
  await previewFrame.waitFor();
  assert.equal(await previewFrame.getAttribute("sandbox"), "");
  const previewDoc = page.frameLocator("iframe.artifact-preview");
  await previewDoc.getByText("会话作品").waitFor();
  const previewWidth = await workWidth();
  await startDrag(58);
  assert.equal(
    await previewFrame.evaluate((node) => getComputedStyle(node).pointerEvents),
    "none",
  );
  await page.mouse.up();
  assert.equal(await workWidth(), previewWidth - 58);
  await divider.press("Enter");
  assert.equal(await workWidth(), previewWidth);
  assert.notEqual(
    await previewFrame.evaluate((node) => getComputedStyle(node).pointerEvents),
    "none",
  );
  assert.equal(await previewDoc.locator("svg circle").count(), 1);
  assert.equal(await previewDoc.locator("svg animate").count(), 1);
  const circleX = () =>
    previewDoc.locator("circle").evaluate((circle) => circle.cx.animVal.value);
  const startX = await circleX();
  await page.waitForTimeout(300);
  assert.notEqual(await circleX(), startX, "SVG preview lost its motion");
  assert.equal(
    await previewDoc
      .locator("script,[href],img[src],meta[http-equiv=refresh]")
      .count(),
    0,
  );
  assert.deepEqual((await calls("artifact_read")).at(-1), {
    sid: "two",
    message: 2,
  });
  await click("源码");
  assert.ok(
    (await page.locator(".artifact-source").innerText()).includes("<script>"),
  );
  assert.equal(
    await page.locator(".artifact-bar").getByText("另存为").count(),
    0,
  );
  const exitsBeforePreview = (await calls("exit_app")).length;
  await click("文件", page.locator(".titlebar"));
  await click("退出 DH", page.locator(".titlebar"));
  await page.waitForFunction(
    (count) =>
      window.calls.filter((c) => c.cmd === "exit_app").length === count + 1,
    exitsBeforePreview,
  );
  await title("在文件夹中显示");
  assert.deepEqual((await calls("output_location")).at(-1), {
    sid: "two",
    message: 2,
    reveal: true,
  });
  await page.locator(".artifact-delivery .action-trigger").first().click();
  await click("复制路径", page.locator(".action-menu"));
  await page.waitForFunction(
    () =>
      window.lastCopy ===
      "C:\\Users\\Alex\\.dh\\workspace\\default\\会话\\任务\\我的 页面.html",
  );
  assert.equal((await calls("artifact_export")).length, 0);
  await page.locator(".artifact-delivery .action-trigger").first().click();
  await click("另存为", page.locator(".action-menu"));
  assert.deepEqual((await calls("artifact_export")).at(-1), {
    sid: "two",
    message: 2,
  });
  await click("关闭工作区面板");
  await page
    .locator('.markdown .artifact-source-link[data-message="3"]')
    .click();
  await page
    .locator(".artifact-source")
    .filter({ hasText: "本地文本" })
    .waitFor();
  await click("关闭工作区面板");
  await page
    .locator('.markdown .artifact-source-link[data-message="2"]')
    .click();
  await previewFrame.waitFor();
  await click("关闭工作区面板");
  await page.evaluate(() => (window.testArtifacts = false));
  console.log(
    "PASS: local session file cards, inline filenames, isolated preview, explicit export",
  );
  await page.evaluate(() => (window.testDelivery = true));
  await row("项目聊天").click();
  await page
    .locator(".written-files button")
    .filter({ hasText: "ChatControls.tsx" })
    .click();
  await page.getByLabel("文件路径").waitFor();
  assert.equal(
    await page.getByLabel("文件路径").inputValue(),
    "src/ChatControls.tsx",
  );
  assert.equal((await calls("read")).at(-1).project, "p");
  await snapshot("written-file");
  await click("关闭工作区面板");
  await page.locator(".turn-activity.completed > .activity-toggle").click();
  await page.locator(".cmd-preview").click();
  await page.locator(".tool-result .project-source").first().waitFor();
  assert.deepEqual(
    await page.locator(".tool-result .project-source").allTextContents(),
    ["dist/测试 文件.html", "release/test.zip"],
  );
  await page.locator(".tool-result .project-source").first().click();
  await page.locator("iframe.artifact-preview").waitFor();
  await title("在文件夹中显示");
  assert.deepEqual((await calls("output_location")).at(-1), {
    project: "p",
    path: "dist/测试 文件.html",
    reveal: true,
  });
  await click("关闭工作区面板");
  console.log(
    "PASS: confirmed GitHub command links, project-only output paths and HTML preview",
  );
  await page.evaluate(() => (window.testDelivery = false));
  console.log("PASS: open a delivered file in the matching project editor");
  await command("/agents");
  await setting("启用子智能体与工作流").check();
  await waitCall("save");
  await click("返回应用");
  await command("/check flows");
  await setting("步骤 2 模块").waitFor();
  assert.equal((await calls("workflow_preview")).at(-1).source, "flows");
  assert.equal((await calls("send")).length, 0);
  await escape();
  await command("/agent reviewer");
  await command("/team 3 复核");
  await waitCall("send");
  const team = (await calls("send"))[0];
  assert.equal(team.body, "/team 3 复核");
  assert.equal(team.role, "");
  assert.equal(team.project, "p");
  await command("/run\nexplore: inspect\nreviewer: verify");
  await page.waitForFunction(
    () => window.calls.filter((c) => c.cmd === "send").length === 2,
  );
  const run = (await calls("send"))[1];
  assert.equal(run.body, "/run\nexplore: inspect\nreviewer: verify");
  assert.equal(run.sid, team.sid);
  assert.equal(run.delivery, "queue");
  assert.equal((await calls("stop")).length, 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: /check stays local, /team overrides a one-off role, /run submits a single multiline workflow without interruption",
  );
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await row("第一条").click();
  await command("/agents");
  await setting("启用子智能体与工作流").check();
  await waitCall("save");
  await click("返回应用");
  const modes = [
    "/grill-me 筹备展会",
    "/plan 按访谈制定方案",
    "/swarm 按方案筹备展会",
    "/run-workflow explore: inspect",
  ];
  for (const [i, body] of modes.entries()) {
    await command(body);
    await page.waitForFunction(
      (n) => window.calls.filter((c) => c.cmd === "send").length === n,
      i + 1,
    );
    const request = (await calls("send")).at(-1);
    assert.equal(request.body, body);
    assert.equal(request.delivery, "queue");
    assert.equal(request.role, "");
    assert.equal(request.sid, "one");
  }
  assert.equal((await calls("stop")).length, 0);
  assert.equal((await calls("send")).length, modes.length);
  console.log(
    "PASS: interview, plan, swarm and workflow alias share a session, one queued submission each",
  );
  await page.evaluate(() => window.seedQueue());
  const queued = page.locator(".message-queue .queued");
  const queueMenu = (i) => click("更多排队操作", queued.nth(i));
  await queued.nth(1).waitFor();
  await composer.fill("编辑前的独立草稿");
  await queueMenu(1);
  await snapshot("queue-menu");
  assert.equal(
    await page.locator(".project-bar > button:not(.reference-hint)").count(),
    0,
  );
  await click("编辑消息", page.locator(".action-menu"));
  await page.waitForFunction(
    () => document.querySelector("#prompt").value === "第二条排队消息",
  );
  await composer.fill("修改后的内容");
  await onlyAction("保存修改");
  await click("保存修改");
  await queued.nth(1).getByText("修改后的内容").waitFor();
  assert.equal(await composer.inputValue(), "编辑前的独立草稿");
  await queueMenu(1);
  await click("上移");
  await queued.first().getByText("修改后的内容").waitFor();
  await click("引导", queued.nth(1));
  await queued.first().getByText("原排队消息").waitFor();
  await queueMenu(0);
  await click("关闭排队");
  await click("取消", page.locator(".confirm-dialog"));
  await queueMenu(0);
  await click("在侧边聊天中打开");
  await click("在侧边聊天中发送");
  await button("打开完整聊天").waitFor();
  await click("关闭侧边聊天");
  await row("原排队消息").waitFor();
  await queued.first().getByText("修改后的内容").waitFor();
  await click("删除排队消息", queued.first());
  await queued.first().waitFor({ state: "detached" });
  assert.equal(await composer.inputValue(), "编辑前的独立草稿");
  assert.equal((await calls("send")).length, modes.length);
  assert.equal((await calls("stop")).length, 0);
  console.log(
    "PASS: edit in place, preserve draft, reorder, guide, side chat transfer, remove",
  );
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  const example = [
    "## 展会预算核对",
    "",
    "1. **调研场地**，确认档期与每日费用。",
    "2. 复核两天的场租和设备费，详情见 [场地资料](https://example.org/hall)。",
    "",
    "> 预算上限为 `8,000 元`，已包含设备费。",
    "",
    "| 项目 | 数量 | 合计 |",
    "| --- | ---: | ---: |",
    "| **场租** | 2 天 | 4,000 元 |",
    "| 设备 | 1 套 | 1,200 元 |",
    "",
    "```ts",
    "const total = 2 * 2000 + 1200;",
    "```",
    "",
    "- [x] 已核对报价",
    "- [ ] **待确认**剩余预算用途",
  ].join("\n");
  await page.evaluate((text) => (window.finishedReply = text), example);
  await row("第一条").click();
  await page.locator("article .markdown table").first().waitFor();
  assert.equal(await page.locator(".chat-head .view-switch").count(), 0);
  assert.equal(await button("Shell").count(), 0);
  assert.deepEqual(
    await page
      .locator("article .markdown .task-check")
      .first()
      .evaluate((el) =>
        Array.from(
          el.closest(".markdown").querySelectorAll(".task-check"),
          (c) => c.textContent,
        ),
      ),
    ["☑", "☐"],
  );
  assert.equal(
    await page
      .locator("article .markdown th:last-child")
      .first()
      .evaluate((el) => getComputedStyle(el).textAlign),
    "right",
  );
  await snapshot("formatted-chat");
  await page.setViewportSize({ width: 760, height: 580 });
  await snapshot("formatted-small");
  assert.equal(
    await page
      .locator("article .markdown")
      .first()
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    true,
  );
  await page.locator("article .markdown table").first().waitFor();
  assert.equal((await calls("send")).length, 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: agent Markdown styles, tables, links, code, tasks and resize without resend",
  );
  await page.setViewportSize({ width: 1320, height: 900 });
  const streamMetrics = await page.evaluate(async () => {
    const encoder = new TextEncoder();
    const text = () =>
      document.querySelector(".stream-content .plain")?.textContent ?? "";
    const chunk = "核对文件🌿文本内容与路径，继续执行。";
    let expected = "",
      offset = 0,
      previous = "",
      paints = 0,
      pending = true,
      animated = 0;
    const latencies = [];
    const frame = () =>
      new Promise((resolve) => requestAnimationFrame(resolve));
    const watch = (async () => {
      while (pending) {
        await frame();
        const value = text();
        if (previous !== value) {
          if (
            !expected.startsWith(value) ||
            !value.startsWith(previous) ||
            /[\ud800-\udbff]$/.test(value)
          )
            throw Error("Stream duplicated, rewound or split a surrogate pair");
          paints++;
          previous = value;
        }
      }
    })();
    try {
      for (let i = 0; i < 24; i++) {
        const start = performance.now();
        expected += chunk;
        const size = offset + encoder.encode(chunk).length;
        window.pushChunk({
          sid: "one",
          phase: "正在响应",
          revision: 39,
          from: offset,
          size,
          part: chunk,
        });
        offset = size;
        if (text() !== expected) throw Error("Incoming text deferred or split");
        const ink = document.querySelectorAll(
          ".stream-content .stream-ink",
        ).length;
        if (ink > 96) throw Error("Too many transient text elements");
        animated = Math.max(animated, ink);
        while (text() !== expected) {
          if (performance.now() - start > 1000)
            throw Error("Stream did not catch up");
          await frame();
        }
        latencies.push(performance.now() - start);
        await new Promise((resolve) => setTimeout(resolve, 24));
      }
    } finally {
      pending = false;
      await watch;
    }
    latencies.sort((a, b) => a - b);
    return {
      chunks: latencies.length,
      paints,
      animated,
      median: Number(latencies[12].toFixed(2)),
      p95: Number(latencies[22].toFixed(2)),
    };
  });
  assert.ok(streamMetrics.animated > 0);
  // Even a sparse packet over 256 characters should paint progressively.
  const delays = await page.evaluate(async () => {
    await new Promise((resolve) => setTimeout(resolve, 120));
    const host = document.querySelector(".stream-content .plain");
    const old = host.textContent;
    const part = "按顺序显示这一批文字。".repeat(32);
    const encoder = new TextEncoder();
    window.pushChunk({
      sid: "one", phase: "正在响应", revision: 39, from: encoder.encode(old).length,
      size: encoder.encode(old + part).length, part,
    });
    if (host.textContent !== old + part) throw Error("Lost burst text");
    return [...host.lastChild.childNodes].map((n) => parseFloat(n.style.animationDelay));
  });
  assert.ok(delays.length > 1 && delays.length <= 8);
  assert.ok(delays[0] < delays.at(-1) && delays.at(-1) <= 144);
  await page
    .locator(".stream-content .stream-ink")
    .first()
    .waitFor({ state: "detached" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => {
    const text = document.querySelector(".stream-content .plain").textContent;
    const from = new TextEncoder().encode(text).length;
    window.pushChunk({
      sid: "one",
      phase: "正在生成文件 · 4.0 KiB",
      file: {
        path: "demo.html",
        bytes: 4096,
        edit: false,
        excerpt: "<h2>实时草稿</h2>",
      },
      revision: 39,
      from,
      part: "新增",
      size: from + 6,
    });
  });
  assert.equal(await page.locator(".stream-content .stream-ink").count(), 0);
  assert.equal(await page.locator(".draft-file").count(), 0);
  await page.locator(".live-summary summary").first().click();
  await page
    .locator(".draft-file strong")
    .filter({ hasText: "demo.html" })
    .waitFor();
  assert.equal(
    await page.locator(".draft-file pre").textContent(),
    "<h2>实时草稿</h2>",
  );
  assert.equal(await page.locator(".draft-file h2").count(), 0);
  await snapshot("file-progress");
  await page
    .locator(".live-activity .running-label")
    .filter({ hasText: "正在生成文件" })
    .waitFor();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  console.log(
    "PASS: UTF-8 burst to complete DOM, motion cap, cleanup and file progress (ms)",
    streamMetrics,
  );
  await page.evaluate(() =>
    window.pushPreview(
      "one",
      41,
      "## 核对结果\n\n- [x] **通过**\n\n| 项目 | 数量 |\n| --- | ---: |\n| 场地 | 2 |",
    ),
  );
  await page.locator(".stream-content .markdown table").waitFor();
  await page
    .locator(".stream-content .markdown strong")
    .filter({ hasText: "通过" })
    .waitFor();
  await snapshot("live-agent-preview");
  const stableTable = await page
    .locator(".stream-content table")
    .elementHandle();
  const emit = (part) =>
    page.evaluate((part) => {
      const p = window.preview,
        bytes = new TextEncoder();
      const from = bytes.encode(p.text).length;
      p.text += part;
      window.pushChunk({
        sid: p.sid,
        revision: p.revision,
        phase: "正在响应",
        from,
        part,
        size: from + bytes.encode(part).length,
      });
    }, part);
  await emit("\n\n**状态** 正在处理");
  const paragraph = page.locator(".stream-content .markdown p").last();
  await paragraph.filter({ hasText: "正在处理" }).waitFor();
  await emit("中文🌿连续追加");
  await paragraph.filter({ hasText: "正在处理中文🌿连续追加" }).waitFor();
  assert.ok(await stableTable.evaluate((el) => el.isConnected));
  await emit("\n\n\x60\x60\x60html\n<div>第一行");
  const code = page.locator(".stream-content pre code");
  await code.waitFor();
  await emit("🌿</div>\n第二行");
  await code.filter({ hasText: "第二行" }).waitFor();
  assert.equal(await code.textContent(), "<div>第一行🌿</div>\n第二行");
  await emit("\n\x60\x60\x60\n\n**结束**");
  await page
    .locator(".stream-content strong")
    .filter({ hasText: "结束" })
    .waitFor();
  assert.ok(await stableTable.evaluate((el) => el.isConnected));
  assert.equal(await page.locator(".stream-content pre code div").count(), 0);
  console.log(
    "PASS: retain formatted nodes during inline appends and streamed code fences",
  );
  await page.evaluate(() => window.pushPreview("one", 42, "新一轮"));
  await page
    .locator(".stream-content .plain")
    .filter({ hasText: "新一轮" })
    .waitFor();
  assert.equal(
    await page.locator(".stream-content .markdown table").count(),
    0,
  );
  await click("设置");
  await click("模型设置");
  await page.evaluate(() => (window.stallProbe = true));
  await click("测试 model-a");
  await button("停止等待").waitFor();
  assert.equal(await button("测试 model-a").isDisabled(), true);
  assert.equal(await button("测试 model-b").isEnabled(), true);
  assert.equal(await button("保存供应商").isEnabled(), true);
  await click("测试工具");
  await page.getByText("工具通过 · model-a").waitFor();
  await click("测试 model-b");
  await page.getByText("成功 · model-b").waitFor();
  assert.equal(
    await button("测试 model-a").getAttribute("data-state"),
    "pending",
  );
  assert.equal(await button("测试 model-b").getAttribute("data-state"), "ok");
  await setting("测试模型").selectOption("model-a");
  await button("停止等待").waitFor();
  await page.getByText("工具通过 · model-a").waitFor();
  assert.equal(await page.getByText("成功 · model-b").count(), 0);
  await click("停止等待");
  await page.evaluate(() => {
    window.oldProbe = window.releaseProbe;
    window.releaseProbe = undefined;
  });
  await click("测试 model-a");
  await page.waitForFunction(() => !!window.releaseProbe);
  await page.evaluate(() => window.oldProbe());
  await button("停止等待").waitFor();
  assert.equal(
    await button("测试 model-a").getAttribute("data-state"),
    "pending",
  );
  await click("返回应用");
  await composer.waitFor();
  await page.evaluate(() => window.releaseProbe());
  assert.equal(await page.getByText("成功 · model-a").count(), 0);
  await page.reload();
  await row("第一条").click();
  await command("/effort max");
  await row("第二条").click();
  await page.locator(".effort-label").filter({ hasText: "Max" }).waitFor();
  await command("/new");
  await page.locator(".effort-label").filter({ hasText: "Max" }).waitFor();
  await page.reload();
  await row("项目聊天").click();
  await page.locator(".effort-label").filter({ hasText: "Max" }).waitFor();
  await composer.fill("test profile effort");
  await composer.press("Enter");
  await waitCall("send");
  assert.equal((await calls("send")).at(-1).effort, "max");
  console.log(
    "PASS: effort survives provider/model changes, chat switches, new chat and reload through submission",
  );
  await page.reload();
  await page.evaluate(() => (window.failedRequest = "tool"));
  await row("第一条").click();
  const failure = page.locator(".request-failure");
  await failure.waitFor();
  assert.equal(await button("在新分支重试").count(), 0);
  await row("第二条").click();
  await page.evaluate(() => (window.failedRequest = "plain"));
  for (const [reason, title, settings, retry, expanded] of [
    ["模型请求未完成: HTTP 429 · POST /chat：服务商报告额度不足", "可用额度不足", false, true, false],
    ["模型请求未完成: HTTP 503 · POST /chat", "服务暂时不可用", true, true, false],
    ["模型请求未完成: 模型连接提前关闭，未收到结束事件", "响应中断", false, true, false],
    ["已达到模型输出上限。", "已达输出上限", true, false, false],
    ["工作流步骤 3 失败: 本地读写失败", "工作流未完成", false, false, true],
  ]) {
    await page.evaluate((text) => (window.failureReason = text), reason);
    await row("第一条").click();
    await failure.getByText(title, { exact: true }).waitFor();
    assert.equal(await failure.locator("details").evaluate((el) => el.open), expanded);
    assert.equal(await button("模型设置", failure).isVisible(), settings);
    assert.equal(await button("在新分支重试", failure).isVisible(), retry);
    await row("第二条").click();
    await failure.waitFor({ state: "detached" });
  }
  await page.evaluate(() => (window.failureReason = "任务已停止。请核对已执行的操作。"));
  await row("第一条").click();
  await page.locator(".request-stopped").waitFor();
  assert.equal(await failure.count(), 0);
  await row("第二条").click();
  await page.locator(".request-stopped").waitFor({ state: "detached" });
  await page.evaluate(() => (window.failureReason = null));
  console.log("PASS: actionable model, quota, stream and workflow errors, neutral cancellation");
  await row("第一条").click();
  await button("在新分支重试").waitFor();
  assert.equal(await failure.locator("details").evaluate((e) => e.open), false);
  await failure.locator("summary").click();
  assert.match(await failure.innerText(), /Magpie/);
  await click("复制原因", failure);
  await page.waitForFunction(() => window.lastCopy?.includes("HTTP 403"));
  assert.match(await page.evaluate(() => window.lastCopy), /Magpie/);
  await failure.locator("summary").click();
  await page.locator("article.user").first().hover();
  await click("编辑消息");
  const editing = page.getByLabel("编辑此消息");
  assert.equal(await editing.evaluate((el) => getComputedStyle(el).outlineStyle), "none");
  await snapshot("request-edit");
  await escape();
  await click("模型设置", failure);
  await click("返回应用");
  await click("在新分支重试");
  await waitCall("send");
  const replay = (await calls("send")).at(-1);
  assert.equal(replay.source, "one");
  assert.equal(replay.before, 1);
  assert.notEqual(replay.sid, replay.source);
  assert.match(replay.body, /动态 SVG/);
  console.log("PASS: single edit focus, 403 details, settings and branch retry without replaying tools");
  assert.deepEqual(errors, []);
  console.log(
    "PASS: parallel connection and tool probes, model switching, cancellation and late response isolation",
  );
} finally {
  await browser.close();
  if (server) await server.close();
}
