import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Show,
  onCleanup,
} from "solid-js";
import {
  Circle,
  CircleCheck,
  CircleDashed,
  CircleX,
  ListChecks,
  LoaderCircle,
  GitBranch,
  CircleStop,
} from "lucide-solid";
import { ask } from "./Confirm";
import {
  api,
  attempt,
  navigate,
  notify,
  page,
  popup,
  roles,
  setPopup,
  sid,
  type Todo,
} from "./state";

export async function stop(t: Todo) {
  const request = { sid: sid(), job: t.job, idx: t.id };
  if (
    await ask(
      `停止第 ${t.id} 项？`,
      `${t.title}\n依赖此项的步骤将跳过，其他任务继续。已经执行的操作不会撤销。`,
      "停止子任务",
      true,
    )
  ) {
    await api("stop_child", request);
  }
}

export const labels: Record<Todo["status"], string> = {
  pending: "等待",
  running: "进行中",
  done: "已完成",
  failed: "失败",
  skipped: "未执行",
  cancelled: "已取消",
  interrupted: "已中断",
};
type Receipt = {
  prompt: string;
  receipts: string;
  output?: string;
  reason?: string;
  messages: { from: number; to: number; text: string }[];
};
function Member(p: { item: Todo }) {
  const [data, setData] = createSignal<Receipt>(),
    [text, setText] = createSignal(""),
    [busy, setBusy] = createSignal(false);
  const active = () => ["pending", "running"].includes(p.item.status);
  let revision = 0;
  const request = () => ({ sid: sid(), job: p.item.job, idx: p.item.id });
  const load = async () => {
    const current = ++revision;
    const details = await api<Receipt>("member_details", request());
    if (current === revision) setData(details);
  };
  const deliver = async () => {
    const message = text().trim();
    if (!message || busy()) return;
    setBusy(true);
    try {
      await api("member_brief", { ...request(), message });
      setText("");
      notify("已投递，成员将在下次请求时处理");
      await load();
    } finally {
      setBusy(false);
    }
  };
  onCleanup(() => revision++);
  return (
    <>
      <button
        class="todo-tree"
        aria-expanded={!!data()}
        onClick={() => {
          if (data()) {
            revision++;
            setData(undefined);
          } else attempt(load());
        }}
      >
        {data() ? "收起交接" : "查看交接"}
      </button>
      <Show when={data()}>
        {(d) => (
          <div class="member-receipt">
            <details>
              <summary>任务说明</summary>
              <pre>{d().prompt}</pre>
            </details>
            <For each={d().messages}>
              {(m) => (
                <p>
                  <b>
                    {m.from ? `#${m.from}` : "你"} →{" "}
                    {m.to ? `#${m.to}` : "全员"}
                  </b>{" "}
                  {m.text}
                </p>
              )}
            </For>
            <Show when={d().receipts}>
              <pre>{d().receipts}</pre>
            </Show>
            <Show when={d().output || d().reason}>
              <b>交付摘要</b>
              <pre>{d().output || d().reason}</pre>
            </Show>
            <Show when={active()}>
              <textarea
                rows={2}
                aria-label={`补充给成员 ${p.item.id}`}
                placeholder="补充要求，不中断当前请求"
                disabled={busy()}
                value={text()}
                onInput={(e) => setText(e.currentTarget.value)}
              />
              <button
                class="pill"
                disabled={busy() || !text().trim()}
                onClick={() => attempt(deliver())}
              >
                发送给 #{p.item.id}
              </button>
            </Show>
            <button class="todo-tree" onClick={() => attempt(load())}>
              刷新交接
            </button>
          </div>
        )}
      </Show>
    </>
  );
}
export function TodoButton() {
  const rows = () => page.todos || [];
  const counts = createMemo(() => {
    const done = rows().filter((r) => r.status === "done").length;
    const state =
      done === rows().length
        ? "done"
        : rows().some((r) => r.status === "running")
          ? "running"
          : rows().some((r) => r.status === "failed")
            ? "failed"
            : rows().find((r) => r.status !== "done")?.status || "pending";
    return { done, state };
  });
  const title = () =>
    `${labels[counts().state]} ${counts().done}/${rows().length}`;
  const opened = () => popup() === "todos";
  const close = () => {
    if (opened()) setPopup("");
  };
  createEffect(() => {
    if (!rows().length) close();
  });
  onCleanup(close);
  return (
    <Show when={rows().length}>
      <div class="todo-anchor">
        <button
          class="todo-badge"
          title="查看本轮任务清单"
          aria-expanded={opened()}
          aria-label={"任务清单 · " + title()}
          onClick={() => (opened() ? close() : setPopup("todos"))}
        >
          <Show when={counts().state === "done"} fallback={<ListChecks />}>
            <CircleCheck class="todo-check" />
          </Show>
          {title()}
        </button>
        <Show when={opened()}>
          <div
            class="todo-sheet popover"
            role="region"
            aria-label="本轮任务清单"
          >
            <For each={rows()}>
              {(t) => (
                <div
                  class="todo-item"
                  data-status={t.status}
                  title={[
                    t.planned ? "模型计划" : `第 ${t.id} 项`,
                    roles[t.role],
                    labels[t.status],
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                >
                  {t.status === "done" ? (
                    <CircleCheck class="todo-check" />
                  ) : t.status === "running" ? (
                    <LoaderCircle class="todo-spin" />
                  ) : t.status === "failed" ? (
                    <CircleX />
                  ) : t.status === "pending" ? (
                    <Circle />
                  ) : (
                    <CircleDashed />
                  )}
                  <div>
                    <span>{t.title}</span>
                    <Show when={t.planned || t.role || t.status !== "done"}>
                      <small>
                        {[
                          t.planned
                            ? "模型计划"
                            : t.role
                              ? `${t.id} · ${roles[t.role] || t.role}`
                              : "",
                          t.after.length ? "依赖 " + t.after.join("、") : "",
                          labels[t.status],
                          t.messages ? `收到 ${t.messages} 条消息` : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </small>
                    </Show>
                    <Show when={t.role && !t.planned}>
                      <Member item={t} />
                    </Show>
                    <Show when={t.tree}>
                      {(tree) => (
                        <button
                          class="todo-tree"
                          title="在 Git 面板检查此工作树，改动尚未合并"
                          onClick={() =>
                            attempt(navigate(undefined, tree(), "git"))
                          }
                        >
                          <GitBranch />
                          {t.branch}
                        </button>
                      )}
                    </Show>
                  </div>
                  <Show
                    when={
                      t.role &&
                      (t.status === "running" || t.status === "pending")
                    }
                  >
                    <button
                      class="todo-stop"
                      aria-label={`停止第 ${t.id} 项`}
                      title="仅停止此项"
                      onClick={() => attempt(stop(t))}
                    >
                      <CircleStop />
                    </button>
                  </Show>
                </div>
              )}
            </For>
            <Show
              when={rows().some(
                (t) =>
                  t.role &&
                  ["failed", "skipped", "cancelled", "interrupted"].includes(
                    t.status,
                  ),
              )}
            >
              <button class="pill" onClick={() => setPopup("recover")}>
                恢复子任务
              </button>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  );
}
