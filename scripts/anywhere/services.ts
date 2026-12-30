// AAP 0.1 sessions and read-only AA v3 workbench discovery for a DH device share.
// Do not forward arbitrary RPC parameters, paths, permissions or commands.
import {
  InvalidArgumentError,
  PermissionDeniedError,
  ResourceExhaustedError,
  UnavailableError,
  service,
  query,
  stream,
  mutates,
  z,
  type RpcContext,
} from "meshcall";
import * as wb from "./workbench";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

type State = {
  title: string;
  control: boolean;
  running: string | null;
  waiting: boolean;
  paused: boolean;
  pending: number;
  phase: string;
  text: string;
  messages: {
    id: number;
    kind: string;
    body: string;
    job?: string;
    shared_file?: string;
    created_at?: number;
  }[];
};
type Entry = {
  sid: string;
  title: string;
  project: string;
  updated: number;
  running: boolean;
  pending: number;
  paused: boolean;
  waiting: boolean;
};
type Index = { control: boolean; sessions: Entry[] };
type Operation = {
  outputs: [
    { message?: number },
    { message: number; name: string; updated: number; bytes: number }[],
  ];
  read_output: [{ message: number }, string];
  list: [object, Index];
  create: [object, { sid: string }];
  state: [{ sid: string }, State];
  send: [{ sid: string; body: string }, { ok: true; id: string }];
  stop: [{ sid: string; job: string }, { ok: true }];
};
export type Call = <K extends keyof Operation>(
  args: { action: K } & Operation[K][0],
) => Promise<Operation[K][1]>;
const id = z.string().min(1);
const deleted = z.object({
  type: z.literal("session_deleted"),
  session_id: id,
});
const empty = z.strictObject({});
const target = z.strictObject({ session_id: id });
const filter = z.strictObject({
  agent: id.optional(),
  cwd: z.string().optional(),
  summary_only: z.boolean().optional(),
  cursor: z.string().optional(),
  limit: z.int().positive().optional(),
});
const read = target.extend({
  max_turns: z.int().positive().optional(),
  include_commands: z.boolean().optional(),
  slot_kinds: z.array(z.string()).optional(),
});
const page = target.extend({
  epoch: id.optional(),
  before_turn_seq: z.int().nonnegative().optional(),
  max_turns: z.int().positive(),
});
const textPart = z.strictObject({ type: z.literal("text"), text: z.string() });
const followUp = target.extend({
  client_msg_id: id.max(256),
  // Some Web clients use steer when interruption is available. We
  // accept the text only, never dispatch an interruption from send().
  delivery: z.enum(["auto", "queue", "steer"]).optional(),
  parts: z
    .array(textPart.extend({ text: z.string().max(4000) }))
    .min(1)
    .max(16),
});
const caps = z.record(
  z.string(),
  z.object({
    supported: z.boolean(),
    available: z.boolean(),
    reason: z.string().optional(),
  }),
);
const cap = (supported: boolean, available = supported) => ({
  supported,
  available: supported && available,
});
const no = cap(false);
const agent = {
  id: "dh" as const,
  title: "DH" as const,
  protocol_version: "0.1" as const,
  status: "ready" as const,
  auth: { status: "authenticated" as const, methods: [] as never[] },
  capabilities: {
    create_session: no,
    get_sessions: cap(true),
    watch_sessions: cap(true),
    inspect_context: cap(true),
  },
};
const agentSchema = z.object({
  id: z.literal("dh"),
  title: z.literal("DH"),
  protocol_version: z.literal("0.1"),
  status: z.literal("ready"),
  auth: z.object({
    status: z.literal("authenticated"),
    methods: z.array(z.never()),
  }),
  capabilities: caps,
});
const agents = z.object({ agents: z.array(agentSchema) });
const session = z.object({
  id,
  agent: z.object({ id: z.literal("dh"), title: z.literal("DH") }),
  native_session_id: id,
  title: z.string(),
  cwd: z.literal("/DH"),
  summary: z.string().optional(),
  status: z.enum(["idle", "running", "waiting_interaction", "error"]),
  created_at: id,
  updated_at: id,
  turn_count: z.int().nonnegative(),
  capabilities: caps,
  selections: z.array(z.never()),
  commands: z.array(z.never()),
  actions: z.array(z.never()),
});
const sessions = z.object({
  sessions: z.array(session),
  next_cursor: id.optional(),
});
const base = { id, seq: z.int().nonnegative() };
const item = z.union([
  z.object({
    ...base,
    type: z.enum(["user", "message"]),
    client_msg_id: id.optional(),
    parts: z.array(textPart),
  }),
  z.object({
    ...base,
    type: z.literal("notice"),
    kind: id,
    title: z.string(),
    detail: z.string().optional(),
  }),
  z.object({
    ...base,
    type: z.literal("tool"),
    kind: z.literal("other"),
    title: z.string(),
    status: z.literal("completed"),
  }),
]);
const turn = z.object({
  ...base,
  status: z.enum(["running", "completed", "error"]),
  started_at: id,
  items: z.array(item),
});
const timeline = z.object({
  epoch: id,
  turns: z.array(turn),
  has_more: z.boolean(),
});
const queued = z.array(
  z.object({ id, client_msg_id: id, created_at: id, parts: z.array(textPart) }),
);
const snapshot = timeline.extend({
  session,
  load: z.object({ state: z.literal("ready") }),
  queued,
  interactions: z.array(z.never()),
  slots: z.array(z.never()),
});
const events = z.discriminatedUnion("type", [
  deleted,
  z.object({ type: z.literal("snapshot"), snapshot }),
  z.object({ type: z.literal("queued_upsert"), queued }),
  z.object({ type: z.literal("session_upsert"), session }),
  z.object({ type: z.literal("turn_upsert"), epoch: id, turn }),
  z.object({ type: z.literal("item_upsert"), epoch: id, turn_id: id, item }),
]);
type Turn = z.infer<typeof turn>;
type View = z.infer<typeof snapshot>;
type ListInput = z.infer<typeof filter>;
type ReadInput = z.infer<typeof read>;
const receipt = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("queued"), queue_id: id }),
  z.object({
    outcome: z.literal("started"),
    turn_id: id,
    item_id: id,
  }),
]);
type Receipt = z.infer<typeof receipt>;
function permissions(control: boolean, running: boolean) {
  return {
    // web-v3 suppresses the composer only when the desktop writer's
    // exclusive lock is represented explicitly. send() enforces it again.
    send: control
      ? cap(true)
      : { ...cap(true, false), reason: "locked_by_other_writer" },
    interrupt: cap(control, running),
    steer: no,
    queue: cap(control),
    rename: no,
    delete: no,
    fork: no,
    rewind: no,
    set_selections: no,
    run_command: no,
    input_image: no,
    input_audio: no,
    input_file: no,
  };
}
// web-v3 DirectoryOptions sends exactly "~" for Home and omits cwd for
// No project. Both refer to the virtual DH root, never an OS directory.
const virtualRoot = z.enum(["", "~", "/DH"]);
const contextInput = z.strictObject({
  agent: z.literal("dh").optional(),
  cwd: virtualRoot.optional(),
});
const prepare = contextInput.extend({ draft_selections: empty.optional() });
const create = contextInput.extend({
  client_request_id: id.max(256).optional(),
  selections: empty.optional(),
  initial_send: followUp.omit({ session_id: true }).optional(),
});
const created = z.object({ session, send_result: receipt.optional() });
type Create = z.infer<typeof create>;
type Created = z.infer<typeof created>;
function summary(row: Entry, control: boolean): z.infer<typeof session> {
  const time = new Date(row.updated).toISOString();
  return {
    id: "dh:" + row.sid,
    agent: { id: "dh", title: "DH" },
    native_session_id: row.sid,
    title: row.title || "DH",
    summary:
      row.project && !/[\\/:]/.test(row.project) ? row.project : undefined,
    cwd: "/DH",
    created_at: time,
    updated_at: time,
    turn_count: 0,
    status: row.waiting
      ? "waiting_interaction"
      : row.running
        ? "running"
        : "idle",
    capabilities: permissions(control, row.running),
    selections: [],
    commands: [],
    actions: [],
  };
}
function plainText(parts: z.infer<typeof followUp>["parts"]) {
  const body = parts
    .map((p) => p.text)
    .join("")
    .trim();
  if (
    !body ||
    body.startsWith("/") ||
    body.includes("\0") ||
    Array.from(body).length > 2000
  )
    throw new InvalidArgumentError("仅允许 1 至 2000 字的普通文本");
  return body;
}
class Directory {
  private loading?: Promise<Index>;
  private threads = new Map<string, Thread>();
  constructor(readonly call: Call) {}
  list() {
    // Share in-flight reads across concurrent watches. Do not retain stale
    // authorizations after a completed request.
    return (this.loading ??= this.call({ action: "list" })
      .then((index) => {
        const ids = new Set(index.sessions.map((row) => row.sid));
        for (const sid of this.threads.keys())
          if (!ids.has(sid)) this.threads.delete(sid);
        return index;
      })
      .catch(() => {
        throw new UnavailableError("无法读取 DH 会话列表");
      })
      .finally(() => {
        this.loading = undefined;
      }));
  }
  async open(req: { session_id: string }, write = false) {
    const { sessions, control } = await this.list();
    const row = sessions.find((s) => "dh:" + s.sid === req.session_id);
    if (!row || (write && !control))
      throw new PermissionDeniedError("此会话未共享或仅允许查看");
    let thread = this.threads.get(row.sid);
    if (!thread) {
      thread = new Thread(this.call, row.sid, row.title);
      this.threads.set(row.sid, thread);
    }
    return thread;
  }
}

