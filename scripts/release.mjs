import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
} from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

// Verify the REST representation of the uploaded draft, before making it public.
export function verifyDraft(
  draft,
  { repo, version, notes, setup, portable, publicKey },
) {
  assert.equal(draft.draft, true);
  assert.equal(draft.prerelease, false);
  assert.equal(draft.tag_name, `v${version}`);
  const normalize = (text) => text.replaceAll("\r\n", "\n").replace(/\n$/, "");
  assert.equal(
    normalize(draft.body),
    normalize(notes),
    "Release notes changed after signing",
  );
  const marker = normalize(notes)
    .split("\n")
    .at(-1)
    .match(/^<!-- dh-update-v1:([^:]+):(\S+) -->$/);
  assert(marker, "Missing signed release index");
  const payload = Buffer.from(marker[1], "base64");
  const pub = createPublicKey({
    format: "jwk",
    key: {
      kty: "OKP",
      crv: "Ed25519",
      x: Buffer.from(publicKey, "base64").toString("base64url"),
    },
  });
  assert(
    verify(null, payload, pub, Buffer.from(marker[2], "base64")),
    "Invalid release signature",
  );
  const signed = JSON.parse(payload.toString("utf8"));
  assert.equal(signed.repo, repo);
  assert.equal(signed.version, version);
  assert.equal(draft.assets.length, 2, "Expected both Windows packages only");
  assert.notEqual(draft.assets[0].id, draft.assets[1].id);
  for (const [suffix, file, expected] of [
    ["setup.exe", setup, signed.setup],
    ["portable.zip", portable, signed.portable],
  ]) {
    const name = `DH-${version}-windows-x64-${suffix}`;
    const item = draft.assets.find((a) => a.name === name);
    assert(
      item && Number.isSafeInteger(item.id) && item.id > 0,
      `Missing ${name}`,
    );
    assert.equal(item.state, "uploaded");
    assert.equal(item.size, file.length);
    const digest = createHash("sha256").update(file).digest();
    assert.equal(
      digest.toString("base64"),
      expected,
      `Signed digest mismatch for ${name}`,
    );
    assert.equal(
      item.digest,
      `sha256:${digest.toString("hex")}`,
      `GitHub digest mismatch for ${name}`,
    );
  }
}

export function releaseNotes({
  repo,
  version,
  notes,
  setup,
  portable,
  key,
  publicKey,
}) {
  assert.match(repo, /^[\w.-]+\/[\w.-]+$/);
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.match(setup.subarray(0, 2).toString(), /^MZ$/);
  assert.match(portable.subarray(0, 2).toString(), /^PK$/);
  const hash = (buf) => {
    assert(buf.length > 0 && buf.length <= 128 * 1024 * 1024);
    return createHash("sha256").update(buf).digest("base64");
  };
  const payload = Buffer.from(
    JSON.stringify({
      repo,
      version,
      notes,
      setup: hash(setup),
      portable: hash(portable),
    }),
  );
  const priv = createPrivateKey({
    key: Buffer.from(key, "base64"),
    type: "pkcs8",
    format: "der",
  });
  assert.equal(priv.asymmetricKeyType, "ed25519");
  const pub = createPublicKey(priv);
  assert.equal(
    Buffer.from(pub.export({ format: "jwk" }).x, "base64url").toString(
      "base64",
    ),
    publicKey,
    "Incorrect release public key",
  );
  const signature = sign(null, payload, priv);
  assert(verify(null, payload, pub, signature));
  return `${notes}\n\n<!-- dh-update-v1:${payload.toString("base64")}:${signature.toString("base64")} -->\n`;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const {
    DH_UPDATE_REPO: repo,
    DH_UPDATE_PUBLIC_KEY: publicKey,
    DH_UPDATE_PRIVATE_KEY: key,
    GITHUB_REF_NAME: tag,
  } = process.env;
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(tag, `v${version}`);
  const base = `DH-Windows/release/DH-${version}-windows-x64`;
  const setup = readFileSync(`${base}-setup.exe`);
  const portable = readFileSync(`${base}-portable.zip`);
  const file = "DH-Windows/release-notes.md";
  if (process.argv[2] === "--verify-draft") {
    const draft = JSON.parse(readFileSync(0, "utf8"));
    verifyDraft(draft, {
      repo,
      version,
      notes: readFileSync(file, "utf8"),
      setup,
      portable,
      publicKey,
    });
    console.log(
      "Verified GitHub draft, signed notes and both uploaded SHA-256 digests",
    );
  } else {
    const notes = (
      process.env.DH_RELEASE_NOTES ||
      `DH ${version} · Windows x64\n安装版：setup.exe；便携版：解压 portable.zip 后启动 DH.exe。`
    ).slice(0, 6000);
    writeFileSync(
      file,
      releaseNotes({ repo, version, notes, setup, portable, key, publicKey }),
    );
  }
}
