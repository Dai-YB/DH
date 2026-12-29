import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { releaseNotes, verifyDraft } from "./release.mjs";

const pair = generateKeyPairSync("ed25519");
const files = {
  repo: "test/DH",
  version: "1.2.3",
  setup: Buffer.from("MZsetup"),
  portable: Buffer.from("PKportable"),
  publicKey: Buffer.from(
    pair.publicKey.export({ format: "jwk" }).x,
    "base64url",
  ).toString("base64"),
};
const notes = releaseNotes({
  ...files,
  notes: "验证 Windows 更新\n第二行",
  key: pair.privateKey
    .export({ format: "der", type: "pkcs8" })
    .toString("base64"),
});
const local = { ...files, notes };
function asset(id, suffix, file) {
  return {
    id,
    name: `DH-${files.version}-windows-x64-${suffix}`,
    state: "uploaded",
    size: file.length,
    digest: `sha256:${createHash("sha256").update(file).digest("hex")}`,
  };
}
const draft = {
  draft: true,
  prerelease: false,
  tag_name: `v${files.version}`,
  body: notes.replaceAll("\n", "\r\n"),
  assets: [
    asset(2, "portable.zip", files.portable),
    asset(1, "setup.exe", files.setup),
  ],
};

test("accepts a complete uploaded draft with signed notes in either attachment order", () => {
  verifyDraft(draft, local);
  verifyDraft(
    { ...draft, body: notes.trimEnd(), assets: [...draft.assets].reverse() },
    local,
  );
});

test("rejects incomplete, unexpected or inconsistent uploads", () => {
  for (const change of [
    (d) => (d.draft = false),
    (d) => (d.prerelease = true),
    (d) => (d.tag_name = "v1.2.2"),
    (d) => (d.body += "\n"),
    (d) => d.assets.pop(),
    (d) => d.assets.push(d.assets[0]),
    (d) => (d.assets[1].id = d.assets[0].id),
    (d) => (d.assets[1].name = d.assets[0].name),
    (d) => (d.assets[0].state = "starter"),
    (d) => d.assets[0].size++,
    (d) => delete d.assets[1].digest,
    (d) => (d.assets[0].digest = d.assets[1].digest),
  ]) {
    const modified = structuredClone(draft);
    change(modified);
    assert.throws(() => verifyDraft(modified, local));
  }
});

test("verifies the uploaded signature, repository and signed hashes independently of GitHub", () => {
  const bad = notes.replace(/:([^:]+) -->\n$/, ":AA== -->\n");
  assert.throws(
    () => verifyDraft({ ...draft, body: bad }, { ...local, notes: bad }),
    /Invalid release signature/,
  );
  assert.throws(() => verifyDraft(draft, { ...local, repo: "other/DH" }));
  const setup = Buffer.from("MZother");
  assert.throws(
    () =>
      verifyDraft(
        { ...draft, assets: [draft.assets[0], asset(1, "setup.exe", setup)] },
        { ...local, setup },
      ),
    /Signed digest mismatch/,
  );
});