async function wait(signal: AbortSignal, ms: number) {
  try {
    await delay(ms, undefined, { signal });
  } catch (err) {
    if (!signal.aborted) throw err;
  }
}

// web-v3/lib/generated/{device,agents}.ts uses separate services from the
// AAP session clients. Model one virtual root, never enumerate local projects.
type Identity = { deviceId: string; version: string };
const deviceName = "DH · Windows";
// Cloud-only adapter. Empty discovery lists are authoritative and must never
// enumerate the computer, paired clients or LAN, even with include_disabled.
const noEntries = z.array(z.never());
const deviceInfo = z.object({
  device_id: id,
  device_name: id,
  device_color: z.null(),
  platform: z.literal("windows"),
  arch: id,
  hostname: id,
  os_release: z.string(),
  node_version: z.string(),
  uptime_seconds: z.int().nonnegative(),
  max_rpc_file_bytes: z.int().positive(),
  connector_version: id,
  mode: z.literal("normal"),
  allow_mcp: z.literal(false),
  allow_local_mcp: z.literal(false),
  allow_cloud_mcp: z.literal(false),
  scratch_root: z.literal("/DH/.scratch"),
  settings: z.object({
    idle_sleep_seconds: z.null(),
    sort_mode: z.literal("recent"),
    default_cwd: z.literal("/DH"),
    device_name: id,
    device_color: z.null(),
  }),
});
const projectList = z.object({
  projects: z.array(
    z.object({
      id,
      cwd: z.literal("/DH"),
      name: z.literal("DH"),
      pinned: z.literal(false),
      sort_key: id,
      archived: z.literal(false),
      manual: z.literal(false),
      created_at: id,
      updated_at: id,
    }),
  ),
});

