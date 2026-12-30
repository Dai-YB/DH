import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import {
  renderContract,
  contractWarnings,
  LocalRouter,
  Mesh,
  findRouterBinary,
} from "meshcall";

// Compile decorators in memory. No cloud, user credentials or persistent state.
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("./services.ts", import.meta.url))],
  bundle: true,
  write: false,
  platform: "node",
  packages: "external",
  format: "esm",
  target: "node22",
});
const code = outputFiles[0].text;
const sdk = import.meta.resolve("meshcall");
const compiled = code.replaceAll(
  'from "meshcall"',
  "from " + JSON.stringify(sdk),
);
const { services } = await import(
  "data:text/javascript;base64," + Buffer.from(compiled).toString("base64")
);
// Use the pinned SDK's actual Zod argument/result schemas on both sides.
const { bindService } = await import(new URL("./contract-core.js", sdk));
function method(service, name) {
  return bindService(service).spec.methods.find((m) => m.name === name);
}
async function invoke(service, name, req = {}) {
  const rpc = method(service, name);
  return rpc.response.parse(await service[name](rpc.request.parse(req)));
}

const target = { session_id: "dh:one" },
  other = { session_id: "dh:two" };
const send = {
  ...target,
  client_msg_id: "x",
  parts: [{ type: "text", text: "下一步" }],
};
const timestamp = 1700000000000;
function fixture(control = false) {
  const data = {
    control,
    title: "one",
    running: null,
    pending: 0,
    paused: false,
    waiting: false,
    phase: "执行中",
    text: "",
    messages: [
      {
        id: 1,
        kind: "user",
        body: "request",
        job: "job1",
        created_at: timestamp,
      },
      {
        id: 2,
        kind: "tool",
        body: "读取文件",
        job: "job1",
        created_at: timestamp + 1000,
      },
      {
        id: 3,
        kind: "assistant",
        body: "response",
        job: "job1",
        created_at: timestamp + 2000,
      },
    ],
  };
  const actions = [];
  const call = async (r) => {
    if (r.action === "list")
      return {
        control: data.control,
        sessions: [
          {
            sid: "one",
            title: data.title,
            project: "",
            updated: timestamp,
            running: !!data.running,
            waiting: data.waiting,
            paused: data.paused,
            pending: data.pending,
          },
        ],
      };
    assert.equal(r.sid, "one");
    if (r.action === "state") return structuredClone(data);
    actions.push(r);
    if (r.action === "send") {
      const id = "job" + (actions.length + 1);
      if (!data.running) {
        data.messages.push({
          id: 4,
          kind: "user",
          body: r.body,
          job: id,
          created_at: timestamp + 3000,
        });
        data.running = id;
      } else data.pending++;
      return { ok: true, id };
    }
    if (r.action === "stop") {
      assert.equal(r.job, data.running);
      data.running = null;
      return { ok: true };
    }
    throw Error("unexpected operation");
  };
  const list = services(call, { deviceId: "dh-device", version: "0.1.2" });
  const [agents, sessions, device, runtimes] = list;
  return { agents, sessions, device, runtimes, list, data, actions };
}

