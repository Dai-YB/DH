import { createSignal, Show } from "solid-js";
import { listen } from "@tauri-apps/api/event";
import { ask } from "./Confirm";
import { ArrowUpCircle } from "lucide-solid";
import {
  api,
  attempt,
  platform,
  popup,
  prepareRestart,
  setPopup,
} from "./state";

interface Release {
  version: string;
  size: number;
  notes: string;
  ready: boolean;
}
const [release, setRelease] = createSignal<Release | null>(null),
  [busy, setBusy] = createSignal(""),
  [progress, setProgress] = createSignal(0),
  [status, setStatus] = createSignal("");

async function check() {
  if (!platform.updates || busy()) return;
  setBusy("检查中…");
  setStatus("");
  try {
    const result = await api<Release | null>("update_check");
    setRelease(result);
    if (!result) setStatus("已是最新版本");
  } catch (e) {
    setStatus(String(e));
  } finally {
    setBusy("");
  }
}
export function startUpdates() {
  if (!platform.updates) return;
  attempt(listen<number>("update-progress", (e) => setProgress(e.payload)));
  window.setTimeout(check, 8000);
  window.setInterval(check, 6 * 60 * 60 * 1000);
}
export function showUpdates() {
  setPopup("about");
  if (!release()) attempt(check());
}
async function apply(update: Release) {
  if (busy()) return;
  setStatus("");
  try {
    if (update.ready) {
      setBusy("等待确认…");
      if (
        !(await ask(
          `更新到 DH ${update.version}？`,
          "重启后程序目录不变，聊天和项目将保留。",
          "重启并更新",
        ))
      )
        return;
      await prepareRestart();
      setBusy("正在复核发布…");
      const current = await api<Release | null>("update_check", {
        confirming: true,
      });
      setRelease(current);
      if (!current) throw Error("该更新已不再发布，未执行安装。");
      if (!current.ready || current.version !== update.version)
        throw Error("发布内容已变化，请查看新版本并重新下载。");
      // The user may have started a task or changed a draft during the network request.
      await prepareRestart();
      if (popup() !== "about") return;
      setBusy("正在安装…");
      await api("update_install", { version: current.version });
    } else {
      setProgress(0);
      setBusy("下载中");
      setRelease(
        await api<Release>("update_download", { version: update.version }),
      );
    }
  } catch (e) {
    // Read local state, not a translated error string: an active job keeps the
    // verified download, but a failed verification or launch consumes it.
    if (update.ready)
      setRelease(await api<Release | null>("update_status").catch(() => null));
    setStatus(String(e));
  } finally {
    setBusy("");
  }
}
const action = (r: Release) =>
  busy() === "下载中" ? `${progress()}%` : r.ready ? "重启更新" : "有更新";
export function UpdateBadge() {
  return (
    <Show when={release()}>
      {(r) => (
        <button
          class="update-badge"
          title={`DH ${r().version}\n${r().notes}`}
          onClick={showUpdates}
        >
          <ArrowUpCircle /> {action(r())}
        </button>
      )}
    </Show>
  );
}
export function Updates() {
  return (
    <div class="update-panel">
      <div class="row">
        <strong class="spacer">
          {`${platform.channel || "预览"} · ${platform.version || "开发版"}`}
        </strong>
        <Show when={platform.updates}>
          <button
            class="pill"
            disabled={!!busy()}
            onClick={() => attempt(check())}
          >
            {busy() === "检查中…" ? busy() : "检查更新"}
          </button>
        </Show>
      </div>
      <Show when={!platform.updates}>
        <small class="muted">
          {platform.os === "windows"
            ? "此版本尚未配置 GitHub 更新源，不会自动联网。"
            : "此平台暂未开放在线更新。"}
        </small>
      </Show>
      <Show when={release()}>
        {(r) => (
          <>
            <strong>新版本 {r().version}</strong>
            <div class="release-notes">{r().notes}</div>
            <Show when={busy() === "下载中"}>
              <progress max={100} value={progress()} />
            </Show>
            <button
              class="primary pill"
              disabled={!!busy()}
              onClick={() => attempt(apply(r()))}
            >
              {busy() ||
                (r().ready
                  ? "已校验 · 重启并安装"
                  : `下载更新 · ${(r().size / 1048576).toFixed(1)} MiB`)}
            </button>
          </>
        )}
      </Show>
      <Show when={status()}>
        <span role="status">{status()}</span>
      </Show>
    </div>
  );
}