@service("aa.v3.Device", {
  targeted: true,
  description: "Read-only DH device overview.",
})
class Device {
  private readonly started = new Date().toISOString();
  constructor(
    private readonly identity: Identity,
    private readonly files: wb.Files,
  ) {}

  @query({
    description: "Read the shared device identity.",
    request: empty,
    response: deviceInfo,
  })
  async info(): Promise<z.infer<typeof deviceInfo>> {
    return {
      device_id: this.identity.deviceId,
      device_name: deviceName,
      device_color: null,
      platform: "windows",
      arch: "x64",
      hostname: "DH",
      os_release: "Windows",
      node_version: "",
      uptime_seconds: Math.floor(performance.now() / 1000),
      max_rpc_file_bytes: wb.maxChunk,
      connector_version: this.identity.version,
      mode: "normal",
      allow_mcp: false,
      allow_local_mcp: false,
      allow_cloud_mcp: false,
      scratch_root: "/DH/.scratch",
      settings: {
        idle_sleep_seconds: null,
        sort_mode: "recent",
        default_cwd: "/DH",
        device_name: deviceName,
        device_color: null,
      },
    };
  }

  @query({
    description: "List the virtual session root.",
    request: z.strictObject({
      include_archived: z.boolean().optional(),
      sort_mode: z.enum(["recent", "manual"]).optional(),
    }),
    response: projectList,
  })
  async list_projects(): Promise<z.infer<typeof projectList>> {
    return {
      projects: [
        {
          id: "dh",
          cwd: "/DH",
          name: "DH",
          pinned: false,
          sort_key: "dh",
          archived: false,
          manual: false,
          created_at: this.started,
          updated_at: this.started,
        },
      ],
    };
  }

  @query({
    description: "No local peers are available over the DH cloud link.",
    request: z.strictObject({ include_disabled: z.boolean().optional() }),
    response: z.object({ peers: noEntries }),
  })
  async lan_list_peers() {
    return { peers: [] };
  }

  @query({
    description: "DH does not pair local clients.",
    request: empty,
    response: z.object({ profile_id: z.null(), clients: noEntries }),
  })
  async list_paired_clients() {
    return { profile_id: null, clients: [] };
  }

  @query({
    description: "Device updates are managed on the computer.",
    request: empty,
    response: z.object({
      supported: z.literal(false),
      can_auto_install: z.literal(false),
      status: z.literal("unsupported"),
      current_version: id,
      latest_version: z.null(),
      release_notes: z.null(),
      release_date: z.null(),
      progress_percent: z.null(),
      downloaded_bytes: z.literal(0),
      total_bytes: z.null(),
      bytes_per_second: z.null(),
      last_checked_at: z.null(),
      error: z.null(),
      error_detail: z.null(),
    }),
  })
  async get_update_state() {
    return {
      supported: false,
      can_auto_install: false,
      status: "unsupported",
      current_version: this.identity.version,
      latest_version: null,
      release_notes: null,
      release_date: null,
      progress_percent: null,
      downloaded_bytes: 0,
      total_bytes: null,
      bytes_per_second: null,
      last_checked_at: null,
      error: null,
      error_detail: null,
    } as const;
  }

  @query({
    description: "Read DH workspace fs_list.",
    request: wb.listing,
    response: wb.listed,
  })
  async fs_list(req: z.infer<typeof wb.listing>) {
    return this.files.list(req);
  }
  @query({
    description: "Read DH workspace fs_search.",
    request: wb.search,
    response: wb.found,
  })
  async fs_search(req: z.infer<typeof wb.search>) {
    return this.files.search(req);
  }
  @query({
    description: "Read DH workspace fs_stat.",
    request: wb.stat,
    response: wb.metadata,
  })
  async fs_stat(req: z.infer<typeof wb.stat>) {
    return this.files.stat(req);
  }
  @query({
    description: "Read DH workspace fs_read.",
    request: wb.read,
    response: wb.content,
  })
  async fs_read(req: z.infer<typeof wb.read>) {
    return this.files.read(req);
  }
  @query({
    description: "Read DH workspace git_status.",
    request: wb.repo,
    response: wb.repoState,
  })
  async git_status(req: z.infer<typeof wb.repo>) {
    return this.files.git(req);
  }
  @query({
    description: "Read DH workspace git_diff.",
    request: wb.diff,
    response: wb.diffState,
  })
  async git_diff(req: z.infer<typeof wb.diff>) {
    return this.files.diff(req);
  }
  @stream({
    description: "Watch the immutable device and project overview.",
    request: empty,
    outputItem: projectList.extend({
      type: z.literal("snapshot"),
      info: deviceInfo,
    }),
  })
  async *watch(_req: object, ctx: RpcContext) {
    yield {
      type: "snapshot" as const,
      info: await this.info(),
      ...(await this.list_projects()),
    };
    while (!ctx.signal.aborted) await wait(ctx.signal, 60_000);
  }
}

