// Scoped device flow compatible with Agents Anywhere v3. No local admin,
// interactive terminal, OS filesystem, port forwarding or connector administration.
import { Mesh, Router, PermissionDeniedError } from "meshcall";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { services } from "./services.ts";

const base = "https://v3.agents-anywhere.com/api/control";
const version = "0.1.2";
const output = (event) => process.stdout.write(JSON.stringify(event) + "\n");
const pending = new Map();
let started = false,
  accept,
  closing = false,
  stage = "login",
  online = false,
  mesh,
  serving,
  presence,
  registration,
  persisted = false,
  saved,
  revoked = false;
async function post(path, body, token) {
  const response = await fetch(base + path, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
  if (
    path === "/devices/router-token" &&
    [401, 403, 404].includes(response.status)
  ) {
    revoked = true;
    output({ type: "revoked" });
    throw Error("device");
  }
  const value = await response.json();
  if (!response.ok && path !== "/auth/device/poll") throw Error("service");
  return { status: response.status, value };
}
function call(args) {
  if (closing || revoked || pending.size >= 32)
    return Promise.reject(Error("busy"));
  const ref = randomUUID();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pending.delete(ref);
      reject(Error("timeout"));
    }, 8000);
    pending.set(ref, (result) => {
      clearTimeout(timeout);
      if (result.ok) resolve(result.value);
      else reject(Error("unavailable"));
    });
    output({ type: "call", ref, args });
  });
}
function rejectPending() {
  for (const reply of pending.values()) reply({ ok: false });
  pending.clear();
}
async function shutdown(error) {
  if (closing) return;
  closing = true;
  online = false;
  rejectPending();
  if (error) output({ type: "error", stage, message: error });
  const timer = setTimeout(() => process.exit(1), 4000);
  await Promise.allSettled([
    closeServer(),
    presence?.close(),
    registration &&
      !persisted &&
      fetch(base + "/devices/" + registration.id, {
        method: "DELETE",
        redirect: "error",
        signal: AbortSignal.timeout(3000),
        headers: { authorization: "Bearer " + registration.token },
      }),
  ]);
  clearTimeout(timer);
  process.exit(error ? 1 : 0);
}
function validIdentity(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    !/[\s/\\\x00-\x1f\x7f]/u.test(value)
  );
}
async function authorize() {
  const { value: login } = await post("/auth/device/start", {
    access_level: "device",
    client_name: "DH Windows",
  });
  const url = new URL(
    login.verification_uri_complete || login.verification_uri,
  );
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !/(^|\.)agents-anywhere\.com$/i.test(url.hostname) ||
    !login.device_code
  )
    throw Error();
  output({
    type: "login",
    url: url.href,
    code: login.user_code,
    seconds: login.expires_in,
  });
  stage = "account";
  let interval = Math.max(
    2,
    Number(login.interval || login.interval_seconds) || 5,
  );
  while (!closing) {
    await delay(interval * 1000);
    const { value, status } = await post("/auth/device/poll", {
      device_code: login.device_code,
    });
    if (status === 200 && value.access_token && validIdentity(value.user?.id)) {
      const approved = new Promise((resolve) => {
        accept = resolve;
      });
      output({
        type: "account",
        user: value.user.id,
        account: [
          value.user.display_name || value.user.name,
          value.user.email,
          value.user.id,
        ]
          .filter(Boolean)
          .join(" · "),
      });
      await approved;
      return { token: value.access_token, user: value.user.id };
    }
    const code = value.status || value.error?.code || value.error || value.code;
    if (status === 429 || code === "slow_down")
      interval = Math.min(30, interval + 5);
    else if (
      status !== 202 &&
      ![
        "pending",
        "authorization_pending",
        "device_authorization_pending",
      ].includes(code)
    )
      throw Error();
  }
  throw Error();
}
async function connect(start) {
  const identity = {
    platform: "windows",
    mode_hint: "normal",
    connector_version: version,
  };
  let binding = start.binding;
  if (binding && !validIdentity(binding.user)) throw Error("account");
  persisted = !!binding;
  if (!binding) {
    const { token, user } = await authorize();
    if (closing) return;
    stage = "register";
    const id = randomUUID();
    const { value: device } = await post(
      "/devices/register",
      { ...identity, device_id: id, name: "DH · Windows" },
      token,
    );
    if (device.device?.id !== id || !device.device_secret) throw Error();
    registration = { token, id };
    binding = { user, id, secret: device.device_secret };
  }
  let entries = [],
    routerIndex = 0,
    presenceIndex = 0,
    retries = 0;
  while (!closing) {
    try {
      // A single response grants registration and presence for each edge.
      // Never exchange the same device secret twice just to come online.
      if (!entries.length || entries.some(expiring)) {
        stage = "token";
        const { value } = await post("/devices/router-token", {
          device_id: binding.id,
          device_secret: binding.secret,
        });
        if (closing) return;
        // The control plane binds both fields to the credential just presented.
        // A mismatched grant must never receive even the initial directory.
        if (
          value?.device_id !== binding.id ||
          value.principal !== "device:" + binding.id
        ) {
          revoked = true;
          output({ type: "revoked" });
          throw Error("device");
        }
        entries = (value.tokens ?? []).filter(
          (entry) =>
            entry?.token &&
            URL.canParse(entry.router_url) &&
            new URL(entry.router_url).protocol === "wss:",
        );
        if (!entries.length) throw Error();
      }
      if (!serving || serving.server.routerConnected === false) {
        stage = "router";
        await closeServer();
        if (closing) return;
        presenceIndex = routerIndex;
        await register(binding, entries[routerIndex % entries.length]);
      }
      if (closing) return;
      if (start.remember && !persisted) {
        stage = "binding";
        const confirmation = new Promise((resolve) => {
          saved = resolve;
        });
        output({ type: "binding", binding });
        if (!(await confirmation)) throw Error();
        persisted = true;
      }
      if (closing) return;
      stage = "presence";
      await publish(
        binding.id,
        identity,
        entries[presenceIndex % entries.length],
      );
      // Presence is long-lived. A clean remote end still requires a new stream.
      throw Error();
    } catch (err) {
      if (closing) return;
      if (revoked || stage === "binding") throw err;
      const wasOnline = online;
      if (wasOnline) retries = 0;
      online = false;
      rejectPending();
      if (serving?.server.routerConnected === false) stage = "router";
      output({ type: "reconnecting", stage });
      // A registered stream only passed the owner check at its start.
      // End all such streams before admitting requests on a new connection.
      if (wasOnline || stage === "router") await closeServer();
      if (stage === "router") {
        routerIndex++;
      } else if (stage === "presence") {
        presenceIndex++;
      }
      if (
        err?.code === "unauthenticated" ||
        retries > 0 ||
        (stage === "router" && routerIndex % entries.length === 0)
      )
        entries = [];
      await delay(Math.min(30000, 1000 * 2 ** Math.min(5, retries++)));
    }
  }
}

