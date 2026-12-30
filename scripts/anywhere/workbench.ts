// Read-only workbench projections. Paths never reach the host filesystem.
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  PermissionDeniedError,
  InvalidArgumentError,
  service,
  query,
  stream,
  mutates,
  z,
  type RpcContext,
} from "meshcall";
import type { Call } from "./services";

const empty = z.strictObject({});
const root = "/DH";
const chats = root + "/会话记录";
const documents = root + "/生成文件";
export const maxChunk = 256 * 1024;
const path = z.string().max(1024);
const filePath = z.strictObject({ file_path: path });
const cwd = z.strictObject({ cwd: path });
const item = z.object({
  name: z.string(),
  path,
  kind: z.enum(["dir", "file"]),
  is_dir: z.boolean(),
  is_symlink: z.literal(false),
  size_bytes: z.int().nonnegative(),
  mtime: z.string(),
});
type Entry = z.infer<typeof item>;
type File = { entry: Entry; read: () => Promise<string> };
function canonical(p: string) {
  if (["", "~", "/", "~/"].includes(p)) return root;
  return p.replace(/^~\//, root + "/").replace(/\/$/, "");
}
function denied(): never {
  throw new PermissionDeniedError("仅支持 DH 已共享的会话和文档");
}
function folder(p: string) {
  const key = canonical(p);
  if (![root, chats, documents].includes(key)) denied();
  return key;
}
function entry(
  parent: string,
  name: string,
  mtime: string,
  bytes?: number,
): Entry {
  return {
    name,
    path: parent + "/" + name,
    kind: bytes == null ? "dir" : "file",
    is_dir: bytes == null,
    is_symlink: false,
    size_bytes: bytes ?? 0,
    mtime,
  };
}
function safeName(name: string) {
  return name.replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, "_").trim();
}
function outputName(message: number, name: string) {
  return message + "-" + safeName(name);
}