test("Only the shared DH agent and session are exposed", async () => {
  const { agents, sessions, list } = fixture();
  assert.deepEqual(list.flatMap(contractWarnings), []);
  const names = JSON.parse(renderContract(list)).services.map((s) => [
    s.name,
    s.methods.map((m) => m.name),
  ]);
  assert.deepEqual(names, [
    ["aap.v1.Agents", ["get_agents", "watch_agents", "inspect_context"]],
    [
      "aap.v1.Sessions",
      [
        "get_sessions",
        "watch_sessions",
        "create",
        "get_session",
        "get_snapshot",
        "get_timeline",
        "get_commands",
        "get_slots",
        "watch",
        "send",
        "interrupt",
      ],
    ],
    [
      "aa.v3.Device",
      [
        "info",
        "list_projects",
        "lan_list_peers",
        "list_paired_clients",
        "get_update_state",
        "fs_list",
        "fs_search",
        "fs_stat",
        "fs_read",
        "git_status",
        "git_diff",
        "watch",
      ],
    ],
    [
      "aa.v3.Agents",
      [
        "list",
        "refresh_scan",
        "get_settings",
        "auth_status",
        "check_updates",
        "watch",
      ],
    ],
    ["aa.v3.Logs", ["list", "watch"]],
    ["aa.v3.Terminals", ["list", "create"]],
    ["aa.v3.Previews", ["list", "list_ports", "watch", "open"]],
  ]);
  assert.equal((await invoke(agents, "get_agents")).agents[0].id, "dh");
  assert.equal(
    (await invoke(sessions, "get_sessions")).sessions[0].id,
    "dh:one",
  );
  assert.deepEqual(
    (await invoke(sessions, "get_sessions", { cwd: "/other" })).sessions,
    [],
  );
  assert.deepEqual(
    (await invoke(sessions, "get_sessions", { agent: "other" })).sessions,
    [],
  );
  const snapshot = await invoke(sessions, "get_snapshot", target);
  assert.equal(snapshot.turns[0].items.length, 3);
  assert.equal(snapshot.session.turn_count, 1);
  assert.deepEqual(snapshot.session.capabilities.send, {
    supported: true,
    available: false,
    reason: "locked_by_other_writer",
  });
  assert.equal(snapshot.turns[0].started_at, new Date(timestamp).toISOString());
  assert.equal(snapshot.session.created_at, snapshot.turns[0].started_at);
  assert.equal(
    snapshot.session.updated_at,
    new Date(timestamp + 2000).toISOString(),
  );
  const ctx = { signal: new AbortController().signal };
  const watch = agents.watch_agents({}, ctx);
  const listing = sessions.watch_sessions({}, ctx);
  assert.equal(
    method(agents, "watch_agents").outputItem.parse((await watch.next()).value)
      .type,
    "agents_snapshot",
  );
  assert.equal(
    method(sessions, "watch_sessions").outputItem.parse(
      (await listing.next()).value,
    ).type,
    "sessions_snapshot",
  );
  await watch.return();
  await listing.return();
});

test("Web v3 overview and both watches expose a virtual project and the shared AAP agent only", async () => {
  const { device, runtimes, agents, sessions, actions } = fixture();
  const [
    info,
    {
      agents: [runtime],
    },
    { projects },
    aap,
    overview,
  ] = await Promise.all([
    invoke(device, "info"),
    invoke(runtimes, "list"),
    invoke(device, "list_projects", {
      include_archived: false,
      sort_mode: "recent",
    }),
    invoke(agents, "get_agents"),
    invoke(sessions, "get_sessions", { summary_only: true }),
  ]);
  assert.equal(info.device_id, "dh-device");
  assert.equal(info.connector_version, "0.1.2");
  assert.equal(info.allow_mcp, false);
  assert.ok(info.max_rpc_file_bytes > 0);
  assert.equal(info.settings.default_cwd, "/DH");
  assert.deepEqual(
    projects.map((p) => p.cwd),
    ["/DH"],
  );
  assert.equal(overview.sessions[0].cwd, projects[0].cwd);
  assert.equal(overview.sessions[0].agent.id, runtime.agent_id);
  assert.equal(runtime.agent_id, aap.agents[0].id);
  assert.equal(runtime.protocol, "aap");
  assert.equal(runtime.enabled && runtime.installed, true);
  assert.equal(runtime.session_count, 1);
  assert.equal(runtime.program, null);
  assert.deepEqual(runtime.scratch_dirs, []);
  for (const service of [device, runtimes]) {
    const ac = new AbortController();
    const watcher = service.watch({}, { signal: ac.signal });
    const snapshot = method(service, "watch").outputItem.parse(
      (await watcher.next()).value,
    );
    assert.equal(snapshot.type, "snapshot");
    if (service === device) {
      assert.equal(snapshot.info.device_id, info.device_id);
      assert.deepEqual(snapshot.projects, projects);
    } else assert.deepEqual(snapshot.agents, [runtime]);
    ac.abort();
    assert.equal((await watcher.next()).done, true);
  }
  await assert.rejects(invoke(device, "list_projects", { cwd: "/other" }));
  await assert.rejects(invoke(runtimes, "list", { program: "anything" }));
  assert.deepEqual(actions, []);
});