function expiring(entry) {
  return Date.parse(entry.expires_at) - Date.now() < 30000;
}
async function closeServer() {
  const server = serving,
    business = mesh;
  serving = mesh = undefined;
  // Long-lived watches must not block the next registration while draining.
  await server?.close({ drain: false }).catch(() => {});
  await business?.close().catch(() => {});
}
async function register({ id, user }, entry) {
  // One retry owner rotates the full router list and refreshes credentials.
  // Do not let an SDK retry race a new registration of the same instance.
  const channel = new Mesh(new Router(entry.router_url), {
    token: entry.token,
    reconnect: { enabled: false },
  });
  mesh = channel;
  const active = () =>
    channel === mesh &&
    !!presence &&
    online &&
    !closing &&
    !revoked &&
    serving?.server.routerConnected === true;
  const owner = async (ctx, _request, next) => {
    const principal = ctx.tunnel?.principal;
    const prefix = "user:" + user + "/client:";
    if (
      !active() ||
      typeof principal !== "string" ||
      !principal.startsWith(prefix) ||
      !validIdentity(principal.slice(prefix.length))
    )
      throw new PermissionDeniedError(
        "Only the linked owner may access this DH device",
      );
    return next();
  };
  // The interceptor alone cannot cover a watch or the second half of an
  // asynchronous send that was admitted before a connection change.
  const scopedCall = async (args) => {
    if (!active()) throw Error("offline");
    const result = await call(args);
    if (!active()) throw Error("offline");
    return result;
  };
  mesh.mount(...services(scopedCall, { deviceId: id, version }), {
    instanceId: id,
    strict: true,
    accessLog: false,
    acceptTunnels: true,
    interceptors: [owner],
  });
  serving = await mesh.startServing({
    instanceId: id,
    strict: true,
    accessLog: false,
  });
}

