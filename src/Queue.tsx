import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import {
  ArrowUp,
  CornerDownRight,
  ListEnd,
  MessageCirclePlus,
  Pencil,
  Play,
  Trash2,
  X,
} from "lucide-solid";
import { ActionMenu } from "./ActionMenu";
import { ask } from "./Confirm";
import { Markdown } from "./Markdown";
import { resolveV4QueueReorderAnchor } from "./upstream/zcode/queue";
import {
  api,
  attempt,
  cfg,
  current,
  edit,
  index,
  live,
  navigate,
  notify,
  page,
  permissions,
  queue,
  queuePending,
  refresh,
  savePreferences,
  sending,
  sid,
  type Item,
  type QueueItem,
} from "./state";
import "./queue.css";

async function toggleDelivery() {
  const direct = cfg.prefs.delivery === "now";
  if (
    !direct &&
    !(await ask(
      "关闭排队？",
      "之后直接发送消息会中断当前回复。已排队的消息保留，仍会按顺序执行。",
      "关闭排队",
    ))
  )
    return;
  await savePreferences({ delivery: direct ? "queue" : "now" });
  notify(direct ? "已开启排队" : "已改为直接发送");
}

export function Queue(props: {
  preview: (body: string, preview: boolean) => string;
}) {
  let dragged = "";
  const [side, setSide] = createSignal<QueueItem>();
  const locked = () => queuePending() || !!edit() || sending();
  const paused = () => current()?.paused;
  return (
    <>
      <Show when={page.queue.length}>
        <div class="queue message-queue" aria-label="排队消息">
          <For each={page.queue}>
            {(q, i) => (
              <div
                class="row queued"
                draggable={q.status === "queued" && !locked()}
                onDragStart={(e) => {
                  dragged = q.id;
                  e.dataTransfer?.setData("text/plain", q.id);
                }}
                onDragEnd={() => (dragged = "")}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (locked()) return;
                  const anchor = resolveV4QueueReorderAnchor(
                    page.queue.map((x) => ({ queueItemId: x.id })),
                    dragged,
                    q.id,
                  );
                  if (anchor)
                    attempt(
                      queue("move", anchor.queueItemId, {
                        before: anchor.beforeQueueItemId,
                      }),
                    );
                  dragged = "";
                }}
              >
                <button
                  title={paused() ? "恢复队列" : "暂停队列"}
                  disabled={locked()}
                  onClick={() => attempt(queue(paused() ? "resume" : "pause"))}
                >
                  {paused() ? <Play /> : <ListEnd />}
                </button>
                <span
                  class="ellipsis spacer"
                  title={
                    q.body +
                    "\n" +
                    permissions[q.permission] +
                    " · " +
                    (cfg.models.find((m) => m.id === q.model)?.model || q.model)
                  }
                >
                  {q.status === "held"
                    ? "编辑中 · "
                    : paused()
                      ? "已暂停 · "
                      : ""}
                  {props.preview(q.body, true)}
                </span>
                <Show
                  when={q.status !== "held"}
                  fallback={
                    <button
                      disabled={queuePending() || sending()}
                      onClick={() => attempt(queue("release", q.id))}
                    >
                      {edit() === q.id ? "取消编辑" : "恢复排队"}
                    </button>
                  }
                >
                  <button
                    class="queue-guide"
                    title="移到队首，在当前任务结束后优先执行"
                    disabled={locked()}
                    onClick={() =>
                      attempt(
                        queue("first", q.id).then(() =>
                          notify(
                            paused()
                              ? "已移至队首，恢复排队后执行"
                              : "已设为下一条任务",
                          ),
                        ),
                      )
                    }
                  >
                    <CornerDownRight />
                    引导
                  </button>
                  <button
                    title="删除排队消息"
                    aria-label="删除排队消息"
                    disabled={locked()}
                    onClick={() => attempt(queue("remove", q.id))}
                  >
                    <Trash2 />
                  </button>
                  <ActionMenu label="更多排队操作" disabled={locked()}>
                    <button onClick={() => attempt(queue("hold", q.id))}>
                      <Pencil />
                      编辑消息
                    </button>
                    <button onClick={() => setSide(q)}>
                      <MessageCirclePlus />
                      在侧边聊天中打开
                    </button>
                    <button
                      disabled={i() === 0}
                      onClick={() =>
                        attempt(
                          queue("move", q.id, {
                            before: page.queue[i() - 1].id,
                          }),
                        )
                      }
                    >
                      <ArrowUp />
                      上移
                    </button>
                    <button onClick={() => attempt(toggleDelivery())}>
                      <ListEnd />
                      {cfg.prefs.delivery === "now" ? "开启排队" : "关闭排队"}
                    </button>
                  </ActionMenu>
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show keyed when={side()}>
        {(item) => <SideChat item={item} close={() => setSide(undefined)} />}
      </Show>
    </>
  );
}

