// Exercise the actual cloud adapter against an isolated fake control plane.
// Only loopback networking. No account, credentials or real device registration.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile, unlink } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { once } from "node:events";
import {
  findRouterBinary,
  LocalRouter,
  Mesh,
  method,
  service,
  z,
} from "meshcall";

async function adapter(source = fixture, realServices = false) {
  const bundle = await build({
    entryPoints: ["scripts/anywhere/cloud.mjs"],
    platform: "node",
    target: "node22",
    write: false,
    format: "esm",
    bundle: true,
    minify: realServices,
    packages: "external",
    plugins: [
      {
        name: "isolate",
        setup(b) {
          b.onResolve({ filter: /^(meshcall|\.\/services\.ts)$/ }, (args) => {
            if (
              realServices &&
              args.importer !== "" &&
              !args.importer.endsWith("cloud.mjs")
            ) {
              return { path: args.path, external: true };
            }
            if (realServices && args.path !== "meshcall") return;
            // Both fake modules share counters and a single mocked fetch.
            return { path: "control", namespace: "fixture" };
          });
          b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
            contents: source,
          }));
        },
      },
    ],
  });
  // The full adapter exceeds the Windows command line limit. Resolve
  // external SDK imports from this test directory just like a real module.
  const file = fileURLToPath(
    new URL("./.phone-" + randomUUID() + ".mjs", import.meta.url),
  );
  await writeFile(file, bundle.outputFiles[0].contents, { flag: "wx" });
  try {
    const child = spawn(process.execPath, [file], {
      stdio: ["pipe", "pipe", "inherit"],
      windowsHide: true,
    });
    child.once("close", () => void unlink(file));
    return child;
  } catch (error) {
    await unlink(file);
    throw error;
  }
}

test(
  "cloud awaits desktop approval, accepts the matching owner only and revokes the temporary device",
  { timeout: 20000 },
  async () => {
    const child = await adapter();
    const closed = once(child, "exit");
    const send = (value) => child.stdin.write(JSON.stringify(value) + "\n");
    const events = [];
    send({ type: "start" });
    try {
      for await (const line of createInterface({ input: child.stdout })) {
        const msg = JSON.parse(line);
        events.push(msg.type);
        if (msg.type === "account") {
          assert.match(msg.account, /owner-id/);
          await new Promise((r) => setTimeout(r, 60));
          send({ type: "approve" });
        }
        if (msg.type === "call") {
          assert.deepEqual(msg.args, { action: "list" });
          send({
            type: "reply",
            ref: msg.ref,
            ok: true,
            value: {
              control: true,
              sessions: Array.from({ length: 52 }, (_, i) => ({
                sid: "s" + i,
                title: "Example " + i,
                updated: 1700000000000 + i,
                project: "private project",
                running: i < 3,
                waiting: i === 1,
              })),
            },
          });
        }
        if (msg.type === "report") {
          assert.deepEqual(msg.report.summary, {
            runtimes: ["dh"],
            active_sessions: 3,
            pending_approvals: 1,
          });
          assert.equal(msg.report.sessions.length, 50);
          assert.equal(msg.report.sessions[0].id, "dh:s51");
          assert.equal(msg.report.sessions[49].id, "dh:s2");
          assert.equal(
            msg.report.sessions[0].updated_at,
            new Date(1700000000051).toISOString(),
          );
          assert.ok(!JSON.stringify(msg.report).includes("private project"));
        }
        if (msg.type === "verified") child.stdin.end();
      }
      assert.equal((await closed)[0], 0);
      assert.deepEqual(events, [
        "login",
        "account",
        "register",
        "call",
        "report",
        "online",
        "verified",
        "removed",
      ]);
    } finally {
      child.kill();
    }
  },
);