async function publish(id, identity, entry) {
  const controller = new AbortController();
  const { signal } = controller;
  const server = serving.server;
  if (server.routerConnected === false) throw Error();
  const channel = new Mesh(new Router(entry.router_url), {
    token: entry.token,
  });
  presence = channel;
  // Protocol keepalives already probe the socket. This only reads local state.
  const monitor = setInterval(() => {
    if (server.routerConnected === false) controller.abort();
  }, 1000);
  const startup = setTimeout(() => controller.abort(), 25000);
  async function* reports() {
    while (!closing && !signal.aborted) {
      let sessions;
      try {
        ({ sessions } = await call({ action: "list" }));
      } catch (err) {
        if (!signal.aborted) stage = "list";
        throw err;
      }
      if (closing || signal.aborted) return;
      const now = new Date().toISOString();
      yield {
        ...identity,
        device_id: id,
        sent_at: now,
        summary: {
          runtimes: ["dh"],
          active_sessions: sessions.filter((s) => s.running).length,
          pending_approvals: sessions.filter((s) => s.waiting).length,
        },
        projects: [],
        sessions: sessions
          .slice()
          .sort((a, b) => b.updated - a.updated)
          .slice(0, 50)
          .map((row) => ({
            id: "dh:" + row.sid,
            agent_id: "dh",
            cwd: "/DH",
            title: row.title || "DH",
            pinned: false,
            archived: false,
            updated_at: new Date(row.updated).toJSON() ?? now,
          })),
      };
      // MeshCall pulls the next item only after sending the preceding one.
      // The presence RPC itself returns an ack only when the stream ends.
      if (closing || signal.aborted || server.routerConnected === false) return;
      if (!online) {
        clearTimeout(startup);
        online = true;
        output({ type: "online" });
      }
      await delay(15000, undefined, { signal });
    }
  }
  try {
    await channel.clientStream("aa.v3.Control", "presence", {}, reports(), {
      signal,
    });
  } finally {
    clearInterval(monitor);
    clearTimeout(startup);
    controller.abort();
    presence = undefined;
    // Clear outstanding results synchronously while the transport drains.
    if (online) rejectPending();
    await channel.close().catch(() => {});
  }
}
const input = createInterface({ input: process.stdin });
input.on("close", () => void shutdown());
input.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "saved" && saved) {
    saved(msg.ok === true);
    saved = null;
  } else if (msg.type === "stop") {
    persisted = false;
    void shutdown();
  } else if (msg.type === "approve" && accept) {
    accept();
    accept = null;
  } else if (msg.type === "reply") {
    pending.get(msg.ref)?.(msg);
    pending.delete(msg.ref);
  } else if (msg.type === "start" && !started) {
    started = true;
    connect(msg).catch(
      () => void shutdown("官方云连接失败，请核对网络、账号授权和设备额度。"),
    );
  }
});