// Hold the original row until the user confirms a move, never resubmit its preview.
function SideChat(props: { item: QueueItem; close: () => void }) {
  const source = sid(),
    id = props.item.id;
  const [body, setBody] = createSignal("");
  const [target, setTarget] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [answer, setAnswer] = createSignal("");
  const [phase, setPhase] = createSignal("");
  const [failure, setFailure] = createSignal("");
  let dialog!: HTMLDialogElement;
  let disposed = false,
    held = false,
    timer = 0,
    offset = 0,
    revision = 0;
  const release = () => api("queue", { sid: source, id, op: "release" });
  onMount(() => {
    dialog.showModal();
    attempt(
      api<string>("queue", { sid: source, id, op: "hold" })
        .then((value) => {
          if (disposed) return attempt(release());
          held = true;
          setBody(value);
        })
        .catch((error) => {
          props.close();
          notify(error);
        }),
    );
  });
  onCleanup(() => {
    disposed = true;
    clearTimeout(timer);
    if (held && !busy()) attempt(release());
    dialog.close();
  });
  async function move() {
    if (!held || busy()) return;
    setBusy(true);
    try {
      const newId = await api<string>("queue", { sid: source, id, op: "side" });
      held = false;
      setTarget(newId);
      attempt(refresh());
      if (!disposed) attempt(preview());
    } catch (error) {
      if (disposed) attempt(release());
      else setFailure(String(error));
    } finally {
      setBusy(false);
    }
  }
  // Secondary previews must never replace the main thread's subscription.
  async function preview() {
    if (disposed) return;
    const delta = await api<{
      from: number;
      size: number;
      revision: number;
      phase: string;
      part: string;
    } | null>("delta", { sid: target(), offset, revision });
    if (disposed) return;
    if (delta) {
      offset = delta.size;
      revision = delta.revision;
      setPhase(delta.phase);
      if (delta.part || !delta.from)
        setAnswer((prev) => (delta.from ? prev : "") + delta.part);
      timer = window.setTimeout(() => attempt(preview()), 400);
    } else {
      const result = await api<{ items: Item[] }>("page", { sid: target() });
      const last = result.items.at(-1);
      setPhase("");
      if (last?.kind === "assistant") setAnswer(last.body);
      else setFailure(last?.body || "打开完整聊天查看任务状态");
    }
  }
  async function open() {
    await refresh();
    const chat = index.sessions.find((s) => s.id === target());
    if (!chat) return setFailure("找不到此聊天");
    props.close();
    await navigate(chat);
  }
  return (
    <dialog
      ref={dialog}
      class="queue-side"
      aria-label="侧边聊天"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy()) props.close();
      }}
    >
      <div class="row">
        <strong class="spacer">侧边聊天</strong>
        <button
          disabled={busy()}
          aria-label="关闭侧边聊天"
          onClick={props.close}
        >
          <X />
        </button>
      </div>
      <div class="side-body">
        <p class="plain">{body()}</p>
        <Show when={!target()}>
          <p class="muted">
            在同一项目中新建独立聊天，沿用原模型和权限。发送后移出原队列。
          </p>
        </Show>
        <Show when={phase()}>
          <p class="muted">
            {live.waiting?.includes(target())
              ? "请打开完整聊天处理授权"
              : phase()}
          </p>
        </Show>
        <Show when={answer()}>
          <Markdown text={answer()} clipped={!!phase()} />
        </Show>
        <Show when={failure()}>
          <p role="alert">{failure()}</p>
        </Show>
      </div>
      <div class="row">
        <span class="spacer" />
        <Show
          when={target()}
          fallback={
            <>
              <button disabled={busy()} onClick={props.close}>
                取消
              </button>
              <button
                class="primary pill"
                disabled={busy() || !body()}
                onClick={() => attempt(move())}
              >
                在侧边聊天中发送
              </button>
            </>
          }
        >
          <button class="primary pill" onClick={() => attempt(open())}>
            打开完整聊天
          </button>
        </Show>
      </div>
    </dialog>
  );
}