test("Web v3 settings are read-only and never probe accounts, launch commands or LAN peers", async () => {
  const [, , device, runtimes] = services(
    async () => {
      assert.fail("settings must not call the desktop bridge");
    },
    { deviceId: "dh-device", version: "0.1.2" },
  );
  const dh = { agent_id: "dh" };
  const [settings, auth, peers, paired, update] = await Promise.all([
    invoke(runtimes, "get_settings", dh),
    invoke(runtimes, "auth_status", dh),
    invoke(device, "lan_list_peers", { include_disabled: true }),
    invoke(device, "list_paired_clients"),
    invoke(device, "get_update_state"),
  ]);
  assert.deepEqual(settings, {
    ...dh,
    name: "DH",
    kind: "custom",
    protocol: "aap",
    enabled: true,
    command: null,
    args: null,
    supports_args: false,
    base_args: [],
    env_keys: [],
    scratch_dirs: [],
    default_scratch_dirs: [],
    agy_app_data_dir: null,
    updated_at: null,
  });
  assert.deepEqual(auth, {
    ...dh,
    status: "unknown",
    account_label: null,
    auth_method: null,
    can_sign_in: false,
    can_sign_out: false,
    error: null,
  });
  assert.deepEqual(peers, { peers: [] });
  assert.deepEqual(await invoke(device, "lan_list_peers"), peers);
  assert.deepEqual(paired, { profile_id: null, clients: [] });
  assert.equal(update.status, "unsupported");
  assert.equal(update.current_version, "0.1.2");
  const { updates } = await invoke(runtimes, "check_updates");
  assert.deepEqual(
    await invoke(runtimes, "check_updates", { ...dh, force: true }),
    { updates },
  );
  assert.equal(updates[0].status, "unsupported");
  assert.equal(updates[0].update_command, null);
  for (const name of ["get_settings", "auth_status", "check_updates"]) {
    await assert.rejects(invoke(runtimes, name, { agent_id: "other" }));
    await assert.rejects(invoke(runtimes, name, { ...dh, command: "other" }));
  }
  await assert.rejects(invoke(runtimes, "get_settings"));
  await assert.rejects(invoke(device, "lan_list_peers", { address: "other" }));
  await assert.rejects(
    invoke(device, "lan_list_peers", { include_disabled: "true" }),
  );
});

test(
  "MeshCall registers the seven targeted services in strict mode on loopback",
  { timeout: 10000 },
  async (t) => {
    try {
      findRouterBinary();
    } catch {
      return t.skip("optional MeshCall router is unavailable");
    }
    const { list } = fixture();
    const instanceId = "dh-device";
    const router = await LocalRouter.start({ host: "127.0.0.1", port: 0 });
    const server = new Mesh(router);
    const client = new Mesh(router);
    try {
      server.mount(...list, {
        instanceId,
        strict: true,
        accessLog: false,
        acceptTunnels: true,
      });
      await server.startServing({ instanceId, strict: true, accessLog: false });
      const get = (name, method, req = {}) =>
        client.unary(name, method, req, {
          instance: instanceId,
          timeoutMs: 2000,
        });
      assert.equal((await get("aa.v3.Device", "info")).device_id, instanceId);
      assert.deepEqual(
        await get("aa.v3.Device", "lan_list_peers", { include_disabled: true }),
        { peers: [] },
      );
      const dh = { agent_id: "dh" };
      const settings = await get("aa.v3.Agents", "get_settings", dh);
      assert.equal(settings.command, null);
      assert.equal(settings.protocol, "aap");
      assert.equal(
        (await get("aa.v3.Agents", "auth_status", dh)).status,
        "unknown",
      );
      assert.deepEqual(
        await get("aa.v3.Agents", "refresh_scan"),
        await get("aa.v3.Agents", "list"),
      );
      await assert.rejects(
        get("aa.v3.Agents", "get_settings", { agent_id: "other" }),
      );
      assert.equal(
        (
          await get("aa.v3.Device", "list_projects", {
            include_archived: false,
          })
        ).projects[0].cwd,
        "/DH",
      );
      assert.equal(
        (await get("aa.v3.Agents", "list")).agents[0].agent_id,
        "dh",
      );
      assert.equal(
        (await get("aap.v1.Agents", "get_agents")).agents[0].id,
        "dh",
      );
      const context = await get("aap.v1.Agents", "inspect_context", {
        agent: "dh",
        cwd: "~",
      });
      assert.equal(context.cwd, "/DH");
      assert.equal(context.capabilities.send.available, false);
      assert.equal(
        (await get("aap.v1.Sessions", "get_sessions", { summary_only: true }))
          .sessions[0].cwd,
        "/DH",
      );
      for (const [name, method, type] of [
        ["aa.v3.Device", "watch", "snapshot"],
        ["aa.v3.Agents", "watch", "snapshot"],
        ["aap.v1.Sessions", "watch_sessions", "sessions_snapshot"],
      ]) {
        const abort = new AbortController();
        const events = client.serverStream(
          name,
          method,
          method === "watch_sessions" ? { summary_only: true } : {},
          { instance: instanceId, signal: abort.signal, timeoutMs: 2000 },
        );
        try {
          const first = await events[Symbol.asyncIterator]().next();
          assert.equal(first.value.type, type);
        } finally {
          abort.abort();
        }
      }
    } finally {
      await Promise.allSettled([client.close(), server.close()]);
      await router.stop();
    }
  },
);

