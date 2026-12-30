import { tr } from "./locale";
import "./workflow.css";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { createStore } from "solid-js/store";
import { Folder, Workflow, Play, Plus, Trash2 } from "lucide-solid";
import {
  api,
  uuid,
  notify,
  copyText,
  model,
  pid,
  sid,
  attempt,
  cfg,
  current,
  edit,
  live,
  permission,
  permissions,
  project,
  roles,
  save,
  selected,
  send,
  sending,
} from "./state";

type Definition = {
  role: string;
  prompt: string;
  after: number[];
  scope?: string;
};
type Step = {
  role: string;
  scope: string;
  prompt: string;
  dependency: string;
  automatic: boolean;
  selected: number[];
};
const step = (role = "general"): Step => ({
  role,
  scope: "",
  prompt: "",
  dependency: "",
  automatic: true,
  selected: [],
});
function StepPrompt(p: {
  index: number;
  value: string;
  input: (text: string) => void;
}) {
  const [expanded, setExpanded] = createSignal(false);
  const long = () =>
    p.value.length > 600 && Array.from(p.value.slice(0, 1202)).length > 600;
  const collapsed = () => long() && !expanded();
  let area!: HTMLTextAreaElement;
  function expand() {
    setExpanded(true);
    area.focus({ preventScroll: true });
  }
  return (
    <>
      <textarea
        ref={area}
        rows={long() && expanded() ? 8 : 3}
        aria-label={`步骤 ${p.index + 1} 任务`}
        value={
          collapsed()
            ? p.value.slice(0, 180).replace(/[\uD800-\uDBFF]$/, "") + "…"
            : p.value
        }
        readOnly={collapsed()}
        placeholder="填写具体职责、交付内容，以及交接给谁…"
        onInput={(e) => {
          const text = e.currentTarget.value;
          setExpanded(true);
          p.input(text);
        }}
        onFocus={() => setExpanded(true)}
        onPaste={(e) => {
          const raw = e.clipboardData?.getData("text/plain");
          if (!raw || raw.length <= 600) return;
          const { selectionStart, selectionEnd } = e.currentTarget;
          const value =
            p.value.slice(0, selectionStart) +
            raw.replace(/\r\n?/g, "\n") +
            p.value.slice(selectionEnd);
          e.preventDefault();
          setExpanded(false);
          p.input(value);
          e.currentTarget.blur();
        }}
      />
      <Show when={long()}>
        <div class="workflow-text-note">
          <span>
            运行时用临时 Markdown 保存全文，超出模型窗口时可分段查阅。
          </span>
          <button
            aria-expanded={expanded()}
            onClick={() => (expanded() ? setExpanded(false) : expand())}
          >
            {expanded() ? "收起" : "展开全文"}
          </button>
        </div>
      </Show>
    </>
  );
}

