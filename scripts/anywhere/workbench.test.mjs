import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// Load the production decorators and request/response validators without
// connecting a cloud account or touching any local output directories.
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("./services.ts", import.meta.url))],
  bundle: true,
  write: false,
  platform: "node",
  packages: "external",
  format: "esm",
  target: "node22",
});
const sdk = import.meta.resolve("meshcall");
const source = outputFiles[0].text.replaceAll(
  'from "meshcall"',
  "from " + JSON.stringify(sdk),
);
const { services } = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);
const { bindService } = await import(new URL("./contract-core.js", sdk));
async function invoke(service, name, args) {
  const rpc = bindService(service).spec.methods.find((m) => m.name === name);
  return rpc.response.parse(await service[name](rpc.request.parse(args)));
}

const filename = "pelican-riding-pelican.html";
const html = "<!doctype html><title>鹈鹕🚲</title><svg></svg>";
const updated = 1700000000000;
function fixture(name = filename) {
  const outputs = [
    { message: 7, name, updated, bytes: Buffer.byteLength(html) },
  ];
  const messages = [
    { id: 6, job: "turn", kind: "user", body: "创建动画" },
    {
      id: 7,
      job: "turn",
      kind: "tool",
      body: "save_artifact",
      shared_file: name,
    },
    {
      id: 8,
      job: "turn",
      kind: "assistant",
      body: "[打开](" + encodeURIComponent(name) + ")",
    },
  ];
  const reads = [];
  const [, sessions, device] = services(async (req) => {
    assert.ok(!("path" in req || "file_path" in req));
    if (req.action === "list")
      return {
        control: false,
        sessions: [{ sid: "one", title: "测试", updated }],
      };
    if (req.action === "state")
      return {
        title: "测试",
        control: false,
        running: null,
        pending: 0,
        waiting: false,
        paused: false,
        phase: "",
        text: "",
        messages,
      };
    if (req.action === "outputs")
      return outputs.filter(
        (row) => req.message == null || req.message === row.message,
      );
    if (req.action === "read_output") {
      reads.push(req);
      return req.message === 7 ? html : "other";
    }
    throw Error("unexpected operation");
  });
  const reply = async () => {
    const snapshot = await invoke(sessions, "get_snapshot", {
      session_id: "dh:one",
    });
    return snapshot.turns.at(-1).items.at(-1).parts[0].text;
  };
  const stat = (file_path) =>
    invoke(device, "fs_stat", { file_path, include_sha256: false });
  const read = (file_path) =>
    invoke(device, "fs_read", { file_path, max_bytes: 1024 * 1024 });
  return { outputs, messages, reads, reply, stat, read };
}

test("Web workbench can stat and preview a relative HTML tab and its receipt link", async () => {
  const { stat, read, reply, outputs, reads } = fixture();
  const canonical = "/DH/生成文件/7-" + filename;
  assert.equal(await reply(), "[打开](" + canonical + ")");
  for (const target of [
    "/DH/" + filename,
    filename,
    "./" + filename,
    "~/" + filename,
    canonical,
  ]) {
    assert.equal((await stat(target)).size_bytes, Buffer.byteLength(html));
    const result = await read(target);
    assert.equal(result.encoding, "utf8");
    assert.equal(result.content, html);
    assert.equal(result.path, canonical);
    assert.equal(result.eof, true);
  }
  assert.ok(reads.every((r) => r.message === 7));
  outputs.length = 0;
  await assert.rejects(read(canonical), { code: "permission_denied" });
  await assert.rejects(stat("/DH/" + filename), { code: "permission_denied" });
});

test("Matching names in separate sessions require the exact receipt; caller paths never pass through", async () => {
  const name = "结果 1(最终).html";
  const { stat, read, reply, outputs, reads } = fixture(name);
  outputs.unshift({ ...outputs[0], message: 9 });
  const href = (await reply()).slice(5, -1);
  const target = decodeURIComponent(href);
  assert.equal(target, "/DH/生成文件/7-" + name);
  assert.equal((await read(target)).content, html);
  for (const path of [
    name,
    "/DH/" + name,
    "C:/temp/" + name,
    "/home/" + name,
    "/DH/../" + name,
    "/DH/subdir/" + name,
    "/DH/生成文件/7-other.html",
    "/DH/生成文件/123-" + name,
  ]) {
    await assert.rejects(stat(path), { code: "permission_denied" });
    await assert.rejects(read(path), { code: "permission_denied" });
  }
  assert.deepEqual(reads, [{ action: "read_output", message: 7 }]);
});

test("A stale tab cannot switch documents when the original share disappears", async () => {
  const { stat, read, outputs, reads } = fixture();
  await stat("/DH/" + filename);
  outputs[0] = { ...outputs[0], message: 8 };
  await assert.rejects(read(filename), { code: "permission_denied" });
  await assert.rejects(read("/DH/生成文件/7-" + filename), {
    code: "permission_denied",
  });
  assert.deepEqual(reads, [{ action: "read_output", message: 7 }]);
});

test("Only same-turn file links backed by a shared receipt are rewritten", async () => {
  for (const variant of ["unshared", "other turn", "literal"]) {
    const { messages, reply } = fixture();
    if (variant === "unshared") delete messages[1].shared_file;
    if (variant === "other turn") messages[2].job = "other";
    if (variant === "literal")
      messages[2].body =
        "`" +
        messages[2].body +
        "` [站点](https://example.org/" +
        filename +
        ")";
    assert.equal(await reply(), messages[2].body);
  }
});