test("Read-only, foreign sessions, files, commands and unsupported actions are denied", async () => {
  const { sessions, data, actions } = fixture();
  assert.equal(
    (await invoke(sessions, "get_session", target)).session.capabilities.send
      .available,
    false,
  );
  await assert.rejects(invoke(sessions, "send", send), {
    code: "permission_denied",
  });
  await assert.rejects(invoke(sessions, "interrupt", target), {
    code: "permission_denied",
  });
  data.control = true;
  for (const name of [
    "get_snapshot",
    "get_session",
    "get_timeline",
    "interrupt",
    "get_slots",
    "get_commands",
  ])
    await assert.rejects(
      invoke(
        sessions,
        name,
        name === "get_timeline" ? { ...other, max_turns: 1 } : other,
      ),
      { code: "permission_denied" },
    );
  await assert.rejects(
    sessions.watch(other, { signal: new AbortController().signal }).next(),
    { code: "permission_denied" },
  );
  for (const invalid of [
    { ...send, ...other },
    { ...send, slot_id: "other" },
    { ...send, command: { id: "a", name: "a" } },
    { ...send, delivery: "unsupported" },
    { ...send, parts: [{ type: "file_ref", path: "/x" }] },
    { ...send, parts: [{ type: "text", text: "   /help" }] },
    { ...send, parts: [{ type: "text", text: "字".repeat(2001) }] },
    { ...send, permission: "full" },
  ])
    await assert.rejects(invoke(sessions, "send", invalid));
  assert.deepEqual(actions, []);
});

test("Idempotent follow-ups, paging, enqueue and interrupt use the scoped bridge", async () => {
  const { sessions, actions } = fixture(true);
  const [one, two] = await Promise.all([
    invoke(sessions, "send", { ...send, delivery: "auto" }),
    invoke(sessions, "send", { ...send, delivery: "auto" }),
  ]);
  assert.deepEqual(one, two);
  assert.deepEqual(actions, [{ action: "send", sid: "one", body: "下一步" }]);
  const snap = await invoke(sessions, "get_snapshot", {
    ...target,
    max_turns: 1,
  });
  assert.equal(snap.turns[0].items[0].client_msg_id, "x");
  assert.equal(snap.turns[0].id, one.turn_id);
  assert.equal(snap.has_more, true);
  const earlier = await invoke(sessions, "get_timeline", {
    ...target,
    epoch: snap.epoch,
    before_turn_seq: snap.turns[0].seq,
    max_turns: 1,
  });
  assert.equal(earlier.turns[0].id, "tjob1");
  const abort = new AbortController();
  const watch = sessions.watch(target, { signal: abort.signal });
  assert.equal((await watch.next()).value.type, "snapshot");
  const queued = await invoke(sessions, "send", {
    ...send,
    delivery: "queue",
    client_msg_id: "y",
  });
  assert.deepEqual(queued, { outcome: "queued", queue_id: "job3" });
  const steering = await invoke(sessions, "send", {
    ...send,
    delivery: "steer",
    client_msg_id: "z",
  });
  assert.deepEqual(steering, { outcome: "queued", queue_id: "job4" });
  const pending = await invoke(sessions, "get_snapshot", target);
  assert.deepEqual(
    pending.queued.map((m) => m.client_msg_id),
    ["y", "z"],
  );
  assert.match(pending.queued[1].parts[0].text, /排队中/);
  const queueEvent = method(sessions, "watch").outputItem.parse(
    (await watch.next()).value,
  );
  assert.deepEqual(queueEvent, {
    type: "queued_upsert",
    queued: pending.queued,
  });
  abort.abort();
  await watch.return();
  assert.ok(actions.every((a) => a.action === "send"));
  assert.deepEqual(await invoke(sessions, "interrupt", target), { ok: true });
  assert.deepEqual(actions.at(-1), { action: "stop", sid: "one", job: "job2" });
});

