import { watchMenu } from "./menuDismiss";
import { saveControl } from "./SettingRow";
import { tr } from "./locale";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import {
  Monitor,
  Laptop,
  Check,
  Folder,
  Plus,
  Search,
  Server,
  X,
} from "lucide-solid";
import {
  addProject,
  cfg,
  savePreferences,
  api,
  attempt,
  index,
  mobile,
  platform,
  navigate,
  notify,
  pid,
  refresh,
  setPopup,
  sid,
  type Project,
} from "./state";
import { ask } from "./Confirm";

export const displayPath = (path: string) =>
  path.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
export function ProjectPicker(p: { panel: string; anchor?: HTMLElement }) {
  let menu!: HTMLDivElement, search!: HTMLInputElement;
  const [query, setQuery] = createSignal(""),
    [busy, setBusy] = createSignal(false);
  const rows = createMemo(() => {
    const term = query().trim().toLowerCase();
    return index.projects.filter(
      (item) =>
        !term ||
        `${item.name} ${item.host} ${displayPath(item.path)}`
          .toLowerCase()
          .includes(term),
    );
  });
  const launcher = p.panel ? document.activeElement : p.anchor;
  const close = () => {
    if (busy()) return;
    setPopup("");
    if (launcher instanceof HTMLElement && launcher.isConnected)
      launcher.focus({ preventScroll: true });
  };
  const anchor = p.anchor;
  const position = () => {
    const a = anchor?.isConnected ? anchor.getBoundingClientRect() : undefined;
    const w = menu.offsetWidth,
      h = menu.offsetHeight;
    let left = (innerWidth - w) / 2,
      top = (innerHeight - h) / 2;
    if (a) {
      left = a.left;
      top =
        a.top > h + 16 || a.top > innerHeight - a.bottom
          ? a.top - h - 7
          : a.bottom + 7;
    }
    menu.style.left = Math.max(10, Math.min(left, innerWidth - w - 10)) + "px";
    menu.style.top = Math.max(10, Math.min(top, innerHeight - h - 10)) + "px";
  };
  onMount(() => {
    // Review and file navigation have no composer anchor. Keep the dialog
    // stationary even when filtering changes the height of its results.
    if (!p.panel) {
      const resize = new ResizeObserver(position);
      resize.observe(menu);
      position();
      window.addEventListener("resize", position);
      onCleanup(() => {
        resize.disconnect();
        window.removeEventListener("resize", position);
      });
    }
    search.focus({ preventScroll: true });
    watchMenu(
      (node) => menu.contains(node),
      () => {
        if (!busy()) setPopup("");
      },
    );
  });
  async function add() {
    if (busy()) return;
    setBusy(true);
    try {
      await addProject(mobile ? { name: query().trim() } : {}, p.panel);
    } finally {
      setBusy(false);
    }
  }
  function choose(id: string) {
    if (id === pid() && !p.panel) return close();
    attempt(navigate(undefined, id, p.panel));
  }
  return (
    <>
      <div
        class="project-scrim"
        classList={{ required: !!p.panel }}
        onClick={close}
      />
      <div
        ref={menu}
        class="project-picker"
        role="dialog"
        aria-modal={p.panel ? "true" : undefined}
        aria-label={tr("选择项目")}
        onKeyDown={(e) => {
          if (e.isComposing) return;
          if (e.key === "Escape") {
            e.stopPropagation();
            close();
            return;
          }
          const all = [
            search,
            ...menu.querySelectorAll<HTMLButtonElement>(
              "button:not(:disabled)",
            ),
          ];
          const i = all.findIndex((a) => a === document.activeElement);
          if (e.key === "Enter" && i === 0) {
            e.preventDefault();
            if (rows().length) choose(rows()[0].id);
            else if (mobile && query().trim()) attempt(add());
            return;
          }
          if (!["ArrowDown", "ArrowUp", "Tab"].includes(e.key)) return;
          e.preventDefault();
          all[
            (i + (e.key === "ArrowUp" || e.shiftKey ? -1 : 1) + all.length) %
              all.length
          ].focus();
        }}
      >
        <Show when={p.panel}>
          <div class="project-purpose row">
            <strong>{tr("选择项目")}</strong>
            <span>{tr(p.panel === "git" ? "代码审查" : "项目文件")}</span>
          </div>
        </Show>
        <label class="project-search">
          <Search />
          <input
            ref={search}
            type="search"
            aria-label={tr("搜索项目")}
            placeholder={tr("搜索项目")}
            autocomplete="off"
            spellcheck={false}
            onInput={(e) => setQuery(e.currentTarget.value)}
          />
        </label>
        <div class="project-options">
          <For
            each={rows()}
            fallback={<p>{query() ? "未找到匹配项目" : "暂无项目"}</p>}
          >
            {(item) => (
              <button
                classList={{ active: item.id === pid() }}
                title={
                  item.host
                    ? `${item.host}:${item.path}`
                    : displayPath(item.path)
                }
                aria-current={item.id === pid() ? "true" : undefined}
                onClick={() => choose(item.id)}
              >
                {item.host ? <Server /> : <Folder />}
                <span class="ellipsis spacer">{item.name}</span>
                <Show when={item.host}>
                  <small class="ellipsis">{item.host}</small>
                </Show>
                <Show when={item.id === pid()}>
                  <Check />
                </Show>
              </button>
            )}
          </For>
        </div>
        <div class="project-actions">
          <button
            disabled={busy() || (mobile && !query().trim())}
            onClick={() => attempt(add())}
          >
            <Plus />
            {tr("新建项目")}
          </button>
          <Show when={!p.panel}>
            <button onClick={() => choose("")}>
              <X />
              {tr("不在项目中工作")}
            </button>
          </Show>
        </div>
        <Show when={p.panel}>
          <button
            class="project-cancel"
            aria-label={tr("取消")}
            onClick={close}
          >
            <X />
          </button>
        </Show>
      </div>
    </>
  );
}

