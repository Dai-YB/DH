import { tr } from "./locale";
import { onMount, Show } from "solid-js";
import {
  Archive,
  Files,
  FileClock,
  Hash,
  MessageSquareQuote,
  Copy,
  Folder,
  GitFork,
  Layers,
  Mail,
  PenLine,
  Pin,
  PinOff,
  Trash2,
} from "lucide-solid";
import {
  api,
  attempt,
  branch,
  compactSession,
  copyText,
  index,
  live,
  sessionAction,
  setPopup,
  sid,
  type Session,
} from "./state";

import { copyHistory, showReference } from "./References";

export function SessionMenu(p: { session: Session; anchor: DOMRect }) {
  let menu!: HTMLDivElement;
  const s = p.session;
  const project = () => index.projects.find((item) => item.id === s.project);
  const busy = () =>
    Boolean(s.running || s.pending || (sid() === s.id && live.phase));
  function run(action: () => Promise<unknown>) {
    const promise = action();
    setPopup("");
    attempt(promise);
  }
  onMount(() => {
    const a = p.anchor;
    menu.style.left =
      Math.max(8, Math.min(a.left, window.innerWidth - menu.offsetWidth - 10)) +
      "px";
    menu.style.top =
      Math.max(
        8,
        Math.min(a.bottom + 4, window.innerHeight - menu.offsetHeight - 10),
      ) + "px";
    menu.querySelector("button")?.focus({ preventScroll: true });
  });
  return (
    <>
      <div class="dismiss" onClick={() => setPopup("")} />
      <div
        class="popover session-actions"
        aria-label={tr("聊天选项")}
        ref={menu}
      >
        <button
          onClick={() =>
            run(() => sessionAction(s, "pin", { value: !s.pinned }))
          }
        >
          {s.pinned ? (
            <>
              <PinOff />
              {tr("取消置顶")}
            </>
          ) : (
            <>
              <Pin />
              {tr("置顶聊天")}
            </>
          )}
        </button>
        <button onClick={() => setPopup("rename")}>
          <PenLine />
          {tr("重命名")}
        </button>
        <button
          onClick={() =>
            run(() => sessionAction(s, "unread", { value: !s.unread }))
          }
        >
          <Mail />
          {s.unread ? "标为已读" : "标为未读"}
        </button>
        <button disabled={busy()} onClick={() => run(() => branch(s))}>
          <GitFork />
          {tr("创建分支")}
        </button>
        <hr />
        <button
          disabled={busy()}
          title="使用会话模型生成摘要，消耗额外 Token"
          onClick={() => run(() => compactSession(s.id))}
        >
          <Layers />
          {tr("压缩上下文")}
        </button>
        <button onClick={() => run(() => copyText(s.id))}>
          <Copy />
          {tr("复制会话 ID")}
        </button>
        <button onClick={() => run(() => copyHistory({ sid: s.id }))}>
          <Files />
          {tr("复制会话内容")}
        </button>
        <button
          title="运行中或最近一次已开始的任务"
          onClick={() =>
            run(() =>
              s.job
                ? copyText(s.job)
                : api<string>("latest_job", { sid: s.id }).then(copyText),
            )
          }
        >
          <Hash />
          {tr("复制任务 ID")}
        </button>
        <button
          title="运行中或最近一次已开始的任务"
          onClick={() =>
            run(() =>
              copyHistory(
                s.job ? { sid: s.id, job: s.job } : { sid: s.id, latest: true },
              ),
            )
          }
        >
          <FileClock />
          {tr("复制任务日志")}
        </button>
        <button onClick={() => showReference({ sid: s.id })}>
          <MessageSquareQuote />
          {tr("引用会话")}
        </button>
        <Show when={project()}>
          {(item) => (
            <button onClick={() => run(() => copyText(item().path))}>
              <Folder />
              {tr("复制工作区路径")}
            </button>
          )}
        </Show>
        <hr />
        <button
          disabled={busy()}
          onClick={() => run(() => sessionAction(s, "archive"))}
        >
          <Archive />
          {tr("归档聊天")}
        </button>
        <button
          class="delete-action"
          disabled={busy()}
          title={busy() ? "请先停止任务并处理队列" : "删除聊天及历史消息"}
          onClick={() => run(() => sessionAction(s, "delete"))}
        >
          <Trash2 /> {tr("删除聊天")}
        </button>
      </div>
    </>
  );
}