const dhAgent = z.strictObject({ agent_id: z.literal("dh") });
const runtimeIdentity = {
  agent_id: "dh",
  name: "DH",
  kind: "custom",
  protocol: "aap",
  enabled: true,
} as const;
const runtimeInfo = z.object({
  agent_id: z.literal("dh"),
  name: z.literal("DH"),
  kind: z.literal("custom"),
  protocol: z.literal("aap"),
  enabled: z.literal(true),
  status: z.literal("running"),
  sleeping: z.literal(false),
  restart_required: z.literal(false),
  last_error: z.null(),
  protocol_version: z.null(),
  started_at: z.null(),
  provider_id: z.null(),
  session_count: z.int().nonnegative(),
  installed: z.literal(true),
  program: z.null(),
  missing: z.null(),
  version: id,
  website: z.null(),
  login: z.null(),
  install_methods: z.array(z.never()),
  customized: z.literal(false),
  can_sign_out: z.literal(false),
  scratch_dirs: z.array(z.never()),
  default_scratch_dirs: z.array(z.never()),
  agy_app_data_dir: z.null(),
  usage_supported: z.literal(false),
  cc_switch_supported: z.literal(false),
});
const runtimes = z.object({ agents: z.array(runtimeInfo) });
@service("aa.v3.Agents", {
  targeted: true,
  description: "Read-only DH runtime discovery.",
})
class Runtimes {
  constructor(
    private readonly directory: Directory,
    private readonly version: string,
  ) {}
  @query({
    description: "Read the shared DH runtime.",
    request: empty,
    response: runtimes,
  })
  async list(): Promise<z.infer<typeof runtimes>> {
    const index = await this.directory.list();
    return {
      agents: [
        {
          ...runtimeIdentity,
          status: "running",
          sleeping: false,
          restart_required: false,
          last_error: null,
          protocol_version: null,
          started_at: null,
          provider_id: null,
          session_count: index.sessions.length,
          installed: true,
          program: null,
          missing: null,
          version: this.version,
          website: null,
          login: null,
          install_methods: [],
          customized: false,
          can_sign_out: false,
          scratch_dirs: [],
          default_scratch_dirs: [],
          agy_app_data_dir: null,
          usage_supported: false,
          cc_switch_supported: false,
        },
      ],
    };
  }
  @query({
    description: "Refresh the single shared runtime without scanning the host.",
    request: empty,
    response: runtimes,
  })
  async refresh_scan() {
    return this.list();
  }

  // The official settings dialog requests get_settings and auth_status
  // together. Neither endpoint reads DH's actual launch settings or credentials.
  @query({
    description: "Read the fixed launch capabilities of the shared DH agent.",
    request: dhAgent,
    response: runtimeInfo
      .pick({
        agent_id: true,
        kind: true,
        name: true,
        protocol: true,
        enabled: true,
        scratch_dirs: true,
        default_scratch_dirs: true,
        agy_app_data_dir: true,
      })
      .extend({
        command: z.null(),
        args: z.null(),
        supports_args: z.literal(false),
        base_args: noEntries,
        env_keys: noEntries,
        updated_at: z.null(),
      }),
  })
  async get_settings() {
    return {
      ...runtimeIdentity,
      command: null,
      args: null,
      supports_args: false as const,
      base_args: [],
      env_keys: [],
      scratch_dirs: [],
      default_scratch_dirs: [],
      agy_app_data_dir: null,
      updated_at: null,
    };
  }

  @query({
    description: "Agent sign-in stays on the computer.",
    request: dhAgent,
    response: dhAgent.extend({
      status: z.literal("unknown"),
      account_label: z.null(),
      auth_method: z.null(),
      can_sign_in: z.literal(false),
      can_sign_out: z.literal(false),
      error: z.null(),
    }),
  })
  async auth_status() {
    return {
      agent_id: "dh",
      status: "unknown",
      account_label: null,
      auth_method: null,
      can_sign_in: false,
      can_sign_out: false,
      error: null,
    } as const;
  }

  @query({
    description: "Remote package management is unavailable for DH.",
    request: dhAgent.partial().extend({ force: z.boolean().optional() }),
    response: z.object({
      updates: z.array(
        dhAgent.extend({
          supported: z.literal(false),
          status: z.literal("unsupported"),
          current_version: id,
          latest_version: z.null(),
          update_available: z.literal(false),
          can_update: z.literal(false),
          update_method: z.null(),
          update_command: z.null(),
          checked_at: z.null(),
          cached: z.literal(false),
          error: z.null(),
        }),
      ),
    }),
  })
  async check_updates() {
    return {
      updates: [
        {
          agent_id: "dh",
          supported: false,
          status: "unsupported",
          current_version: this.version,
          latest_version: null,
          update_available: false,
          can_update: false,
          update_method: null,
          update_command: null,
          checked_at: null,
          cached: false,
          error: null,
        } as const,
      ],
    };
  }

