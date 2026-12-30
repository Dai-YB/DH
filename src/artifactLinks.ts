// Model-side paths are aliases only. A match must already exist in the
// conversation's successful tool receipts. Never open the alias itself.
const mount = /^(?:sandbox:\/{1,3}|\/)mnt\/data\//i;

export function deliveredTarget<T>(
  raw: string,
  files: ReadonlyMap<string, T>,
): T | undefined {
  if (!files.size || !raw || raw.length > 4096) return;
  const source = raw.trim();
  if (!source) return;
  const candidates = [source];
  const path = source.split(/[?#]/, 1)[0];
  if (path !== source) candidates.push(path);
  for (const candidate of candidates) {
    let value = candidate;
    try {
      value = decodeURIComponent(candidate);
    } catch {
      // A literal percent may be part of the real filename.
    }
    const virtual = mount.test(value);
    const key = value.replace(mount, "").replace(/^\.\//, "");
    if (
      !key ||
      /[:\\\x00-\x1f\x7f]/.test(key) ||
      key.split("/").some((part) => !part || part === ".." || part === ".")
    )
      continue;
    const file =
      files.get(key) ??
      files.get(candidate.replace(mount, "").replace(/^\.\//, ""));
    if (file !== undefined) return file;
    if (virtual && key.includes("/") && !/%[0-9a-f]{2}/i.test(key)) {
      const name = key.split("/").pop()!;
      if (files.has(name)) return files.get(name);
    }
  }
}

export function localPreviewLabel(label: string) {
  const cn =
    /^(?:点击|点此)?(?:查看|预览|打开)?(?:或|并|、|\/|／)?(?:下载|另存为?|保存到本地)\s*/;
  const en =
    /^(?:click to )?(?:(?:open|view|preview) (?:or|and) )?(?:download|save as)\b\s*/i;
  if (cn.test(label)) return label.replace(cn, "预览 ").trim();
  if (en.test(label)) return label.replace(en, "Preview ").trim();
  return label;
}