export const [workflowDraft, setWorkflowDraft] = createSignal("");
const [workflowSource, setWorkflowSource] = createSignal<string>();
export { setWorkflowSource };
export function WorkflowForm(p: { configure: () => void }) {
  const [rows, setRows] = createStore<Step[]>([
    {
      ...step(workflowDraft() ? "general" : "specialist"),
      prompt: workflowDraft(),
    },
  ]);
  setWorkflowDraft("");
  const [source, setSource] = createSignal(workflowSource() || ""),
    [importing, setImporting] = createSignal(workflowSource() != null),
    [reading, setReading] = createSignal(false),
    [problem, setProblem] = createSignal("");
  const originalSession = sid(),
    originalProject = pid();
  const [saving, setSaving] = createSignal(false),
    [naming, setNaming] = createSignal(false),
    [templateName, setTemplateName] = createSignal(""),
    [scope, setScope] = createSignal(originalProject);
  const templates = () =>
    cfg.extensions.filter(
      (e) =>
        e.kind === "flow" &&
        e.enabled &&
        (!e.project || e.project === originalProject),
    );
  async function saveTemplate() {
    const name = templateName().trim();
    if (
      !ready() ||
      saving() ||
      !name ||
      closed ||
      sid() !== originalSession ||
      pid() !== originalProject
    )
      return;
    const extension = {
      id: uuid(),
      name,
      kind: "flow",
      enabled: true,
      project: scope(),
      body: JSON.stringify(definition(), null, 2),
    };
    setSaving(true);
    try {
      await save(() => ({ extensions: [...cfg.extensions, extension] }));
      if (!closed) {
        setNaming(false);
        setTemplateName("");
        notify(`已保存。用 /check :${name} 预览，/run :${name} 执行`);
      }
    } finally {
      setSaving(false);
    }
  }
  let closed = false;
  setWorkflowSource(undefined);
  onCleanup(() => {
    closed = true;
  });
  async function inspect() {
    const raw = source();
    if (reading() || !raw.trim()) return;
    setReading(true);
    setProblem("");
    try {
      const tasks = await api<Definition[]>("workflow_preview", {
        project: originalProject,
        model: model(),
        source: raw,
      });
      if (
        closed ||
        raw !== source() ||
        originalSession !== sid() ||
        originalProject !== pid()
      )
        return;
      setRows(
        tasks.map(({ role, prompt, scope, after }) => ({
          role,
          prompt,
          scope: scope || "",
          automatic: false,
          selected: after,
          dependency:
            after.length > 1 ? "pick" : after.length ? String(after[0]) : "",
        })),
      );
      setMode(
        tasks.length > 1 && tasks.every((task) => !task.after.length)
          ? "parallel"
          : "auto",
      );
      setImporting(false);
    } catch (e) {
      if (!closed) setProblem(String(e));
    } finally {
      setReading(false);
    }
  }
  onMount(() => {
    if (cfg.delegates && source()) void inspect();
  });
  const [enabling, setEnabling] = createSignal(false);
  const [mode, setMode] = createSignal<"parallel" | "serial" | "auto">("auto");
  function dependencyFor(i: number, role: string) {
    if (!i || mode() === "parallel") return "";
    // Only the legacy automatic layout turns summaries into a fan-in. Explicit
    // serial mode always waits for exactly the previous step, regardless of role.
    if (mode() === "auto" && role === "summary" && i > 1) return "all";
    return String(i - 1);
  }
  function arrange(independent: boolean) {
    setMode(independent ? "parallel" : "serial");
    setRows(
      rows.map((r, i) => ({
        ...r,
        automatic: true,
        dependency: dependencyFor(i, r.role),
        selected: [],
      })),
    );
  }
  const layout = () =>
    rows.length === 1
      ? mode() === "parallel"
        ? "parallel"
        : "serial"
      : rows.every((r) => !r.dependency)
        ? "parallel"
        : rows.every((r, i) => !i || r.dependency === String(i - 1))
          ? "serial"
          : "custom";
  const queued = () => current()?.running || current()?.pending || live.phase;
  const ready = () =>
    !!selected() &&
    !sending() &&
    !edit() &&
    rows.every(
      (t) =>
        t.prompt.trim() && (t.dependency !== "pick" || t.selected.length > 0),
    );
  function definition() {
    return rows.map(({ role, prompt, scope, dependency: d, selected }, i) => ({
      role,
      prompt,
      ...(scope.trim() ? { scope: scope.trim() } : {}),
      after:
        d === "all"
          ? Array.from({ length: i }, (_, n) => n)
          : d === "pick"
            ? [...selected].sort((a, b) => a - b)
            : d === ""
              ? []
              : [+d],
    }));
  }
  function launch() {
    if (!ready() || originalProject !== pid() || originalSession !== sid())
      return;
    attempt(send(false, "/workflow " + JSON.stringify(definition())));
  }
  function remove(i: number) {
    const next = rows
      .filter((_, n) => n !== i)
      .map((r, n) => {
        const d = r.dependency;
        const selected = r.selected
          .filter((x) => x !== i)
          .map((x) => (x > i ? x - 1 : x));
        const dependency =
          n === 0
            ? ""
            : r.automatic
              ? dependencyFor(n, r.role)
              : d === String(i)
                ? ""
                : d === "pick" && n === 1
                  ? selected.length
                    ? "0"
                    : ""
                  : d === "all" && n === 1
                    ? "0"
                    : d !== "" && +d > i
                      ? String(+d - 1)
                      : d;
        return { ...r, dependency, selected };
      });
    setRows(next);
  }
  return (
    <>
      <div class="flow-heading">
        <span>
          <Workflow />
        </span>
        <h2>{tr("工作流")}</h2>
      </div>
      <Show
        when={cfg.delegates}
        fallback={
          <>
            <p>
              按步骤安排任务，独立的步骤可并行运行。默认使用当前模型，单独配置过的角色会使用对应供应商。
            </p>
            <div class="row wrap">
              <button class="pill" onClick={p.configure}>
                配置角色
              </button>
              <span class="spacer" />
              <button
                class="primary pill"
                disabled={enabling()}
                onClick={() => {
                  setEnabling(true);
                  attempt(
                    save({ delegates: true }).finally(() => setEnabling(false)),
                  );
                }}
              >
                {tr("启用子智能体与工作流")}
              </button>
            </div>
          </>
        }
      >
        <div class="flow-context row workflow-schedule">
          <Folder />
          <span class="ellipsis">{project()?.name || "独立会话"}</span>
          <span>·</span>
          {permissions[permission()]}
          <span class="spacer" />
          <Show when={!importing()}>
            <div class="workflow-modes" role="group" aria-label="步骤执行方式">
              <button
                aria-pressed={layout() === "serial"}
                title="每一步等待上一步完成"
                onClick={() => arrange(false)}
              >
                串行
              </button>
              <button
                aria-pressed={layout() === "parallel"}
                title="清除依赖，独立步骤同时执行"
                onClick={() => arrange(true)}
              >
                并行
              </button>
            </div>
            <span>
              {layout() === "custom"
                ? "按依赖执行"
                : layout() === "parallel"
                  ? "最多并行 " + (cfg.child_limit || 1) + " 步"
                  : "依次执行"}
            </span>
          </Show>
        </div>
        <div class="row flow-tabs">
          <button
            classList={{ active: !importing() }}
            disabled={reading()}
            onClick={() => setImporting(false)}
          >
            编排步骤
          </button>
          <button
            classList={{ active: importing() }}
            onClick={() => setImporting(true)}
          >
            粘贴或从项目加载
          </button>
          <span class="spacer" />
          <Show when={!importing()}>
            <button
              disabled={!ready() || saving()}
              aria-expanded={naming()}
              onClick={() => setNaming(!naming())}
            >
              另存为模板
            </button>
            <button
              disabled={!ready()}
              onClick={() =>
                attempt(copyText("/run " + JSON.stringify(definition())))
              }
            >
              复制运行命令
            </button>
          </Show>
        </div>
        <Show when={naming() && !importing()}>
          <div class="flow-save">
            <input
              aria-label="工作流模板名称"
              value={templateName()}
              maxLength={64}
              placeholder="名称，如 周报"
              onInput={(e) => setTemplateName(e.currentTarget.value)}
            />
            <select
              aria-label="工作流模板范围"
              value={scope()}
              onChange={(e) => setScope(e.currentTarget.value)}
            >
              <Show when={originalProject}>
                <option selected={!!originalProject} value={originalProject}>
                  当前项目
                </option>
              </Show>
              <option value="">全局</option>
            </select>
            <button
              class="primary pill"
              disabled={!ready() || saving() || !templateName().trim()}
              onClick={() => attempt(saveTemplate())}
            >
              保存并启用
            </button>
            <small>
              只保存步骤，不执行。正文可用 {"{{input}}"} 接收参数。在设置 →
              工作流模板中管理。
            </small>
          </div>
        </Show>
        <Show
          when={!importing()}
          fallback={
            <div class="flow-list flow-import">
              <p>
                粘贴 /run 命令、JSON
                或每行一项的任务，也可输入项目相对路径。未指定依赖时依次执行。目录按文件名加载
                .flow.json 和 .flow.md。预览不会执行任务。
              </p>
              <Show when={templates().length}>
                <select
                  aria-label="选择工作流模板"
                  disabled={reading()}
                  onChange={(e) => {
                    const entry = templates().find(
                      (t) => t.id === e.currentTarget.value,
                    );
                    if (entry) {
                      setSource(`:${entry.name} `);
                      setProblem("");
                    }
                    e.currentTarget.value = "";
                  }}
                >
                  <option value="">选择已启用模板，按需追加参数…</option>
                  <For each={templates()}>
                    {(t) => (
                      <option value={t.id}>
                        {t.name} · {t.project ? "当前项目" : "全局"}
                      </option>
                    )}
                  </For>
                </select>
              </Show>
              <textarea
                aria-label="工作流内容或路径"
                rows={7}
                spellcheck={false}
                placeholder={
                  "explore: 梳理接口\ncoder[src]: 实现修改\nreviewer: 验证结果"
                }
                value={source()}
                onInput={(e) => setSource(e.currentTarget.value)}
              />
              <Show when={problem()}>
                <div role="alert" class="danger">
                  {problem()}
                </div>
              </Show>
              <div class="row wrap">
                <button
                  class="pill"
                  onClick={() =>
                    setSource(
                      "explore: 梳理项目入口和风险\ncoder: 根据上一步结果落实修改\nreviewer: 核对变更与回归测试",
                    )
                  }
                >
                  填入示例
                </button>
                <button
                  class="pill"
                  onClick={() =>
                    setSource(
                      JSON.stringify(
                        [
                          {
                            role: "research",
                            prompt:
                              "场地调研：根据已知资料比较场地容量和可用时间",
                            after: [],
                          },
                          {
                            role: "analyst",
                            prompt:
                              "财务统筹：核算场租与物料预算，标出待确认价格",
                            after: [],
                          },
                          {
                            role: "planner",
                            prompt:
                              "活动主理人：根据前两项的结果制定流程和备选方案",
                            after: [0, 1],
                          },
                          {
                            role: "summary",
                            prompt: "独立复核后交付一份可执行的活动安排",
                            after: [0, 1, 2],
                          },
                        ],
                        null,
                        2,
                      ),
                    )
                  }
                >
                  活动筹备示例
                </button>
                <span class="spacer" />
                <button
                  class="primary pill"
                  disabled={!source().trim() || reading()}
                  onClick={inspect}
                >
                  {reading() ? "正在检查…" : "加载并预览"}
                </button>
              </div>
            </div>
          }
        >
          <div class="flow-list">
            <For each={rows}>
              {(r, i) => (
                <section class="workflow-row">
                  <div class="row flow-fields">
                    <strong>步骤 {i() + 1}</strong>
                    <select
                      aria-label={`步骤 ${i() + 1} 角色`}
                      value={r.role}
                      onChange={(e) => {
                        const role = e.currentTarget.value;
                        setRows(i(), "role", role);
                        if (r.automatic && i() > 0)
                          setRows(i(), "dependency", dependencyFor(i(), role));
                      }}
                    >
                      <For each={Object.keys(roles)}>
                        {(k) => (
                          <option selected={r.role === k} value={k}>
                            {roles[k]}
                          </option>
                        )}
                      </For>
                    </select>
                    <Show when={i() > 0}>
                      <select
                        aria-label={`步骤 ${i() + 1} 依赖`}
                        value={r.dependency}
                        onChange={(e) =>
                          setRows(i(), {
                            dependency: e.currentTarget.value,
                            automatic: false,
                          })
                        }
                      >
                        <option value="" selected={!r.dependency}>
                          独立执行
                        </option>
                        <For each={Array.from({ length: i() }, (_, n) => n)}>
                          {(n) => (
                            <option
                              value={n}
                              selected={r.dependency === String(n)}
                            >
                              依赖步骤 {n + 1}
                            </option>
                          )}
                        </For>
                        <Show when={i() > 1}>
                          <option value="all" selected={r.dependency === "all"}>
                            依赖之前所有步骤
                          </option>
                          <option
                            value="pick"
                            selected={r.dependency === "pick"}
                          >
                            选择多个依赖…
                          </option>
                        </Show>
                      </select>
                    </Show>
                    <span class="spacer" />
                    <Show when={rows.length > 1}>
                      <button
                        title="删除步骤"
                        aria-label={`删除步骤 ${i() + 1}`}
                        onClick={() => remove(i())}
                      >
                        <Trash2 />
                      </button>
                    </Show>
                  </div>
                  <Show when={r.dependency === "pick"}>
                    <div class="flow-deps">
                      等待完成
                      <For each={Array.from({ length: i() }, (_, n) => n)}>
                        {(n) => (
                          <button
                            aria-pressed={r.selected.includes(n)}
                            onClick={() =>
                              setRows(
                                i(),
                                "selected",
                                r.selected.includes(n)
                                  ? r.selected.filter((x) => x !== n)
                                  : [...r.selected, n],
                              )
                            }
                          >
                            步骤 {n + 1}
                          </button>
                        )}
                      </For>
                    </div>
                  </Show>
                  <Show when={project()}>
                    <input
                      aria-label={`步骤 ${i() + 1} 模块`}
                      placeholder="负责的文件或目录（可选，如 src；限定后不开放 Shell）"
                      value={r.scope}
                      onInput={(e) =>
                        setRows(i(), "scope", e.currentTarget.value)
                      }
                    />
                  </Show>
                  <StepPrompt
                    index={i()}
                    value={r.prompt}
                    input={(value) => setRows(i(), "prompt", value)}
                  />
                </section>
              )}
            </For>
          </div>
          <div class="row flow-bottom wrap">
            <button
              class="pill"
              disabled={rows.length >= 12}
              onClick={() => {
                setRows(rows.length, {
                  ...step(),
                  dependency: dependencyFor(rows.length, "general"),
                });
                queueMicrotask(() =>
                  document
                    .querySelector<HTMLTextAreaElement>(
                      ".workflow-row:last-child textarea",
                    )
                    ?.focus(),
                );
              }}
            >
              <Plus />
              添加步骤
            </button>
            <small class="spacer">
              {edit()
                ? "请先结束队列编辑"
                : !selected()
                  ? "尚未选择模型"
                  : `${rows.length} / 12`}
            </small>
            <button class="primary pill" disabled={!ready()} onClick={launch}>
              <Play />
              {sending() ? "提交中…" : queued() ? "加入队列" : "运行工作流"}
            </button>
          </div>
        </Show>
      </Show>
    </>
  );
}