  @stream({
    description: "Watch the shared runtime's visible session count.",
    request: empty,
    outputItem: z.discriminatedUnion("type", [
      runtimes.extend({ type: z.literal("snapshot") }),
      z.object({ type: z.literal("upsert"), agent: runtimeInfo }),
    ]),
  })
  async *watch(_req: object, ctx: RpcContext) {
    const initial = await this.list();
    let count = initial.agents[0].session_count;
    yield { type: "snapshot" as const, ...initial };
    while (!ctx.signal.aborted) {
      await wait(ctx.signal, 30_000);
      if (ctx.signal.aborted) return;
      const [agent] = (await this.list()).agents;
      if (agent.session_count !== count) {
        count = agent.session_count;
        yield { type: "upsert" as const, agent };
      }
    }
  }
}

@service("aap.v1.Agents", {
  targeted: true,
  description: "The shared DH agent.",
})
class Agents {
  constructor(private readonly directory: Directory) {}
  @query({
    description: "List the shared agent.",
    request: empty,
    response: agents,
  })
  async get_agents() {
    const { control } = await this.directory.list();
    return {
      agents: [
        {
          ...agent,
          capabilities: { ...agent.capabilities, create_session: cap(control) },
        },
      ],
    };
  }

  @stream({
    description: "Watch the shared agent.",
    request: empty,
    outputItem: agents.extend({ type: z.literal("agents_snapshot") }),
  })
  async *watch_agents(_req: object, ctx: RpcContext) {
    yield { type: "agents_snapshot" as const, ...(await this.get_agents()) };
    while (!ctx.signal.aborted) await wait(ctx.signal, 60_000);
  }
  @query({
    description: "Inspect the DH standalone session defaults.",
    request: prepare,
    response: session.pick({
      agent: true,
      cwd: true,
      capabilities: true,
      selections: true,
      commands: true,
    }),
  })
  async inspect_context(req: z.infer<typeof prepare>) {
    prepare.parse(req);
    const { control } = await this.directory.list();
    return {
      agent: { id: "dh" as const, title: "DH" as const },
      cwd: "/DH" as const,
      capabilities: permissions(control, false),
      selections: [],
      commands: [],
    };
  }
}

// Each timeline owns its cache, epoch, stream, send deduplication and job ids.
// No shared current-session pointer is consulted after a request starts.
class Thread {
  private readonly epoch = randomUUID();
  private readonly created = new Date().toISOString();
  private readonly sent = new Map<
    string,
    { body: string; result: Promise<Receipt> }
  >();
  private readonly clientIds = new Map<string, string>();
  private readonly acceptedQueue = new Map<string, string>();
  private busy = false;
  private cached?: { at: number; state: Promise<State> };
  private firstSeen?: string;
  private lastActivity = "";
  private updated = this.created;
  constructor(
    private readonly call: Call,
    private readonly sid: string,
    private readonly title: string,
  ) {}