test(
  "The watch stream updates live text and stops polling on abort",
  { timeout: 5000 },
  async () => {
    const { sessions, data } = fixture(true);
    await invoke(sessions, "send", send);
    const ac = new AbortController();
    const request = method(sessions, "watch").request.parse({
      ...target,
      max_turns: 12,
      include_commands: false,
      slot_kinds: ["timeline", "checklist"],
    });
    const w = sessions.watch(request, { signal: ac.signal });
    const validate = (it) =>
      method(sessions, "watch").outputItem.parse(it.value);
    assert.equal(validate(await w.next()).type, "snapshot");
    data.text = "你好";
    assert.equal(validate(await w.next()).type, "turn_upsert");
    data.text += "世界";
    const update = validate(await w.next());
    assert.equal(update.type, "item_upsert");
    assert.equal(update.item.parts[0].text, "你好世界");
    // DH may persist a final before clearing the last streaming text.
    data.messages.push({
      id: 5,
      job: data.running,
      kind: "assistant",
      body: "最终答复",
      created_at: timestamp + 4000,
    });
    const final = validate(await w.next());
    assert.equal(final.type, "snapshot");
    assert.deepEqual(
      final.snapshot.turns.at(-1).items.map((i) => i.parts?.[0].text),
      ["下一步", "最终答复"],
    );
    assert.equal(final.snapshot.turns.at(-1).status, "completed");
    data.running = null;
    data.text = "";
    const idle = validate(await w.next());
    assert.equal(idle.type, "session_upsert");
    assert.equal(idle.session.status, "idle");
    assert.equal(idle.session.turn_count, 2);
    ac.abort();
    assert.equal((await w.next()).done, true);
  },
);