const fixture = `
const emit = v => console.log(JSON.stringify(v));
export const services = (call, identity) => {
  if(!identity.deviceId || !identity.version) throw Error('missing device info');
  return [{},{},{},{}];
};
export class Router {constructor(url){this.url=url}}
export class PermissionDeniedError extends Error {}
let gate, id, link, registered=0, streams=0, issued=0;
export class Mesh {
  constructor(router,auth){this.router=router; this.auth=auth;}
  mount(...args){gate=args.at(-1).interceptors[0]}
  async startServing(){
    let access=false;
    try{await gate({tunnel:{principal:'user:owner-id/client:web'}},null,()=>{access=true})}catch{}
    if(access || this.auth.reconnect.enabled!==false) throw Error('early');
    registered++;
    link={routerConnected:true};
    return {server:link,close:async()=>{}};
  }
  async close(){}
  async clientStream(service,name,req,reports,{signal}){
    if(service!=="aa.v3.Control"||name!=="presence"||!this.auth.token)throw Error();
    streams++;
    const first=await reports.next();
    if(first.done) throw Error('no heartbeat');
    emit({type:"report",report:first.value,issued,streams,registered,router:this.router.url,token:this.auth.token});
    // Like MeshCall, request the next report after writing the first one.
    const next=reports.next().catch(()=>{});
    for(const principal of [undefined,"share:visitor","user:visitor/client:desktop","user:owner-id/client:","user:owner-id-2/client:web","user:owner-id/client:phone/client:other","user:owner-id/client:bad device","user:owner-id/client:web"]){
      let pass=false;
      try{await gate({tunnel:{principal}},null,()=>{pass=true})}catch{}
      if(pass!==(principal==="user:owner-id/client:web")) throw Error("incorrect owner gate");
    }
    emit({type:"verified"});
    await new Promise(resolve => signal.addEventListener("abort",resolve,{once:true}));
    await next;
  }
}
globalThis.fetch=async(url,opts)=>{
  const json=(obj)=>new Response(JSON.stringify(obj));
  if(url.endsWith("/start"))return json({verification_uri:"https://v3.agents-anywhere.com/",device_code:"demo",interval:2});
  if(url.endsWith("/poll"))return json({user:{id:"owner-id"},access_token:"token"});
  if(url.endsWith("/register")){emit({type:"register"});id=JSON.parse(opts.body).device_id;return json({device:{id},device_secret:"fake"})}
  if(url.endsWith("/router-token")) {
    issued++;
    const device_id=JSON.parse(opts.body).device_id;
    return json({device_id,principal:"device:"+device_id,tokens:[{token:"fake",router_url:"wss://example.invalid/"},{token:"second",router_url:"wss://second.invalid/"}]});
  }
  if(opts.method==="DELETE"&&url.endsWith("/"+id)){emit({type:"removed"});return json({})}
  throw Error("unexpected request")
};
`;

test(
  "invalid remembered owner cannot activate a tunnel",
  { timeout: 5000 },
  async () => {
    const child = await adapter();
    const done = once(child, "exit");
    try {
      child.stdin.write(
        JSON.stringify({
          type: "start",
          binding: {
            id: "fixture",
            user: "owner-id/client:other",
            secret: "test",
          },
        }) + "\n",
      );
      const events = [];
      for await (const line of createInterface({ input: child.stdout }))
        events.push(JSON.parse(line).type);
      assert.equal((await done)[0], 1);
      assert.deepEqual(events, ["error"]);
    } finally {
      child.kill();
    }
  },
);

for (const stage of ["presence", "router", "list"]) {
  test(
    `an approved temporary device recovers from a ${stage} interruption without another login`,
    { timeout: 14000 },
    async () => {
      const source =
        stage === "presence"
          ? fixture.replace(
              "streams++;",
              'streams++; if(streams===1)throw Error("outage");',
            )
          : stage === "router"
            ? fixture.replace(
                'emit({type:"verified"});',
                'emit({type:"verified"}); if(streams===1) link.routerConnected=false;',
              )
            : fixture;
      const child = await adapter(source);
      const done = once(child, "exit");
      const send = (v) => child.stdin.write(JSON.stringify(v) + "\n");
      const events = [];
      let calls = 0,
        report;
      try {
        send({ type: "start" });
        for await (const line of createInterface({ input: child.stdout })) {
          const msg = JSON.parse(line);
          events.push(msg.type);
          if (msg.type === "account") send({ type: "approve" });
          if (msg.type === "call") {
            calls++;
            send({
              type: "reply",
              ok: stage !== "list" || calls > 1,
              ref: msg.ref,
              value: { sessions: [] },
            });
          }
          if (msg.type === "report") report = msg;
          if (msg.type === "reconnecting") assert.equal(msg.stage, stage);
          if (msg.type === "verified" && events.includes("reconnecting"))
            child.stdin.end();
        }
        assert.equal((await done)[0], 0);
        for (const action of ["login", "register", "reconnecting", "removed"])
          assert.equal(events.filter((e) => e === action).length, 1);
        assert.equal(
          events.filter((e) => e === "online").length,
          stage === "router" ? 2 : 1,
        );
        assert.equal(report.issued, 1);
        assert.equal(report.registered, stage === "router" ? 2 : 1);
        assert.equal(report.streams, 2);
        assert.equal(
          report.router,
          stage === "list" ? "wss://example.invalid/" : "wss://second.invalid/",
        );
        assert.equal(report.token, stage === "list" ? "fake" : "second");
      } finally {
        child.kill();
      }
    },
  );
}