  private check(req: { session_id: string }) {
    if (req.session_id !== "dh:" + this.sid)
      throw new PermissionDeniedError("此会话未共享");
  }
  private state(fresh = false) {
    const now = Date.now();
    // Coalesce watch_sessions, watch and simultaneous metadata reads.
    if (!fresh && this.cached && now - this.cached.at < 350)
      return this.cached.state;
    const state = this.call({ sid: this.sid, action: "state" }).catch(() => {
      throw new UnavailableError("无法读取共享会话");
    });
    this.cached = { at: now, state };
    return state;
  }
  private info(s: State): z.infer<typeof session> {
    const first = s.messages[0];
    if (first?.created_at)
      this.firstSeen ??= new Date(first.created_at).toISOString();
    const last = s.messages.at(-1);
    const key = JSON.stringify([
      s.title,
      s.control,
      s.running,
      s.waiting,
      s.pending,
      s.paused,
      last?.id,
    ]);
    if (key !== this.lastActivity) {
      this.updated =
        !this.lastActivity && last?.created_at
          ? new Date(last.created_at).toISOString()
          : new Date().toISOString();
      this.lastActivity = key;
    }
    return {
      id: "dh:" + this.sid,
      agent: { id: "dh", title: "DH" },
      native_session_id: this.sid,
      title: s.title || this.title || "DH",
      cwd: "/DH",
      created_at: this.firstSeen || this.created,
      updated_at: this.updated,
      turn_count: s.messages.reduce(
        (n, m, i) => n + Number(i === 0 || m.kind === "user"),
        0,
      ),
      status: s.waiting
        ? "waiting_interaction"
        : s.running
          ? "running"
          : last?.kind === "error"
            ? "error"
            : "idle",
      capabilities: permissions(s.control, !!s.running),
      selections: [],
      commands: [],
      actions: [],
    };
  }
  private turns(s: State) {
    const out: Turn[] = [];
    let current: Turn | undefined;
    for (const m of wb.linkOutputs(s.messages)) {
      if (!current || m.kind === "user") {
        current = {
          id: "t" + (m.job || m.id),
          seq: m.id,
          started_at: m.created_at
            ? new Date(m.created_at).toISOString()
            : this.created,
          status: "completed",
          items: [],
        };
        out.push(current);
      }
      const fields = {
        id: "i" + ((m.kind === "user" && m.job) || m.id),
        seq: current.items.length,
      };
      if (m.kind === "user" || m.kind === "assistant") {
        const clientId =
          m.kind === "user"
            ? this.clientIds.get(m.job || String(m.id))
            : undefined;
        current.items.push({
          ...fields,
          type: m.kind === "user" ? "user" : "message",
          ...(clientId ? { client_msg_id: clientId } : {}),
          parts: [{ type: "text", text: m.body }],
        });
      } else if (m.kind === "tool") {
        current.items.push({
          ...fields,
          type: "tool",
          kind: "other",
          status: "completed",
          title: m.body,
        });
      } else if (m.kind === "progress" || m.kind === "error") {
        if (m.kind === "error") current.status = "error";
        current.items.push({
          ...fields,
          type: "notice",
          kind: m.kind,
          title: m.kind === "error" ? "执行失败" : "进度",
          detail: m.body,
        });
      }
    }
    const latest = s.messages.at(-1);
    if (s.running && (!current || (latest?.job && latest.job !== s.running))) {
      current = {
        id: "t" + s.running,
        seq: (latest?.id ?? -1) + 1,
        started_at: this.created,
        status: "running",
        items: [],
      };
      out.push(current);
    }
    if (current && s.pending > this.acceptedQueue.size)
      current.items.push({
        type: "notice",
        kind: "progress",
        title: (s.paused ? "队列暂停 · " : "排队中 · ") + s.pending,
        id: current.id + "-pending",
        seq: current.items.length,
      });
    // The SQLite commit can precede removal of the live buffer. During
    // that handoff a final reply must not appear both persisted and live.
    const settled =
      latest?.job === s.running &&
      (latest?.kind === "assistant" || latest?.kind === "error");
    if (current && s.running && !settled) {
      current.status = "running";
      if (s.waiting || s.phase)
        current.items.push({
          type: "notice",
          kind: "progress",
          title: s.waiting ? "等待电脑端确认" : s.phase,
          id: current.id + "-phase",
          seq: current.items.length,
        });
      if (s.text)
        current.items.push({
          type: "message",
          parts: [{ type: "text", text: s.text }],
          id: current.id + "-live",
          seq: current.items.length,
        });
    }
    return out;
  }
  private view(s: State, count?: number): View {
    // Only acknowledge submissions made through this share. Never fetch
    // desktop queue contents or expose unsent drafts to another device.
    for (const job of this.acceptedQueue.keys()) {
      if (
        !s.pending ||
        job === s.running ||
        s.messages.some((m) => m.job === job)
      )
        this.acceptedQueue.delete(job);
    }
    // A count reduction without a corresponding job is a desktop queue
    // edit. Fall back to the total instead of guessing which entry survived.
    if (this.acceptedQueue.size > s.pending) this.acceptedQueue.clear();
    const known = [...this.acceptedQueue];
    const turns = this.turns(s);
    return {
      session: this.info(s),
      epoch: this.epoch,
      load: { state: "ready" },
      turns: count ? turns.slice(-count) : turns,
      has_more: !!count && turns.length > count,
      queued: known.map(([id, created_at]) => ({
        id,
        created_at,
        client_msg_id: this.clientIds.get(id)!,
        parts: [
          {
            type: "text" as const,
            text: s.paused
              ? "队列暂停，请在电脑上继续"
              : "追问排队中，请在电脑上管理",
          },
        ],
      })),
      interactions: [],
      slots: [],
    };
  }
  async get_session(req: ReadInput) {
    this.check(req);
    return { session: this.info(await this.state()) };
  }
  async get_snapshot(req: ReadInput) {
    this.check(req);
    return this.view(await this.state(), req.max_turns);
  }
  async get_timeline(req: z.infer<typeof page>) {
    this.check(req);
    if (req.epoch && req.epoch !== this.epoch)
      throw new InvalidArgumentError("请重新打开共享会话", {
        details: { aap_code: "epoch_mismatch" },
      });
    const turns = this.turns(await this.state()).filter(
      (t) => req.before_turn_seq == null || t.seq < req.before_turn_seq,
    );
    return {
      epoch: this.epoch,
      turns: turns.slice(-req.max_turns),
      has_more: turns.length > req.max_turns,
    };
  }
  get_commands(req: ReadInput) {
    this.check(req);
    return { commands: [] };
  }
  get_slots(req: ReadInput) {
    this.check(req);
    return { slots: [] };
  }
  async *watch(req: ReadInput, ctx: RpcContext) {
    this.check(req);
    let prev = await this.get_snapshot(req);
    yield { type: "snapshot" as const, snapshot: prev };
    while (!ctx.signal.aborted) {
      await wait(ctx.signal, prev.session.status === "running" ? 500 : 1400);
      if (ctx.signal.aborted) return;
      const next = await this.get_snapshot(req);
      yield* changes(prev, next);
      prev = next;
    }
  }

