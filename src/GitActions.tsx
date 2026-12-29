import { createSignal, Show } from "solid-js";
import { ask } from "./Confirm";
import { api, attempt, notify, pid } from "./state";
export function GitActions(props: { reload: () => Promise<void> }) {
  const [op, setOp] = createSignal("stage"),
    [target, setTarget] = createSignal(""),
    [message, setMessage] = createSignal(""),
    [busy, setBusy] = createSignal(false);
  const txt = () => (op() === "commit" ? message() : target());
  const labels: Record<string, string> = {
    stage: "暂存文件",
    unstage: "取消暂存",
    commit: "提交已暂存更改",
  };
  async function run() {
    if (!txt().trim() || busy()) return;
    const project = pid(),
      action = op(),
      arg = txt();
    if (
      !(await ask(
        `${labels[action]}？`,
        `${arg}\n只会操作当前仓库，不会推送。`,
        labels[action],
      )) ||
      project !== pid()
    )
      return;
    setBusy(true);
    try {
      await api("git_change", { project, op: action, arg });
      notify("Git 操作已完成");
      if (op() === "commit") setMessage("");
      await props.reload();
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        attempt(run());
      }}
    >
      <div class="row">
        <select
          aria-label="Git 操作"
          value={op()}
          onChange={(e) => setOp(e.currentTarget.value)}
        >
          <option value="stage">暂存文件</option>
          <option value="unstage">取消暂存</option>
          <option value="commit">提交已暂存更改</option>
        </select>
        <button class="pill primary" disabled={!txt().trim() || busy()}>
          执行
        </button>
      </div>
      <Show
        when={op() === "commit"}
        fallback={
          <input
            aria-label="仓库相对路径"
            placeholder="文件路径，例如 src/main.rs"
            value={target()}
            onInput={(e) => setTarget(e.currentTarget.value)}
          />
        }
      >
        <input
          aria-label="提交说明"
          placeholder="先在上方检查已暂存差异，再填写提交说明"
          value={message()}
          onInput={(e) => setMessage(e.currentTarget.value)}
        />
      </Show>
    </form>
  );
}