function globalFixture(control = true) {
  const actions = [];
  const rows = new Map();
  const add = (sid) =>
    rows.set(sid, {
      sid,
      title: "会话" + sid,
      project: "项目" + sid,
      updated: timestamp,
      control,
      running: null,
      waiting: false,
      paused: false,
      pending: 0,
      text: "",
      phase: "执行中",
      messages: [],
    });
  add("one");
  add("two");
  const call = async (r) => {
    if (r.action === "list")
      return {
        control,
        sessions: [...rows.values()].map(
          ({
            sid,
            title,
            project,
            updated,
            running,
            pending,
            paused,
            waiting,
          }) => ({
            sid,
            title,
            project,
            updated,
            running: !!running,
            pending,
            paused,
            waiting,
          }),
        ),
      };
    if (r.action === "create") {
      actions.push(r);
      const sid = "new" + rows.size;
      add(sid);
      return { sid };
    }
    const row = rows.get(r.sid);
    if (!row) throw Error("archived or unknown");
    if (r.action === "state") return structuredClone(row);
    actions.push(r);
    if (r.action === "send") {
      const id = row.messages.length + 1;
      row.running = "job-" + r.sid + (id === 1 ? "" : "-" + id);
      row.messages.push({
        id,
        kind: "user",
        body: r.body,
        job: row.running,
        created_at: timestamp,
      });
      return { ok: true, id: row.running };
    }
    if (r.action === "stop") {
      assert.equal(r.job, row.running);
      row.running = null;
      return { ok: true };
    }
    throw Error("unexpected request");
  };
  const [agents, sessions] = services(call);
  return { agents, sessions, actions, rows, add };
}
test("Project display metadata never publishes an absolute local or SSH directory", async () => {
  const { sessions, rows } = globalFixture(false);
  rows.get("one").project = "C:\\private\\dir";
  rows.get("two").project = "host:/home/private";
  const overview = await invoke(sessions, "get_sessions", {
    summary_only: true,
  });
  assert.ok(overview.sessions.every((s) => s.cwd === "/DH" && !s.summary));
  assert.doesNotMatch(JSON.stringify(overview), /private/);
});
test(
  "Switching sessions preserves independent streams, epochs, receipts and cancellation",
  { timeout: 8000 },
  async () => {
    const { sessions, actions, rows } = globalFixture();
    const first = await invoke(sessions, "get_sessions", {
      limit: 1,
      summary_only: true,
    });
    const second = await invoke(sessions, "get_sessions", {
      limit: 1,
      cursor: first.next_cursor,
    });
    assert.equal(first.sessions[0].id, "dh:one");
    assert.equal(second.sessions[0].id, "dh:two");
    const inputs = [
      { ...send, parts: [{ type: "text", text: "one" }] },
      { ...send, ...other, parts: [{ type: "text", text: "two" }] },
    ];
    const sent = await Promise.all(
      inputs.map((r) => invoke(sessions, "send", r)),
    );
    assert.notEqual(sent[0].item_id, sent[1].item_id);
    assert.equal(actions.length, 2);
    const a = new AbortController(),
      b = new AbortController();
    const wa = sessions.watch(target, { signal: a.signal }),
      wb = sessions.watch(other, { signal: b.signal });
    const [snapA, snapB] = await Promise.all([wa.next(), wb.next()]);
    assert.notEqual(snapA.value.snapshot.epoch, snapB.value.snapshot.epoch);
    for (const [event, sid] of [
      [snapA, "one"],
      [snapB, "two"],
    ]) {
      assert.equal(event.value.snapshot.session.id, "dh:" + sid);
      assert.equal(event.value.snapshot.turns[0].items[0].parts[0].text, sid);
    }
    rows.get("one").text = "first only";
    rows.get("two").text = "second only";
    const live = await Promise.all([wa.next(), wb.next()]);
    assert.deepEqual(
      live.map((e) => e.value.turn.items.at(-1).parts[0].text),
      ["first only", "second only"],
    );
    a.abort();
    assert.equal((await wa.next()).done, true);
    await invoke(sessions, "interrupt", target);
    assert.deepEqual(actions.at(-1), {
      action: "stop",
      sid: "one",
      job: "job-one",
    });
    assert.equal(rows.get("two").running, "job-two");
    rows.delete("two");
    assert.deepEqual((await wb.next()).value, {
      type: "session_deleted",
      session_id: "dh:two",
    });
    assert.equal((await wb.next()).done, true);
    await assert.rejects(invoke(sessions, "get_snapshot", other), {
      code: "permission_denied",
    });
    await assert.rejects(invoke(sessions, "send", { ...send, ...other }), {
      code: "permission_denied",
    });
  },
);
test(
  "Watch sessions reports additions, updates and removals without reading private timelines",
  { timeout: 8000 },
  async () => {
    const { sessions, rows, add } = globalFixture();
    const ac = new AbortController();
    const w = sessions.watch_sessions(
      { summary_only: true },
      { signal: ac.signal },
    );
    const next = async () =>
      method(sessions, "watch_sessions").outputItem.parse(
        (await w.next()).value,
      );
    assert.deepEqual(
      (await next()).sessions.map((s) => s.id),
      ["dh:one", "dh:two"],
    );
    rows.delete("one");
    rows.get("two").title = "renamed";
    add("three");
    assert.deepEqual(await next(), {
      type: "session_deleted",
      session_id: "dh:one",
    });
    assert.equal((await next()).session.title, "renamed");
    assert.equal((await next()).session.id, "dh:three");
    ac.abort();
    assert.equal((await w.next()).done, true);
  },
);
test("Creating a standalone DH session requires control and rejects caller-selected paths and options", async () => {
  const create = {
    client_request_id: "request",
    agent: "dh",
    cwd: "/DH",
    initial_send: {
      client_msg_id: "first",
      parts: [{ type: "text", text: "first message" }],
    },
  };
  const readonly = globalFixture(false);
  assert.equal(
    (await invoke(readonly.agents, "get_agents")).agents[0].capabilities
      .create_session.available,
    false,
  );
  await assert.rejects(invoke(readonly.sessions, "create", create), {
    code: "permission_denied",
  });
  assert.deepEqual(readonly.actions, []);
  const { sessions, agents, actions, rows } = globalFixture();
  assert.equal(
    (await invoke(agents, "inspect_context", { agent: "dh", cwd: "/DH" })).cwd,
    "/DH",
  );
  for (const invalid of [
    { cwd: "C:\\private" },
    { cwd: "/DH/.." },
    { agent: "other" },
    { selections: { permission: "full" } },
    { ext: { execute: true } },
    {
      initial_send: {
        client_msg_id: "x",
        parts: [{ type: "text", text: " /workflow" }],
      },
    },
  ]) {
    await assert.rejects(invoke(sessions, "create", { ...create, ...invalid }));
  }
  assert.deepEqual(actions, []);
  const [result, dup] = await Promise.all([
    invoke(sessions, "create", create),
    invoke(sessions, "create", create),
  ]);
  assert.deepEqual(result, dup);
  assert.equal(result.session.id, "dh:new2");
  assert.equal(result.send_result.outcome, "started");
  assert.deepEqual(actions, [
    { action: "create" },
    { action: "send", sid: "new2", body: "first message" },
  ]);
  await assert.rejects(
    invoke(sessions, "create", { ...create, initial_send: undefined }),
  );
  rows.delete("new2");
  await assert.rejects(invoke(sessions, "create", create), {
    code: "permission_denied",
  });
  assert.equal(actions.length, 2);
});