test(
  "owner tunnel serves the official overview and Home agent startup through first reply",
  { timeout: 12000 },
  async (t) => {
    try {
      findRouterBinary();
    } catch {
      return t.skip("LocalRouter is unavailable");
    }
    const first = Promise.withResolvers();
    class Control {
      async presence(_, reports) {
        let accepted = 0;
        for await (const report of reports) {
          first.resolve(report);
          accepted++;
        }
        return { accepted };
      }
    }
    method.clientStream({
      request: z.object({}),
      inputItem: z.object({ device_id: z.string() }),
      response: z.object({ accepted: z.number() }),
      description: "Receive test presence.",
    })(Control.prototype.presence, { name: "presence" });
    service("aa.v3.Control", { description: "Offline control." })(Control, {
      name: "Control",
    });
    const router = await LocalRouter.start({ host: "127.0.0.1", port: 0 });
    const control = new Mesh(router);
    let child;
    try {
      control.mount(new Control(), { accessLog: false });
      await control.startServing({ accessLog: false });
      const source = `
      import {Router as Local} from "meshcall";
      export {Mesh,PermissionDeniedError} from "meshcall";
      export class Router extends Local { constructor(){super(${JSON.stringify(router.url)})} }
      globalThis.fetch=async (url)=>{
        if(!url.endsWith('/devices/router-token'))throw Error('unexpected request');
        return Response.json({device_id:"dh-loopback",principal:"device:dh-loopback",tokens:[{token:"fixture",router_url:"wss://example.invalid/"}]});
      };
    `;
      child = await adapter(source, true);
      const done = once(child, "exit");
      const send = (data) => child.stdin.write(JSON.stringify(data) + "\n");
      send({
        type: "start",
        binding: { id: "dh-loopback", user: "test", secret: "fake" },
      });
      const events = [];
      let check, failure;
      const shared = {
        control: true,
        sessions: [
          {
            sid: "one",
            title: "test",
            project: "",
            updated: 1700000000000,
            running: false,
            paused: false,
            waiting: false,
            pending: 0,
          },
        ],
      };
      const state = {
        ...shared.sessions[0],
        running: null,
        control: true,
        phase: "",
        text: "",
        messages: [],
      };
      const writes = [];
      const respond = (args) => {
        if (args.action === "list") return shared;
        if (args.action === "state" && args.sid === "new") return state;
        writes.push(args);
        if (args.action === "create") {
          shared.sessions.push({ ...shared.sessions[0], sid: "new" });
          return { sid: "new" };
        }
        if (args.action === "send" && args.sid === "new") {
          const job = "job-" + writes.length;
          state.messages.push(
            {
              id: state.messages.length + 1,
              kind: "user",
              job,
              body: args.body,
            },
            {
              id: state.messages.length + 2,
              kind: "assistant",
              job,
              body: "DH OK",
            },
          );
          return { ok: true, id: job };
        }
        throw Error("unexpected cloud action");
      };
      for await (const line of createInterface({ input: child.stdout })) {
        const msg = JSON.parse(line);
        events.push(msg.type);
        if (msg.type === "call")
          send({
            type: "reply",
            ok: true,
            ref: msg.ref,
            value: respond(msg.args),
          });
        if (msg.type === "online") {
          check = (async () => {
            assert.equal((await first.promise).device_id, "dh-loopback");
            const instance = "dh-loopback";
            const opts = { instance, timeoutMs: 2500 };
            await assert.rejects(
              control.unary("aa.v3.Device", "info", {}, opts),
              { code: "permission_denied" },
            );
            const grant = await control.tunnels.open(
              {
                instance,
                scopes: [
                  "aa.v3.Device",
                  "aa.v3.Agents",
                  "aa.v3.Logs",
                  "aa.v3.Previews",
                  "aa.v3.Terminals",
                  "aap.v1.Sessions",
                  "aap.v1.Agents",
                ],
                principal: "user:test/client:phone",
              },
              { timeoutMs: 2000 },
            );
            const phone = new Mesh(router, { tunnel: grant.credential });
            try {
              const [info, projects, runtimes, agents, sessions] =
                await Promise.all([
                  phone.unary("aa.v3.Device", "info", {}, opts),
                  phone.unary(
                    "aa.v3.Device",
                    "list_projects",
                    { include_archived: false },
                    opts,
                  ),
                  phone.unary("aa.v3.Agents", "list", {}, opts),
                  phone.unary("aap.v1.Agents", "get_agents", {}, opts),
                  phone.unary(
                    "aap.v1.Sessions",
                    "get_sessions",
                    { summary_only: true },
                    opts,
                  ),
                ]);
              assert.equal(info.device_id, instance);
              assert.equal(projects.projects[0].cwd, "/DH");
              assert.equal(runtimes.agents[0].agent_id, "dh");
              assert.equal(agents.agents[0].id, "dh");
              assert.equal(sessions.sessions[0].id, "dh:one");
              const get = (service, method, args = {}) =>
                phone.unary("aa.v3." + service, method, args, opts);
              const dh = { agent_id: runtimes.agents[0].agent_id };
              const [settings, auth, peers] = await Promise.all([
                get("Agents", "get_settings", dh),
                get("Agents", "auth_status", dh),
                get("Device", "lan_list_peers", { include_disabled: true }),
              ]);
              assert.equal(settings.command, null);
              assert.deepEqual(settings.env_keys, []);
              assert.equal(auth.can_sign_in, false);
              assert.deepEqual(peers.peers, []);
              const files = await get("Device", "fs_list", {
                dir_path: "~",
                show_hidden: false,
              });
              assert.deepEqual(
                files.entries.map((e) => e.name),
                ["会话记录", "生成文件"],
              );
              assert.equal(
                (await get("Device", "git_status", { cwd: "/DH" })).is_repo,
                false,
              );
              assert.deepEqual((await get("Terminals", "list")).terminals, []);
              assert.deepEqual((await get("Previews", "list")).previews, []);
              assert.deepEqual(
                (
                  await get("Previews", "list_ports", {
                    min_port: 1024,
                    max_port: 65535,
                  })
                ).ports,
                [],
              );
              const logList = await get("Logs", "list", {
                limit: 200,
                min_level: "info",
              });
              assert.equal(logList.entries[0].source, "tunnel");
              for (const [name, req] of [
                ["Previews", {}],
                ["Logs", { tail: 1, min_level: "info" }],
              ]) {
                const cancel = new AbortController();
                const watch = phone.serverStream(
                  "aa.v3." + name,
                  "watch",
                  req,
                  { ...opts, signal: cancel.signal },
                );
                try {
                  const { value } = await watch[Symbol.asyncIterator]().next();
                  if (name === "Previews")
                    assert.deepEqual(value, { type: "snapshot", previews: [] });
                  else assert.equal(value.seq, logList.entries[0].seq);
                } finally {
                  cancel.abort();
                }
              }
              // The official workbench's Home menu sends "~" before any chat exists.
              const home = { agent: "dh", cwd: "~" };
              const prepared = await phone.unary(
                "aap.v1.Agents",
                "inspect_context",
                home,
                opts,
              );
              assert.equal(prepared.cwd, "/DH");
              const start = {
                ...home,
                client_request_id: "req_7",
                initial_send: {
                  client_msg_id: "msg_7",
                  parts: [{ type: "text", text: "你是什么模型" }],
                  delivery: "auto",
                },
              };
              const created = await phone.unary(
                "aap.v1.Sessions",
                "create",
                start,
                opts,
              );
              assert.equal(created.session.id, "dh:new");
              assert.equal(created.send_result.outcome, "started");
              assert.deepEqual(
                await phone.unary("aap.v1.Sessions", "create", start, opts),
                created,
              );
              const read = {
                session_id: created.session.id,
                max_turns: 12,
                include_commands: false,
                slot_kinds: ["timeline", "checklist"],
              };
              const controller = new AbortController();
              const feed = phone.serverStream(
                "aap.v1.Sessions",
                "watch",
                read,
                { ...opts, signal: controller.signal },
              );
              try {
                const { value: event } =
                  await feed[Symbol.asyncIterator]().next();
                assert.equal(event.type, "snapshot");
                const turn = event.snapshot.turns.at(-1);
                assert.equal(turn.items[0].client_msg_id, "msg_7");
                assert.equal(turn.items.at(-1).parts[0].text, "DH OK");
              } finally {
                controller.abort();
              }
              await phone.unary(
                "aap.v1.Sessions",
                "send",
                {
                  session_id: read.session_id,
                  client_msg_id: "msg_8",
                  parts: [{ type: "text", text: "继续" }],
                },
                opts,
              );
              const chats = await get("Device", "fs_list", {
                dir_path: "/DH/会话记录",
              });
              const recent = await get("Device", "fs_read", {
                file_path: chats.entries.at(-1).path,
              });
              assert.match(recent.content, /DH OK/);
              const logs = await get("Logs", "list", { source: "agents" });
              assert.equal(logs.entries.length, 3);
              assert.doesNotMatch(JSON.stringify(logs), /你是什么模型|DH OK/);
              assert.deepEqual(writes, [
                { action: "create" },
                { action: "send", sid: "new", body: "你是什么模型" },
                { action: "send", sid: "new", body: "继续" },
              ]);
            } finally {
              await phone.close();
              await control.tunnels.revoke(grant.tunnel_id);
            }
          })()
            .catch((err) => {
              failure = err;
            })
            .finally(() => child.stdin.end());
        }
        if (msg.type === "reconnecting" || msg.type === "error")
          assert.fail(msg.stage);
      }
      await check;
      if (failure) throw failure;
      assert.equal((await done)[0], 0);
      assert.deepEqual(events.slice(0, 2), ["call", "online"]);
    } finally {
      child?.kill();
      await control.close();
      await router.stop();
    }
  },
);

