import { createSignal, For, Show } from "solid-js";
import { GitBranchPlus, GitFork } from "lucide-solid";
import { ask } from "./Confirm";
import {
  api,
  attempt,
  index,
  navigate,
  notify,
  pid,
  project,
  refresh,
  sid,
  type Project,
} from "./state";

export function WorktreeActions() {
  const [busy, setBusy] = createSignal(false);
  const linked = () => index.projects.filter((p) => p.source === pid());
  async function change(remove: boolean) {
    const item = project(),
      source = sid();
    if (!item || busy()) return;
    if (
      !(await (remove
        ? ask(
            "移除独立工作树？",
            `移除 ${item.branch} 的干净检出目录并清除该工作树的项目记忆。保留分支和聊天；有未提交或忽略的文件时不会移除。`,
            "移除目录",
            true,
          )
        : ask(
            "创建独立工作树？",
            `基于「${item.name}」当前提交创建本地 dh/ 分支和独立目录。不复制未提交的修改，不会自动合并或推送。`,
            "创建并打开",
          )))
    )
      return;
    if (item.id !== pid() || source !== sid()) return;
    setBusy(true);
    try {
      const result = await api<Project>(
        remove ? "worktree_remove" : "worktree_add",
        { project: item.id, branch: item.branch },
      );
      await refresh();
      if (pid() === item.id && (remove || source === sid()))
        await navigate(undefined, remove ? result.source! : result.id, "git");
      notify(
        remove
          ? `已移除目录，保留分支 ${result.branch}`
          : `已创建 ${result.name}`,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section class="trees">
      <Show
        when={project()?.branch}
        fallback={
          <>
            <button disabled={busy()} onClick={() => attempt(change(false))}>
              <GitBranchPlus /> {busy() ? "正在创建…" : "新建独立工作树"}
            </button>
            <For each={linked()}>
              {(tree) => (
                <button
                  title={tree.path}
                  onClick={() => attempt(navigate(undefined, tree.id, "git"))}
                >
                  <GitFork />
                  {tree.branch}
                </button>
              )}
            </For>
          </>
        }
      >
        <small title={project()?.path}>
          独立工作树 · {project()?.branch} · 基于 {project()?.base?.slice(0, 8)}
        </small>
        <div class="row">
          <button
            disabled={busy()}
            onClick={() =>
              attempt(navigate(undefined, project()?.source || "", "git"))
            }
          >
            返回主项目
          </button>
          <span class="spacer" />
          <button disabled={busy()} onClick={() => attempt(change(true))}>
            移除工作树
          </button>
        </div>
      </Show>
    </section>
  );
}
