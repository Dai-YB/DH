import { createSignal, For, onMount, Show } from "solid-js";
import { ask } from "./Confirm";
import {
  api,
  attempt,
  cfg,
  current,
  edit,
  live,
  notify,
  permission,
  roles,
  sending,
  setPopup,
  sid,
} from "./state";
import type { Todo } from "./state";

type Record = Pick<Todo, "role" | "status" | "title"> & {
  origin: string;
  attempt: string;
  idx: number;
  reason?: string;
  model: string;
  receipts: string;
  ready: boolean;
  permission: string;
  files_only: boolean;
  sandbox: boolean;
};
const states: Partial<{ [K in Todo["status"]]: string }> = {
  failed: "失败",
  cancelled: "已取消",
  interrupted: "中断",
  skipped: "未执行",
};
export function Recovery() {
  const source = sid();
  const [items, setItems] = createSignal<Record[]>([]),
    [loading, setLoading] = createSignal(true),
    [busy, setBusy] = createSignal(false);
  onMount(() =>
    attempt(
      api<Record[]>("child_runs", { sid: source })
        .then(setItems)
        .finally(() => setLoading(false)),
    ),
  );
  async function resume(item: Record) {
    if (source !== sid() || busy()) return;
    if (
      current()?.pending ||
      current()?.running ||
      live.phase ||
      edit() ||
      sending()
    )
      return notify("请先结束当前任务并处理队列");
    const actor = cfg.models.find((m) => m.id === item.model);
    if (!actor) return notify("原模型已移除，请检查调度设置");
    const access = permission();
    const read =
      access === "read" ||
      item.permission === "read" ||
      ["explore", "summary", "reviewer"].includes(item.role);
    const mode =
      cfg.prefs.files_only || item.files_only
        ? "仅项目文件"
        : cfg.prefs.sandbox || item.sandbox
          ? "系统沙箱"
          : "常规工具";
    if (
      !(await ask(
        `恢复第 ${item.idx} 项？`,
        `${item.title}\n${actor.name}/${actor.model} · ${read ? "只读" : "按需确认"} · ${mode}\n仅请求此子任务，附带已有依赖结果和操作记录。请先核对未确认的改动。不会自动重跑其他步骤。`,
        "恢复此项",
      ))
    )
      return;
    if (source !== sid() || access !== permission()) return;
    setBusy(true);
    try {
      await api("resume_child", {
        sid: source,
        origin: item.origin,
        attempt: item.attempt,
        idx: item.idx,
        model: item.model,
        permission: access,
      });
      if (sid() === source) setPopup("");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <h2>恢复子任务</h2>
      <p>
        当前聊天最近 100
        个未完成步骤。每次只恢复一项，不继承完全访问，不自动重放命令。
      </p>
      <div class="recover-list">
        <For
          each={items()}
          fallback={<p>{loading() ? "读取中…" : "没有可恢复的子任务"}</p>}
        >
          {(item) => (
            <section>
              <div class="row">
                <small class="muted spacer" title={item.origin}>
                  {item.origin.slice(0, 8)} · 第 {item.idx} 项 ·{" "}
                  {roles[item.role]} · {states[item.status]}
                </small>
                <button
                  class="pill"
                  disabled={busy() || !item.ready}
                  onClick={() => attempt(resume(item))}
                >
                  {item.ready ? "恢复此项" : "等待前置步骤"}
                </button>
              </div>
              <div>{item.title}</div>
              <Show when={item.reason}>
                <small class="danger">{item.reason}</small>
              </Show>
              <Show when={item.receipts}>
                <details>
                  <summary>已记录的操作</summary>
                  <pre class="plain">{item.receipts}</pre>
                </details>
              </Show>
            </section>
          )}
        </For>
      </div>
    </>
  );
}