test("Desktop bridge errors are absent from remote errors and logs", async () => {
  const [, sessions, , , logs] = services(async ({ action }) => {
    if (action === "list") return { control: true, sessions: [] };
    throw Error("secret-error-detail");
  });
  await assert.rejects(
    invoke(sessions, "create", { client_request_id: "sensitive-request" }),
    (error) =>
      error.code === "unavailable" && !error.message.includes("secret"),
  );
  const events = await invoke(logs, "list");
  assert.ok(events.entries.some((event) => event.level === "warn"));
  assert.doesNotMatch(JSON.stringify(events), /secret|sensitive-request/);
});

test("Web v3 Home prepares, creates, watches and follows up in the virtual DH workspace", async () => {
  const { agents, sessions, rows, actions } = globalFixture();
  // DirectoryOptions in web-v3 sends "~" for Home. No project omits cwd.
  const home = { agent: "dh", cwd: "~" };
  for (const req of [
    home,
    { agent: "dh" },
    { agent: "dh", cwd: "" },
    { ...home, draft_selections: {} },
  ]) {
    const ctx = await invoke(agents, "inspect_context", req);
    assert.equal(ctx.cwd, "/DH");
    assert.deepEqual(ctx.selections, []);
    assert.equal(ctx.capabilities.send.available, true);
  }
  const req = {
    ...home,
    client_request_id: "req_001",
    initial_send: {
      client_msg_id: "msg_001",
      parts: [{ type: "text", text: "第一条" }],
      delivery: "auto",
    },
  };
  const created = await invoke(sessions, "create", req);
  const session_id = created.session.id;
  assert.equal(created.session.cwd, "/DH");
  assert.equal(created.send_result.outcome, "started");
  for (const cwd of ["/DH", undefined, ""])
    assert.deepEqual(
      await invoke(sessions, "create", { ...req, cwd }),
      created,
    );
  assert.ok(
    (
      await invoke(sessions, "get_sessions", { ...home, summary_only: true })
    ).sessions.some((s) => s.id === session_id),
  );
  const watch = method(sessions, "watch");
  const read = watch.request.parse({
    session_id,
    max_turns: 12,
    include_commands: false,
    slot_kinds: ["timeline", "checklist"],
  });
  const ac = new AbortController();
  const stream = sessions.watch(read, { signal: ac.signal });
  const initial = watch.outputItem.parse((await stream.next()).value);
  assert.equal(initial.type, "snapshot");
  const first = initial.snapshot.turns[0].items[0];
  assert.equal(first.client_msg_id, req.initial_send.client_msg_id);
  assert.deepEqual(first.parts, req.initial_send.parts);
  const row = rows.get("new2");
  row.text = "正在回复";
  const delta = watch.outputItem.parse((await stream.next()).value);
  assert.equal(delta.type, "turn_upsert");
  assert.equal(delta.turn.items.at(-1).parts[0].text, row.text);
  ac.abort();
  await stream.return();
  row.messages.push({
    id: 2,
    kind: "assistant",
    body: "已回复",
    job: row.running,
    created_at: timestamp + 1000,
  });
  row.running = null;
  row.text = "";
  const follow = {
    session_id,
    client_msg_id: "msg_002",
    parts: [{ type: "text", text: "继续" }],
    delivery: "auto",
  };
  const receipt = await invoke(sessions, "send", follow);
  assert.equal(receipt.outcome, "started");
  assert.deepEqual(await invoke(sessions, "send", follow), receipt);
  const snapshot = await invoke(sessions, "get_snapshot", read);
  assert.equal(snapshot.turns.length, 2);
  assert.equal(snapshot.turns[0].items[1].parts[0].text, "已回复");
  assert.equal(snapshot.turns[1].items[0].client_msg_id, "msg_002");
  assert.deepEqual(actions, [
    { action: "create" },
    { action: "send", sid: "new2", body: "第一条" },
    { action: "send", sid: "new2", body: "继续" },
  ]);
});