  async send(req: z.infer<typeof followUp>) {
    this.check(req);
    const { client_msg_id: key, parts } = followUp.parse(req);
    const body = plainText(parts);
    const prior = this.sent.get(key);
    if (prior) {
      if (prior.body !== body) throw new InvalidArgumentError("消息标识已使用");
      return prior.result;
    }
    if (this.busy) throw new ResourceExhaustedError("当前暂不可追问");
    this.busy = true;
    const result = this.submit(key, body);
    this.sent.set(key, { body, result });
    try {
      return await result;
    } catch (error) {
      this.sent.delete(key);
      throw error;
    } finally {
      this.busy = false;
    }
  }
  private async submit(key: string, body: string): Promise<Receipt> {
    const s = await this.state(true);
    if (!s.control) throw new PermissionDeniedError("此共享仅允许查看");
    let job: string;
    try {
      const result = await this.call({ sid: this.sid, action: "send", body });
      job = result.id;
    } catch {
      throw new PermissionDeniedError("追问未被接受，请在电脑上查看");
    }
    this.clientIds.set(job, key);
    // An accepted queue write must never be re-sent just because reading
    // the receipt failed. The next watch snapshot will reconcile the state.
    const after = await this.state(true).catch(() => null);
    const actual = after?.messages.find(
      (m) =>
        m.kind === "user" &&
        (m.job
          ? m.job === job
          : m.id > (s.messages.at(-1)?.id ?? -1) && m.body.trim() === body),
    );
    if (
      !actual &&
      after?.running !== job &&
      (s.running || s.pending || s.paused || after?.pending)
    ) {
      this.acceptedQueue.set(job, new Date().toISOString());
      return { outcome: "queued", queue_id: job };
    }
    const id = actual?.job || actual?.id || job;
    if (actual && !actual.job) this.clientIds.set(String(actual.id), key);
    return { outcome: "started", turn_id: "t" + id, item_id: "i" + id };
  }
  async interrupt(req: ReadInput) {
    this.check(req);
    const s = await this.state(true);
    if (!s.control) throw new PermissionDeniedError("此共享仅允许查看");
    if (s.running) {
      try {
        await this.call({ sid: this.sid, action: "stop", job: s.running });
      } catch {
        throw new PermissionDeniedError("任务已变化或无法停止");
      }
      this.cached = undefined;
    }
    return { ok: true };
  }
}

@service("aap.v1.Sessions", {
  targeted: true,
  description: "Authorized DH sessions on this device.",
})
class Sessions {
  constructor(private readonly directory: Directory) {}
  private readonly creations = new Map<
    string,
    { request: string; result: Promise<Created> }
  >();
  @query({
    description: "List visible DH sessions.",
    request: filter,
    response: sessions,
  })
  async get_sessions(req: ListInput) {
    const { sessions: rows, control } = await this.directory.list();
    if (
      (req.agent && req.agent !== "dh") ||
      (req.cwd && !virtualRoot.safeParse(req.cwd).success)
    )
      return { sessions: [] };
    const start = req.cursor ? Number(req.cursor) : 0;
    if (!Number.isSafeInteger(start) || start < 0)
      throw new InvalidArgumentError("无效分页");
    const end = start + (req.limit ?? rows.length);
    return {
      sessions: rows.slice(start, end).map((row) => summary(row, control)),
      ...(end < rows.length ? { next_cursor: String(end) } : {}),
    };
  }
  @stream({
    description: "Watch additions, updates and removals in DH.",
    request: filter,
    outputItem: z.discriminatedUnion("type", [
      sessions.extend({ type: z.literal("sessions_snapshot") }),
      deleted,
      z.object({ type: z.literal("session_upsert"), session }),
    ]),
  })
  async *watch_sessions(req: ListInput, ctx: RpcContext) {
    const initial = await this.get_sessions(req);
    yield { type: "sessions_snapshot" as const, ...initial };
    let prev = new Map(initial.sessions.map((s) => [s.id, JSON.stringify(s)]));
    while (!ctx.signal.aborted) {
      await wait(ctx.signal, 1200);
      if (ctx.signal.aborted) return;
      const next = await this.get_sessions(req);
      const seen = new Map(next.sessions.map((s) => [s.id, JSON.stringify(s)]));
      for (const session_id of prev.keys())
        if (!seen.has(session_id))
          yield { type: "session_deleted" as const, session_id };
      for (const row of next.sessions)
        if (prev.get(row.id) !== seen.get(row.id))
          yield { type: "session_upsert" as const, session: row };
      prev = seen;
    }
  }
  @mutates({
    description:
      "Create an independent DH session without filesystem parameters.",
    request: create,
    response: created,
    idempotent: true,
  })
  async create(input: Create) {
    const req = create.parse(input);
    if (req.initial_send) plainText(req.initial_send.parts);
    if (!(await this.directory.list()).control)
      throw new PermissionDeniedError("只读连接禁止新建会话");
    const key = req.client_request_id || req.initial_send?.client_msg_id;
    if (!key) throw new InvalidArgumentError("新建会话需要请求标识");
    // The client may retry with the canonical cwd returned by inspect_context.
    const request = JSON.stringify({ ...req, cwd: undefined });
    const prior = this.creations.get(key);
    if (prior) {
      if (prior.request !== request)
        throw new InvalidArgumentError("请求标识已使用");
      const previous = await prior.result;
      // Never replay metadata for a session archived since the first request.
      await this.directory.open({ session_id: previous.session.id }, true);
      return previous;
    }
    const result = this.start(req);
    this.creations.set(key, { request, result });
    return result;
  }
  private async start(input: Create): Promise<Created> {
    const { sid } = await this.directory.call({ action: "create" });
    const req = { session_id: "dh:" + sid };
    const thread = await this.directory.open(req, true);
    const send_result = input.initial_send
      ? await thread.send({ ...input.initial_send, ...req })
      : undefined;
    return {
      ...(await thread.get_session(req)),
      ...(send_result ? { send_result } : {}),
    };
  }
  @query({
    description: "Read shared session metadata.",
    request: target,
    response: z.object({ session }),
  })
  async get_session(req: ReadInput) {
    return (await this.directory.open(req, false)).get_session(req);
  }
  @query({
    description: "Read the shared timeline.",
    request: read,
    response: snapshot,
  })
  async get_snapshot(req: ReadInput) {
    return (await this.directory.open(req, false)).get_snapshot(req);
  }
  @query({
    description: "Read earlier shared turns.",
    request: page,
    response: timeline,
  })
  async get_timeline(req: z.infer<typeof page>) {
    return (await this.directory.open(req, false)).get_timeline(req);
  }
  @query({
    description: "No remote commands.",
    request: target,
    response: z.object({ commands: z.array(z.never()) }),
  })
  async get_commands(req: ReadInput) {
    return (await this.directory.open(req, false)).get_commands(req);
  }
  @query({
    description: "No secondary timelines.",
    request: target.extend({ kinds: z.array(z.string()).optional() }),
    response: z.object({ slots: z.array(z.never()) }),
  })
  async get_slots(req: ReadInput) {
    return (await this.directory.open(req, false)).get_slots(req);
  }
  @stream({
    description: "Watch the selected DH timeline.",
    request: read,
    outputItem: events,
  })
  async *watch(req: ReadInput, ctx: RpcContext) {
    const target = await this.directory.open(req);
    try {
      for await (const event of target.watch(req, ctx)) {
        if (ctx.signal.aborted) return;
        yield event;
      }
    } catch (err) {
      if (ctx.signal.aborted) return;
      const index = await this.directory.list();
      if (index.sessions.some((row) => "dh:" + row.sid === req.session_id))
        throw err;
      yield { type: "session_deleted" as const, session_id: req.session_id };
    }
  }
  @mutates({
    description: "Submit a plain-text follow-up, queued while busy.",
    idempotent: true,
    request: followUp,
    response: receipt,
  })
  async send(req: z.infer<typeof followUp>) {
    return (await this.directory.open(req, true)).send(req);
  }
  @mutates({
    description: "Stop only the active job in this share.",
    request: target,
    idempotent: false,
    response: z.object({ ok: z.literal(true) }),
  })
  async interrupt(req: ReadInput) {
    return (await this.directory.open(req, true)).interrupt(req);
  }
}