test(
  "remembered device survives exit, retries an outage and never requests user sign-in on restore",
  { timeout: 18000 },
  async () => {
    let binding;
    for (const resumed of [false, true]) {
      const child = await adapter(
        resumed
          ? fixture.replace(
              'if(url.endsWith("/router-token")) {',
              'if(url.endsWith("/router-token") && !issued){issued++;throw Error("offline")}if(url.endsWith("/router-token")) {',
            )
          : fixture,
      );
      const done = once(child, "exit");
      const events = [];
      const send = (v) => child.stdin.write(JSON.stringify(v) + "\n");
      send({ type: "start", remember: true, binding });
      try {
        for await (const line of createInterface({ input: child.stdout })) {
          const msg = JSON.parse(line);
          events.push(msg.type);
          if (msg.type === "account") send({ type: "approve" });
          if (msg.type === "binding") {
            assert.equal(msg.binding.user, "owner-id");
            assert.equal(msg.binding.secret, "fake");
            assert.ok(!("token" in msg.binding));
            binding = msg.binding;
            send({ type: "saved", ok: true });
          }
          if (msg.type === "call")
            send({
              type: "reply",
              ref: msg.ref,
              ok: true,
              value: { sessions: [] },
            });
          if (msg.type === "verified") child.stdin.end();
        }
        assert.equal((await done)[0], 0);
        assert.deepEqual(
          events,
          resumed
            ? ["reconnecting", "call", "report", "online", "verified"]
            : [
                "login",
                "account",
                "register",
                "binding",
                "call",
                "report",
                "online",
                "verified",
              ],
        );
      } finally {
        child.kill();
      }
    }
  },
);
for (const [reason, source] of [
  ["revoked device", fixture.replace(
    'if(url.endsWith("/router-token")) {',
    'if(url.endsWith("/router-token"))return new Response(null,{status:403}); {',
  )],
  ["different device", fixture.replace("json({device_id,principal:", 'json({device_id:"other",principal:')],
  ["foreign principal", fixture.replace('principal:"device:"+device_id', 'principal:"device:other"')],
]) test(
  `${reason} fails closed without another login or indefinite retries`,
  { timeout: 9000 },
  async () => {
    const child = await adapter(source);
    const done = once(child, "exit");
    const events = [];
    try {
      child.stdin.write(
        JSON.stringify({
          type: "start",
          remember: true,
          binding: { id: "fixture", user: "owner-id", secret: "fake" },
        }) + "\n",
      );
      for await (const line of createInterface({ input: child.stdout }))
        events.push(JSON.parse(line).type);
      assert.equal((await done)[0], 1);
      assert.deepEqual(events, ["revoked", "error"]);
    } finally {
      child.kill();
    }
  },
);