test("Home is an exact alias and cannot grant filesystem or control access", async () => {
  const { agents, sessions, actions } = globalFixture();
  const home = { agent: "dh", cwd: "~" };
  for (const cwd of [
    "~/",
    "~/work",
    "~\\private",
    "~user",
    " ~",
    "~\u0000",
    "/DH/..",
    "C:\\Users\\Example",
    "/home/person",
    null,
  ]) {
    await assert.rejects(invoke(agents, "inspect_context", { ...home, cwd }));
    await assert.rejects(
      invoke(sessions, "create", {
        ...home,
        cwd,
        client_request_id: "req_001",
      }),
    );
  }
  await assert.rejects(
    invoke(agents, "inspect_context", {
      ...home,
      draft_selections: { permission: "full" },
    }),
  );
  await assert.rejects(
    invoke(sessions, "create", {
      ...home,
      client_request_id: "req_002",
      initial_send: {
        client_msg_id: "msg_003",
        parts: [{ type: "text", text: "hi" }],
        command: { name: "shell" },
      },
    }),
  );
  assert.deepEqual(actions, []);
  const readOnly = globalFixture(false);
  assert.equal(
    (await invoke(readOnly.agents, "inspect_context", home)).capabilities.send
      .available,
    false,
  );
  await assert.rejects(
    invoke(readOnly.sessions, "create", {
      ...home,
      client_request_id: "req_003",
    }),
    { code: "permission_denied" },
  );
  assert.deepEqual(readOnly.actions, []);
});

test("Virtual files resolve only live shared entries, preserve Unicode and never dispatch OS paths", async () => {
  let shared = true;
  const text = "文档🚲" + "a".repeat(100);
  const call = async (r) => {
    if (r.action === "outputs")
      return shared
        ? [
            {
              name: "结果.html",
              updated: timestamp,
              message: 7,
              bytes: Buffer.byteLength(text),
            },
          ]
        : [];
    if (r.action === "read_output") {
      assert.deepEqual(r, { action: "read_output", message: 7 });
      return text;
    }
    throw Error("unexpected operation");
  };
  const [, , device, , logs, terminals, previews] = services(call);
  const entries = await invoke(device, "fs_list", { dir_path: "~/生成文件" });
  const file_path = entries.entries[0].path;
  assert.equal(file_path, "/DH/生成文件/7-结果.html");
  const stat = await invoke(device, "fs_stat", {
    file_path,
    include_sha256: true,
  });
  assert.equal(stat.size_bytes, Buffer.byteLength(text));
  assert.equal(stat.sha256.length, 64);
  const first = await invoke(device, "fs_read", { file_path, max_bytes: 7 });
  const second = await invoke(device, "fs_read", {
    file_path,
    offset_bytes: first.bytes_read,
  });
  assert.equal(first.content + second.content, text);
  assert.equal(second.eof, true);
  for (const path of [
    "C:/",
    "/DH/../",
    "/DH/生成文件/../7-结果.html",
    "/DH/生成文件/9-结果.html",
  ])
    await assert.rejects(invoke(device, "fs_read", { file_path: path }));
  shared = false;
  await assert.rejects(invoke(device, "fs_read", { file_path }));
  const entriesLog = (await invoke(logs, "list", { source: "files" })).entries;
  assert.equal(entriesLog.length, 3);
  assert.doesNotMatch(JSON.stringify(entriesLog), /结果.html|🚲/);
  await assert.rejects(invoke(terminals, "create", {}), /远程终端/);
  await assert.rejects(
    invoke(previews, "open", { local_port: 1234 }),
    /不转发/,
  );
});