// These items contain one text part or one status, never the full tool record.
function sameItem(a: Turn["items"][number], b: Turn["items"][number]) {
  if (a.type !== b.type) return false;
  if ("parts" in a && "parts" in b)
    return (
      a.parts[0].text === b.parts[0].text && a.client_msg_id === b.client_msg_id
    );
  if (a.type === "notice" && b.type === "notice")
    return a.title === b.title && a.detail === b.detail && a.kind === b.kind;
  return a.type === "tool" && b.type === "tool" && a.title === b.title;
}

// Stable history is not retransmitted with every streamed text update.
// A shifted history window or dropped provisional item requires replacement.
function* changes(
  before: View,
  after: View,
): Generator<z.infer<typeof events>> {
  const a = before.turns,
    b = after.turns;
  // web-v3 clears optimistic sender rows on control events, even when
  // replacing the timeline immediately afterwards.
  if (JSON.stringify(before.queued) !== JSON.stringify(after.queued)) {
    yield { type: "queued_upsert", queued: after.queued };
  }
  if (
    a.length !== b.length ||
    // web-v3 projects turn_upsert into individual message upserts. It
    // cannot remove a phase, provisional reply or stale queue indicator.
    a.some((old, i) => {
      const next = b[i];
      return (
        old.id !== next.id ||
        old.seq !== next.seq ||
        old.items.some((entry, j) => entry.id !== next.items[j]?.id)
      );
    }) ||
    before.has_more !== after.has_more
  ) {
    yield { type: "snapshot", snapshot: after };
    return;
  }
  if (JSON.stringify(before.session) !== JSON.stringify(after.session))
    yield { type: "session_upsert", session: after.session };
  for (const [i, t] of b.entries()) {
    const old = a[i];
    if (old.status !== t.status || old.items.length !== t.items.length) {
      yield { type: "turn_upsert", epoch: after.epoch, turn: t };
      continue;
    }
    for (const [j, v] of t.items.entries()) {
      if (!sameItem(v, old.items[j]))
        yield {
          type: "item_upsert",
          epoch: after.epoch,
          turn_id: t.id,
          item: v,
        };
    }
  }
}

export function services(
  call: Call,
  identity: Identity = { deviceId: "dh", version: "0.1" },
) {
  const logs = new wb.Logs();
  const bridge: Call = async (args) => {
    const action = args.action;
    const source =
      action === "read_output" || action === "outputs" ? "files" : "agents";
    try {
      const result = await call(args);
      if (action !== "list" && action !== "state" && action !== "outputs")
        logs.add(
          source,
          (
            {
              send: "已提交任务",
              stop: "已请求停止任务",
              create: "已创建会话",
              read_output: "已读取生成文件",
            } as Record<string, string>
          )[action],
        );
      return result;
    } catch {
      logs.add(source, "操作未完成，请检查电脑端的共享状态", "warn");
      throw new UnavailableError("无法完成操作，请检查电脑端的共享状态");
    }
  };
  const directory = new Directory(bridge);
  return [
    new Agents(directory),
    new Sessions(directory),
    new Device(identity, new wb.Files(bridge)),
    new Runtimes(directory, identity.version),
    logs,
    new wb.Terminals(),
    new wb.Previews(),
  ];
}
