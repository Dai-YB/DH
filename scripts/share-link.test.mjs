import assert from "node:assert/strict";
import { randomBytes, createDecipheriv, pbkdf2Sync } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { test } from "node:test";
import { createShareLink } from "../src/shareLink.ts";

test("the key stays in the fragment, and the complete Markdown round-trips", async () => {
  const text = Array.from(
    { length: 350 },
    (_, i) => "## 我\n\n消息 " + i + " 🌱",
  ).join("\n\n");
  let sent;
  const link = await createShareLink(text, async (data) => {
    sent = data;
    return "0123456789abcdef";
  });
  const url = new URL(link);
  assert.equal(url.origin, "https://privatebin.net");
  assert.equal(url.search, "?0123456789abcdef");
  assert.deepEqual(Object.keys(sent).sort(), ["ct", "iv", "salt"]);
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const c of url.hash.slice(1)) {
    assert.ok(alphabet.includes(c));
    n = n * 58n + BigInt(alphabet.indexOf(c));
  }
  const secret = Buffer.from(n.toString(16).padStart(64, "0"), "hex");
  const { ct, iv, salt } = sent;
  const key = pbkdf2Sync(
    secret,
    Buffer.from(salt, "base64"),
    100000,
    32,
    "sha256",
  );
  const reader = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(iv, "base64"),
  );
  const bytes = Buffer.from(ct, "base64");
  reader.setAuthTag(bytes.subarray(-16));
  reader.setAAD(
    Buffer.from(
      JSON.stringify([
        [iv, salt, 100000, 256, 128, "aes", "gcm", "zlib"],
        "markdown",
        0,
        0,
      ]),
    ),
  );
  const raw = Buffer.concat([
    reader.update(bytes.subarray(0, -16)),
    reader.final(),
  ]);
  assert.deepEqual(JSON.parse(inflateRawSync(raw).toString()), { paste: text });
});

test("oversize snapshots never upload excerpts and unexpected response IDs are refused", async () => {
  let sent = false;
  await assert.rejects(
    createShareLink(randomBytes(800000).toString("base64"), async () => {
      sent = true;
    }),
    /大小限制/,
  );
  assert.equal(sent, false);
  await assert.rejects(
    createShareLink("test", async () => "https://example.com/"),
    /有效的链接/,
  );
});
