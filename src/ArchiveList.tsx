import { createMemo, createSignal, For, Show } from "solid-js";
import { Folder, ListFilter, Search, Trash2 } from "lucide-solid";
import { ActionMenu } from "./ActionMenu";
import { ask } from "./Confirm";
import {
  attempt,
  deleteArchived,
  index,
  sessionAction,
  type Session,
} from "./state";
import "./archiveList.css";

const date = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "long",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export function ArchiveList() {
  const [project, setProject] = createSignal("*");
  const [kind, setKind] = createSignal("*");
  const [term, setTerm] = createSignal("");
  const projects = createMemo(() => [
    ...index.projects,
    { id: "", name: "独立会话", path: "", host: "" },
  ]);
  const groups = createMemo(() => {
    const by = new Map<string, Session[]>();
    const query = term().trim().toLowerCase();
    for (const s of index.sessions) {
      if (!s.archived || (project() !== "*" && project() !== s.project))
        continue;
      if (!s.title.toLowerCase().includes(query)) continue;
      if (!by.has(s.project)) by.set(s.project, []);
      by.get(s.project)!.push(s);
    }
    return projects()
      .filter(
        (p) =>
          by.has(p.id) &&
          (kind() === "*" ||
            (kind() === "local" && !p.host) ||
            (kind() === "remote" && !!p.host)),
      )
      .map((p) => ({
        ...p,
        rows: by.get(p.id)!.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0)),
      }));
  });
  const filtered = () => term().trim() || project() !== "*" || kind() !== "*";
  function removeAll() {
    const rows = groups().flatMap((group) => group.rows);
    attempt(
      deleteArchived(
        rows,
        project() === "*" ? null : project(),
        (filtered() ? "当前筛选的 " : "全部 ") + rows.length + " 个归档聊天",
      ),
    );
  }
  return (
    <div class="archive-list">
      <p>查找已归档的聊天，并恢复你想继续使用的聊天。</p>
      <div class="archive-controls">
        <label class="archive-search">
          <Search />
          <input
            type="search"
            aria-label="搜索归档"
            placeholder="搜索已归档的聊天"
            value={term()}
            onInput={(e) => setTerm(e.currentTarget.value)}
          />
        </label>
        <label>
          <ListFilter />
          <select
            aria-label="聊天类型"
            value={kind()}
            onChange={(e) => setKind(e.currentTarget.value)}
          >
            <option value="*">全部聊天</option>
            <option value="local">本地聊天</option>
            <option value="remote">远程聊天</option>
          </select>
        </label>
        <label>
          <Folder />
          <select
            aria-label="归档项目"
            value={project()}
            onChange={(e) => setProject(e.currentTarget.value)}
          >
            <option value="*">所有项目</option>
            <For each={projects()}>
              {(p) => (
                <option value={p.id} title={p.path}>
                  {p.name}
                  {p.host ? " · " + p.host : ""}
                </option>
              )}
            </For>
          </select>
        </label>
        <ActionMenu label="归档操作" disabled={!groups().length}>
          <button class="danger" onClick={removeAll}>
            <Trash2 />
            {filtered() ? "删除筛选结果" : "删除全部归档聊天"}
          </button>
        </ActionMenu>
      </div>
      <For
        each={groups()}
        fallback={
          <p class="archive-empty">
            {filtered() ? "没有匹配的归档聊天。" : "暂时没有已归档的聊天。"}
          </p>
        }
      >
        {(group) => (
          <section class="archive-group">
            <div class="archive-header" title={group.path}>
              <Folder />
              <strong class="ellipsis spacer">
                {group.name}
                {group.host ? " · " + group.host : ""}
              </strong>
              <span>{group.rows.length} 个聊天</span>
              <ActionMenu label={group.name + "归档操作"}>
                <button
                  class="danger"
                  onClick={() =>
                    attempt(
                      deleteArchived(
                        group.rows,
                        group.id,
                        "「" +
                          group.name +
                          "」中" +
                          (term().trim() ? "匹配的 " : "的 ") +
                          group.rows.length +
                          " 个归档聊天",
                      ),
                    )
                  }
                >
                  <Trash2 />
                  删除 {group.rows.length} 个{group.host ? "远程" : "本地"}聊天
                </button>
              </ActionMenu>
            </div>
            <For each={group.rows}>
              {(s) => (
                <div class="archive-entry">
                  <div class="spacer">
                    <strong class="ellipsis" title={s.title}>
                      {s.title}
                    </strong>
                    <Show when={s.updated}>
                      <time title="最后活动">{date.format(s.updated)}</time>
                    </Show>
                  </div>
                  <button
                    class="unarchive"
                    onClick={async () => {
                      if (
                        await ask(
                          "恢复聊天？",
                          "将「" +
                            s.title +
                            "」放回" +
                            (group.id ? group.name : "最近聊天") +
                            "，不会重放任务。",
                          "确认恢复",
                        )
                      )
                        attempt(sessionAction(s, "restore"));
                    }}
                  >
                    取消归档
                  </button>
                  <button
                    class="remove-archive"
                    aria-label={"删除聊天：" + s.title}
                    onClick={() =>
                      attempt(
                        deleteArchived([s], group.id, "「" + s.title + "」"),
                      )
                    }
                  >
                    删除
                  </button>
                </div>
              )}
            </For>
          </section>
        )}
      </For>
    </div>
  );
}
