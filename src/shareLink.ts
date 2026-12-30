// PrivateBin v2. Only the encrypted envelope crosses the native boundary.
// https://github.com/PrivateBin/PrivateBin/wiki/Encryption-format
function base58(bytes: Uint8Array) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let value = 0n,
    result = "";
  for (const byte of bytes) value = (value << 8n) + BigInt(byte);
  for (; value; value /= 58n) result = alphabet[Number(value % 58n)] + result;
  for (const byte of bytes) {
    if (byte) break;
    result = "1" + result;
  }
  return result;
}

function base64(bytes: Uint8Array) {
  let bits = "";
  for (let i = 0; i < bytes.length; i += 8192)
    bits += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(bits);
}

export async function createShareLink(
  paste: string,
  publish: (data: { iv: string; salt: string; ct: string }) => Promise<string>,
) {
  if (!paste.trim()) throw Error("没有可分享的对话。");
  if (!crypto.subtle) throw Error("当前环境不支持本机加密，请更新 WebView。");
  const utf8 = new TextEncoder();
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const salt = crypto.getRandomValues(new Uint8Array(8));
  const spec = [
    base64(iv),
    base64(salt),
    100000,
    256,
    128,
    "aes",
    "gcm",
    "zlib",
  ] as const;
  const adata = [spec, "markdown", 0, 0];
  const message = new Blob([JSON.stringify({ paste })])
    .stream()
    .pipeThrough(new CompressionStream("deflate-raw"));
  const compressed = await new Response(message).arrayBuffer();
  if (compressed.byteLength + 16 > 750000)
    throw Error("完整对话超过链接大小限制，请保存 Markdown。");
  const material = await crypto.subtle.importKey("raw", raw, "PBKDF2", false, [
    "deriveKey",
  ]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", iterations: spec[2], salt },
    material,
    { name: "AES-GCM", length: spec[3] },
    false,
    ["encrypt"],
  );
  const encrypted = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: utf8.encode(JSON.stringify(adata)),
      tagLength: spec[4],
    },
    key,
    compressed,
  );
  const id = await publish({
    iv: spec[0],
    salt: spec[1],
    ct: base64(new Uint8Array(encrypted)),
  });
  if (!/^[0-9a-f]{16}$/.test(id)) throw Error("分享服务未返回有效的链接。");
  return "https://privatebin.net/?" + id + "#" + base58(raw);
}