// The Web client resolves Markdown hrefs against the session cwd (/DH).
// Give successful outputs a stable target even when another chat later writes
// the same filename. Only rewrite links to receipts from this very turn.
type SharedMessage = {
  id: number;
  kind: string;
  body: string;
  job?: string;
  shared_file?: string;
};
export function* linkOutputs<T extends SharedMessage>(
  messages: T[],
): Generator<T> {
  const files = new Map<string, number>();
  let job: string | undefined;
  for (const message of messages) {
    if (message.kind === "user" || job !== message.job) files.clear();
    job = message.job;
    if (job && message.kind === "tool" && message.shared_file)
      files.set(message.shared_file, message.id);
    if (
      !files.size ||
      message.kind !== "assistant" ||
      !message.body.includes("](")
    ) {
      yield message;
      continue;
    }
    const body = message.body.replace(
      /```[\s\S]*?(?:```|$)|`[^`\n]*`|\]\((<[^<>\r\n]+>|(?:[^()\r\n]|\([^()\r\n]*\))+)\)/g,
      (match, href?: string) => {
        if (!href) return match;
        let name = href.trim().replace(/^<(.+)>$/, "$1");
        try {
          name = decodeURIComponent(name);
        } catch {
          // A literal percent sign is valid in a generated filename.
        }
        name = name.replace(
          /^(?:\.\/|~\/|\/DH\/|(?:sandbox:)?\/mnt\/data\/)/,
          "",
        );
        const id = files.get(name);
        if (id === undefined) return match;
        const filename = encodeURIComponent(outputName(id, name))
          .replaceAll("(", "%28")
          .replaceAll(")", "%29");
        return "](" + documents + "/" + filename + ")";
      },
    );
    yield body === message.body ? message : { ...message, body };
  }
}
export const listing = z.strictObject({
  dir_path: path,
  show_hidden: z.boolean().optional(),
});
export const listed = z.object({
  path,
  parent: path.nullable(),
  entries: z.array(item),
  truncated: z.boolean(),
});
export const search = cwd.extend({
  query: z.string().max(512),
  max_results: z.int().positive().optional(),
});
export const found = listed
  .omit({ path: true, parent: true })
  .extend({ root: path });
export const stat = filePath.extend({ include_sha256: z.boolean().optional() });
export const metadata = item
  .omit({ is_symlink: true })
  .extend({ is_file: z.boolean(), sha256: z.string().nullable() });
export const read = filePath.extend({
  offset_bytes: z.int().nonnegative().optional(),
  max_bytes: z.int().positive().optional(),
});
export const content = z.object({
  path,
  encoding: z.enum(["utf8", "base64"]),
  content: z.string(),
  size_bytes: z.int(),
  offset_bytes: z.int(),
  bytes_read: z.int(),
  truncated: z.boolean(),
  eof: z.boolean(),
  mtime: z.string(),
});
export const repo = cwd;
export const repoState = z.object({
  is_repo: z.literal(false),
  branch: z.null(),
  upstream: z.null(),
  ahead: z.number(),
  behind: z.number(),
  detached: z.boolean(),
  clean: z.boolean(),
  entries: z.array(z.never()),
  staged: z.array(z.never()),
  modified: z.array(z.never()),
  untracked: z.array(z.never()),
  conflicted: z.array(z.never()),
});
export const diff = cwd.extend({
  file_path: path.optional(),
  staged: z.boolean().optional(),
});
export const diffState = z.object({
  is_repo: z.literal(false),
  diff: z.string(),
  truncated: z.boolean(),
  bytes: z.number(),
});
export class Files {
  private readonly started = new Date().toISOString();
  // Remember only the identity resolved for legacy tabs. Never retain content
  // or reuse an authorization: each stat and read still obtains live receipts.
  private readonly aliases = new Map<string, string>();
  constructor(private readonly call: Call) {}
  private async files(dir: string, message?: number): Promise<File[]> {
    if (dir === documents) {
      const rows = await this.call(
        message == null
          ? { action: "outputs" }
          : { action: "outputs", message },
      );
      return rows.map((row) => ({
        entry: entry(
          documents,
          outputName(row.message, row.name),
          new Date(row.updated).toISOString(),
          row.bytes,
        ),
        read: () => this.call({ action: "read_output", message: row.message }),
      }));
    }
    const { sessions } = await this.call({ action: "list" });
    return sessions.map((row) => {
      const label =
        Array.from(safeName(row.title)).slice(0, 48).join("") || "会话";
      const key = createHash("sha256")
        .update(row.sid)
        .digest("hex")
        .slice(0, 12);
      return {
        entry: entry(
          chats,
          label + "-" + key + ".txt",
          new Date(row.updated).toISOString(),
          0,
        ),
        read: async () => {
          const s = await this.call({ action: "state", sid: row.sid });
          const names: Record<string, string> = {
            user: "用户",
            assistant: "DH",
            tool: "工具",
            progress: "进度",
            error: "提示",
          };
          return [
            s.title,
            "最近共享的会话记录",
            ...s.messages.map((m) => (names[m.kind] ?? "DH") + " · " + m.body),
          ].join("\n\n");
        },
      };
    });
  }
  private async resolve(raw: string) {
    const p = canonical(raw);
    if (!p || raw.endsWith("/") || p.includes("\\")) denied();
    // Tabs opened before the canonical receipt link was available can still
    // contain a bare name. Never pick the first of multiple same-name files.
    const relative = p.startsWith(root + "/")
      ? p.slice(root.length + 1)
      : p.replace(/^\.\//, "");
    let file: File | undefined;
    if (
      !relative.includes("/") &&
      safeName(relative) === relative &&
      !relative.startsWith(".")
    ) {
      const candidates = await this.files(documents);
      if (candidates.length > 256) denied();
      const matches = candidates.filter(
        (f) => f.entry.name.replace(/^\d+-/, "") === relative,
      );
      if (matches.length !== 1) denied();
      file = matches[0];
      const original = this.aliases.get(relative);
      if (original != null && original !== file.entry.path) denied();
      if (original == null) {
        if (this.aliases.size >= 256) denied();
        this.aliases.set(relative, file.entry.path);
      }
    } else {
      const dir = folder(p.slice(0, p.lastIndexOf("/")));
      if (dir === root) denied();
      const message =
        dir === documents
          ? Number(/^(\d+)-/.exec(p.slice(dir.length + 1))?.[1])
          : undefined;
      if (message != null && (!Number.isSafeInteger(message) || message <= 0))
        denied();
      file = (await this.files(dir, message)).find((f) => f.entry.path === p);
    }
    if (!file) denied();
    return { entry: file.entry, bytes: Buffer.from(await file.read(), "utf8") };
  }
  async list(req: z.infer<typeof listing>) {
    const dir = folder(req.dir_path);
    if (dir === root)
      return {
        path: root,
        parent: null,
        entries: [
          entry(root, "会话记录", this.started),
          entry(root, "生成文件", this.started),
        ],
        truncated: false,
      };
    const files = await this.files(dir);
    return {
      path: dir,
      parent: root,
      entries: files.slice(0, 256).map((f) => f.entry),
      truncated: files.length > 256,
    };
  }
  async search(req: z.infer<typeof search>) {
    const dir = folder(req.cwd);
    const limit = Math.min(256, req.max_results ?? 100);
    const groups = await Promise.all(
      (dir === root ? [chats, documents] : [dir]).map((d) => this.files(d)),
    );
    const needle = req.query.toLowerCase();
    const hits = groups
      .flat()
      .map((f) => f.entry)
      .filter((e) => e.name.toLowerCase().includes(needle));
    return {
      root: dir,
      entries: hits.slice(0, limit),
      truncated: hits.length > limit || groups.some((g) => g.length > 256),
    };
  }
  async stat(req: z.infer<typeof stat>) {
    const p = canonical(req.file_path);
    if ([root, chats, documents].includes(p))
      return {
        ...entry(
          p.slice(0, p.lastIndexOf("/")),
          p.split("/").at(-1)!,
          this.started,
        ),
        is_file: false,
        sha256: null,
      };
    const file = await this.resolve(req.file_path);
    return {
      ...file.entry,
      is_file: true,
      size_bytes: file.bytes.length,
      sha256: req.include_sha256
        ? createHash("sha256").update(file.bytes).digest("hex")
        : null,
    };
  }
  async read(req: z.infer<typeof read>) {
    const { entry, bytes } = await this.resolve(req.file_path);
    const start = req.offset_bytes ?? 0;
    if (start > bytes.length)
      throw new InvalidArgumentError("读取位置超出文件长度");
    let end = Math.min(
      bytes.length,
      start + Math.min(maxChunk, req.max_bytes ?? maxChunk),
    );
    // Keep UTF-8 characters intact in text previews, including CJK and emoji.
    const intact = end;
    while (end > start && (bytes[end] & 192) === 128) end--;
    const encoding =
      end === start || (bytes[start] & 192) === 128
        ? ("base64" as const)
        : ("utf8" as const);
    if (encoding === "base64") end = intact;
    return {
      path: entry.path,
      mtime: entry.mtime,
      encoding,
      content: bytes.subarray(start, end).toString(encoding),
      size_bytes: bytes.length,
      offset_bytes: start,
      bytes_read: end - start,
      eof: end === bytes.length,
      truncated: end < bytes.length,
    };
  }
  git(req: z.infer<typeof repo>) {
    folder(req.cwd);
    return {
      is_repo: false as const,
      branch: null,
      upstream: null,
      ahead: 0,
      behind: 0,
      detached: false,
      clean: true,
      entries: [],
      staged: [],
      modified: [],
      untracked: [],
      conflicted: [],
    };
  }
  diff(req: z.infer<typeof diff>) {
    folder(req.cwd);
    return { is_repo: false as const, diff: "", truncated: false, bytes: 0 };
  }
}

const level = z.enum(["debug", "info", "warn", "error"]);
const log = z.object({
  seq: z.int(),
  ts: z.string(),
  level,
  source: z.string(),
  message: z.string(),
});
const filter = z.strictObject({
  min_level: level.optional(),
  source: z.string().max(256).optional(),
});
const listingLogs = filter.extend({
  limit: z.int().positive().optional(),
  before_seq: z.int().optional(),
});
const watching = filter.extend({
  tail: z.int().nonnegative().optional(),
  after_seq: z.int().optional(),
});
@service("aa.v3.Logs", {
  targeted: true,
  description: "Recent DH bridge events without user content.",
})
export class Logs {
  private readonly entries: z.infer<typeof log>[] = [];
  private seq = Date.now() * 1000;
  constructor() {
    this.add("tunnel", "DH 远程服务已启动");
  }
  add(
    source: string,
    message: string,
    severity: z.infer<typeof level> = "info",
  ) {
    this.entries.push({
      seq: ++this.seq,
      ts: new Date().toISOString(),
      level: severity,
      source,
      message,
    });
    if (this.entries.length > 256) this.entries.shift();
  }
  private match(req: z.infer<typeof filter>, after: number, before = Infinity) {
    const min = level.options.indexOf(req.min_level ?? "info");
    const source = req.source?.trim().toLowerCase() ?? "";
    return this.entries.filter(
      (l) =>
        l.seq > after &&
        l.seq < before &&
        level.options.indexOf(l.level) >= min &&
        l.source.includes(source),
    );
  }
  @query({
    description: "List recent filtered bridge events.",
    request: listingLogs,
    response: z.object({ entries: z.array(log), has_more: z.boolean() }),
  })
  async list(req: z.infer<typeof listingLogs>) {
    const rows = this.match(req, 0, req.before_seq);
    const n = req.limit ?? 200;
    return { entries: rows.slice(-n), has_more: rows.length > n };
  }
  @stream({
    description: "Follow DH bridge events.",
    request: watching,
    outputItem: log,
  })
  async *watch(req: z.infer<typeof watching>, ctx: RpcContext) {
    let cursor = req.after_seq ?? this.seq;
    if (req.after_seq == null && req.tail)
      yield* this.match(req, 0).slice(-req.tail);
    while (!ctx.signal.aborted) {
      const rows = this.match(req, cursor);
      cursor = this.seq;
      yield* rows;
      await delay(750, undefined, { signal: ctx.signal }).catch((e) => {
        if (!ctx.signal.aborted) throw e;
      });
    }
  }
}

// The desktop shares a task workspace, with no exported PTYs or forwarded ports.
// The workbench always probes these catalogs, even for read-only accounts.
@service("aa.v3.Terminals", {
  targeted: true,
  description: "DH shared terminal inventory.",
})
export class Terminals {
  @query({
    description: "List terminals shared by DH.",
    request: empty,
    response: z.object({ terminals: z.array(z.never()) }),
  })
  async list() {
    return { terminals: [] };
  }
  @mutates({
    description: "Interactive remote shells are unavailable.",
    request: z.object({}),
    response: empty,
    idempotent: false,
  })
  async create(): Promise<never> {
    throw new PermissionDeniedError(
      "DH 未开放远程终端，请在对话中提交任务并在电脑上审批。",
    );
  }
}
const range = z.strictObject({
  min_port: z.int().min(1).max(65535).optional(),
  max_port: z.int().min(1).max(65535).optional(),
});
const previews = z.object({ previews: z.array(z.never()) });
@service("aa.v3.Previews", {
  targeted: true,
  description: "DH port preview inventory.",
})
export class Previews {
  @query({
    description: "List ports shared by DH.",
    request: empty,
    response: previews,
  })
  async list() {
    return { previews: [] };
  }
  @query({
    description: "Report the range and shared listeners only.",
    request: range,
    response: z.object({
      ports: z.array(z.never()),
      min_port: z.int(),
      max_port: z.int(),
    }),
  })
  async list_ports(req: z.infer<typeof range>) {
    return {
      ports: [],
      min_port: req.min_port ?? 1,
      max_port: req.max_port ?? 65535,
    };
  }
  @stream({
    description: "Observe the shared preview inventory.",
    request: empty,
    outputItem: previews.extend({ type: z.literal("snapshot") }),
  })
  async *watch(_req: object, ctx: RpcContext) {
    yield { type: "snapshot" as const, previews: [] };
    while (!ctx.signal.aborted)
      await delay(60_000, undefined, { signal: ctx.signal }).catch((e) => {
        if (!ctx.signal.aborted) throw e;
      });
  }
  @mutates({
    description: "No local ports may be published.",
    request: z.object({}),
    response: empty,
    idempotent: false,
  })
  async open(): Promise<never> {
    throw new PermissionDeniedError(
      "DH 不转发电脑端口，请在「文件与 Git」中查看已共享的生成文件。",
    );
  }
}