export function RemoteSettings() {
  const [tab, setTab] = createSignal(
    platform.os === "windows" ? "host" : "ssh",
  );
  return (
    <>
      <div class="connection-tabs" role="group" aria-label="连接方式">
        <For
          each={
            platform.os === "windows" ? ["host", "connect", "ssh"] : ["ssh"]
          }
        >
          {(key) => (
            <button
              data-connection={key}
              aria-pressed={tab() === key}
              onClick={() => setTab(key)}
            >
              {tr(
                key === "host"
                  ? "控制此电脑"
                  : key === "connect"
                    ? "控制其他设备"
                    : "SSH",
              )}
            </button>
          )}
        </For>
      </div>
      <Show when={tab() === "host"}>
        <Show when={cfg.prefs.sandbox || cfg.prefs.files_only}>
          <p role="status">
            {tr("工具权限当前禁止网页和窗口操作。下方开关仅保存偏好。")}
          </p>
        </Show>
        <div class="setting-row">
          <div>
            <strong>{tr("允许智能体请求操作内置网页")}</strong>
            <p>
              {tr(
                "仅本机非只读主任务可申请操作当前会话的网页。每次都需确认，读取的正文会发送给模型。",
              )}
            </p>
          </div>
          <input
            aria-label={tr("允许智能体请求操作内置网页")}
            type="checkbox"
            role="switch"
            checked={cfg.prefs.browser}
            onChange={(e) =>
              saveControl(
                e.currentTarget,
                savePreferences({ browser: e.currentTarget.checked }),
                () => cfg.prefs.browser,
              )
            }
          />
        </div>
        <div class="setting-row">
          <div>
            <strong>{tr("允许智能体请求操作窗口")}</strong>
            <p>
              {tr(
                "仅本机非只读主任务可申请。每次都需选择窗口并确认。可发送控件名称给模型、点击、填写或滚动，不读取输入值。",
              )}
            </p>
          </div>
          <input
            aria-label={tr("允许智能体请求操作窗口")}
            type="checkbox"
            role="switch"
            checked={cfg.prefs.computer}
            onChange={(e) =>
              saveControl(
                e.currentTarget,
                savePreferences({ computer: e.currentTarget.checked }),
                () => cfg.prefs.computer,
              )
            }
          />
        </div>
      </Show>
      <Show when={tab() === "host" || tab() === "connect"}>
        <h2 class="pref-heading">
          {tab() === "host" ? "允许其他设备连接" : "连接到远程桌面"}
        </h2>
        <div class="connection-card">
          <div class="row">
            <Laptop />
            ···
            <Monitor />
          </div>
          <p>
            {tab() === "host"
              ? "通过 Windows 远程桌面设置管理访问权限。仅支持可作为主机的系统版本，DH 不会自动开启远程访问。"
              : "通过 Windows 远程桌面客户端连接已授权的电脑。地址和凭据只在系统窗口中填写。"}
          </p>
          <button
            class="primary pill"
            onClick={() => attempt(api("desktop_settings", { action: tab() }))}
          >
            {tab() === "host" ? "打开远程桌面设置" : "打开远程桌面连接"}
          </button>
        </div>
      </Show>
      <div hidden={tab() !== "ssh"}>
        <SshProjects />
      </div>
    </>
  );
}
function SshProjects() {
  const [host, setHost] = createSignal(""),
    [path, setPath] = createSignal(""),
    [pending, setPending] = createSignal(""),
    [status, setStatus] = createSignal(""),
    [error, setError] = createSignal("");
  const remote = () => index.projects.filter((p) => p.host);
  createEffect(() => {
    host();
    path();
    setStatus("");
    setError("");
  });
  async function connect(test: boolean) {
    if (pending()) return;
    const item = { host: host().trim(), path: path().trim() };
    setPending(test ? "test" : "save");
    setError("");
    setStatus("");
    try {
      if (test) {
        const start = performance.now();
        const root = await api<string>("ssh_check", { item });
        setStatus(
          `目录可读 · ${Math.round(performance.now() - start)} ms · ${root}`,
        );
        return;
      }
      const saved = await api<Project>("project", { item });
      await refresh();
      setHost("");
      setPath("");
      notify(`已添加 ${saved.name}，可在聊天栏选择`);
    } catch (e) {
      setError(String(e));
    } finally {
      setPending("");
    }
  }
  async function remove(item: Project) {
    if (
      !(await ask(
        "移除远程项目？",
        `将解除「${item.name}」与聊天的关联，并删除本机的该项目记忆。保留全局记忆、聊天和远程文件。`,
        "移除",
        true,
      ))
    )
      return;
    await api("unpin", { project: item.id });
    await refresh();
    if (pid() === item.id)
      await navigate(index.sessions.find((s) => s.id === sid()));
  }
  const disabled = () => !!pending() || !path().trim() || !host().trim();
  return (
    <>
      <h2 class="pref-heading">{tr("远程工作区")}</h2>
      <p class="muted">
        通过系统 OpenSSH 直连已信任的 Linux 或 macOS 主机。使用本机 SSH
        配置和密钥，远端需有 Python 3.8+。文件、命令与 Git
        在远端运行，聊天记录保留在本机。
      </p>
      <form
        class="settings-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!disabled()) attempt(connect(false));
        }}
      >
        <label>
          {tr("SSH 主机")}
          <input
            placeholder="user@host 或 SSH 配置别名"
            disabled={!!pending()}
            value={host()}
            onInput={(e) => setHost(e.currentTarget.value)}
            spellcheck={false}
          />
        </label>
        <label>
          {tr("远程项目目录")}
          <input
            placeholder="/home/user/project"
            disabled={!!pending()}
            value={path()}
            onInput={(e) => setPath(e.currentTarget.value)}
            spellcheck={false}
          />
        </label>
        <Show when={error()}>
          <small role="alert" class="danger">
            {error()}
          </small>
        </Show>
        <Show when={status()}>
          <small role="status">{status()}</small>
        </Show>
        <div class="row">
          <span class="spacer" />
          <button
            type="button"
            class="pill"
            disabled={disabled()}
            onClick={() => attempt(connect(true))}
          >
            {pending() === "test" ? "检测中…" : "测试连接"}
          </button>
          <button type="submit" class="primary pill" disabled={disabled()}>
            <Plus />
            {pending() === "save" ? "连接中…" : "添加远程项目"}
          </button>
        </div>
      </form>
      <h3 class="pref-heading">远程项目 · {remote().length}</h3>
      <For
        each={remote()}
        fallback={
          <p class="muted">添加后，可在「选择项目」中搜索远程项目或主机。</p>
        }
      >
        {(item) => (
          <div class="row remote-project">
            <Server />
            <div class="spacer">
              <strong>{item.name}</strong>
              <small>
                {item.host}:{item.path}
              </small>
            </div>
            <button
              disabled={!!pending()}
              onClick={() => {
                setHost(item.host);
                setPath(item.path);
                attempt(connect(true));
              }}
            >
              检测
            </button>
            <button
              disabled={!!pending()}
              onClick={() => attempt(navigate(undefined, item.id))}
            >
              打开
            </button>
            <button
              disabled={!!pending()}
              onClick={() => attempt(remove(item))}
            >
              移除
            </button>
          </div>
        )}
      </For>
    </>
  );
}
