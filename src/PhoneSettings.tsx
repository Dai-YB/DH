import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import {
  CheckCircle2,
  Copy,
  Smartphone,
  X,
  ExternalLink,
  LoaderCircle,
  Cloud,
} from "lucide-solid";
import qrcode from "qrcode-generator";
import { api, index, native } from "./state";
import "./phoneSettings.css";

type Status = {
  active: boolean;
  scope?: "global";
  paired?: boolean;
  outputs?: boolean;
  remembered?: boolean;
  remember?: boolean;
  reconnecting?: boolean;
  url?: string;
  seconds?: number;
  control?: boolean;
  error?: string;
  code?: string;
  account?: string;
  approved?: boolean;
};

function officialLink(value: string) {
  try {
    const url = new URL(value);
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      /(^|\.)agents-anywhere\.com$/i.test(url.hostname)
    )
      return url.href;
  } catch {
    /* Invalid authorization response. */
  }
}

function safeError(value: unknown) {
  const text = String(value).trim();
  if (
    !text ||
    /:\/\/|(?:bearer|token|secret|password|authorization|cookie|device_code|api[_-]?key|密钥|令牌|密码)|[a-z0-9_-]{32,}/i.test(
      text,
    )
  )
    return "连接失败，请检查网络和账号授权后重试。";
  return text.slice(0, 220);
}

// Only explicit clicks invoke the system browser. The desktop resolves the
// live authorization URL itself; the webview cannot supply an arbitrary URL.
function OfficialActions(p: {
  action: "open_login" | "open_workspace";
  url: string;
  disabled: boolean;
}) {
  const login = p.action === "open_login";
  const [busy, setBusy] = createSignal<"open" | "copy">();
  const [error, setError] = createSignal("");
  const [copied, setCopied] = createSignal(false);
  async function run(action: "open" | "copy") {
    if (busy() || p.disabled) return;
    setBusy(action);
    setCopied(false);
    setError("");
    try {
      if (action === "open") {
        const result = await api<null>("phone", { action: p.action });
        if (result !== null) throw Error();
      } else {
        await navigator.clipboard.writeText(p.url);
        setCopied(true);
      }
    } catch {
      setError(
        action === "copy"
          ? "复制失败，请检查剪贴板权限后重试。"
          : login
            ? "未能打开登录页，请复制链接后在浏览器中打开。"
            : "未能打开官方工作台，请复制链接后在浏览器中打开。",
      );
    } finally {
      setBusy();
    }
  }
  return (
    <>
      <button
        class="pill"
        classList={{ primary: login }}
        disabled={!!busy() || p.disabled}
        onClick={() => void run("open")}
      >
        {busy() === "open"
          ? "正在打开…"
          : login
            ? "在浏览器中登录"
            : "打开官方工作台"}{" "}
        <ExternalLink />
      </button>
      <Show when={error()}>
        <p class="phone-alert danger" role="alert">
          {error()}
        </p>
      </Show>
      <button
        class="pill phone-copy"
        disabled={!!busy() || p.disabled}
        onClick={() => void run("copy")}
      >
        <Copy />
        {copied() ? "已复制链接" : "复制链接"}
      </button>
    </>
  );
}

function pairingImage(url: string) {
  try {
    const code = qrcode(0, "M");
    code.addData(url);
    code.make();
    return code.createDataURL(4, 16);
  } catch {
    return "";
  }
}

export default function PhoneControl(props: {
  revision: number;
  onStatus: (s: Status) => void;
  onDismiss: () => void;
}) {
  let dialog!: HTMLDialogElement;
  const choices = createMemo(() => index.sessions.filter((s) => !s.archived));
  const [control, setControl] = createSignal(false);
  const [remember, setRemember] = createSignal(false);
  const [status, setStatus] = createSignal<Status>();
  const active = () => !!(status()?.active || status()?.reconnecting);
  const linked = () => !!(status()?.paired || status()?.reconnecting);
  const [pending, setPending] = createSignal<
    "" | "start" | "stop" | "approve" | "share_outputs"
  >("");
  const [error, setError] = createSignal("");
  const [stale, setStale] = createSignal(false);
  const link = () => {
    const s = status();
    return s?.active && !linked() && !stale() && !pending() && s.seconds !== 0
      ? s.url && officialLink(s.url)
      : undefined;
  };
  const remaining = () => {
    const seconds = Math.max(0, Math.floor(status()?.seconds ?? 0));
    return (
      Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0")
    );
  };

  // Poll only while visible. A retry can change its error without changing
  // the badge state, so refresh it more slowly than the pairing countdown.
  let revision = 0,
    checking = false,
    refreshDue = false,
    timer: number | undefined;
  async function request(
    action: "status" | "start" | "stop" | "approve" | "share_outputs",
  ) {
    if (
      !native ||
      pending() ||
      (action === "status" && (checking || document.hidden))
    )
      return;
    if (action === "start" && (stale() || active() || !status())) return;
    clearTimeout(timer);
    const token = ++revision;
    const startedAt = props.revision;
    checking = action === "status";
    if (action !== "status") {
      setPending(action);
      setError("");
    }
    try {
      const next = await api<Status>(
        "phone",
        action === "start"
          ? {
              action,
              scope: "global",
              control: control(),
              cloud: true,
              remember: remember(),
            }
          : action === "approve"
            ? { action, account: status()?.account }
            : action === "share_outputs"
              ? {
                  action,
                  account: status()?.account,
                  enabled: !status()?.outputs,
                }
              : { action },
      );
      if (token !== revision) return;
      if (typeof next?.active !== "boolean")
        throw Error("当前桌面版本不支持手机连接");
      if (!next.active && !next.reconnecting) {
        if (active() && action !== "stop" && !next.error)
          setError(linked() ? "连接已断开。" : "授权已过期，请重新连接。");
        if (active() || action === "stop") {
          setControl(false);
          setRemember(false);
        }
      }
      setStale(false);
      if (next.error) setError(safeError(next.error));
      else if (next.paired || next.reconnecting) setError("");
      setStatus(next);
      if (startedAt === props.revision) props.onStatus(next);
    } catch (err) {
      if (token !== revision) return;
      setStale(action === "status" || !status());
      if (action !== "status") setError(safeError(err));
    } finally {
      if (token === revision) {
        checking = false;
        setPending("");
        if (!document.hidden) {
          if (refreshDue) watch();
          else if (
            active() &&
            !stale() &&
            (!linked() || status()?.reconnecting)
          )
            timer = window.setTimeout(
              () => void request("status"),
              status()?.reconnecting ? 5000 : 2000,
            );
        }
      }
    }
  }
  function watch() {
    clearTimeout(timer);
    if (document.hidden || !native) return;
    refreshDue = !!pending() || checking;
    if (refreshDue) return;
    void request("status");
  }
  createEffect(on(() => props.revision, watch, { defer: true }));
  onMount(() => {
    dialog.showModal();
    watch();
    document.addEventListener("visibilitychange", watch);
  });
  onCleanup(() => {
    ++revision;
    if (dialog.open) dialog.close();
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", watch);
  });

  const workspace = "https://v3.agents-anywhere.com/";
  const title = () => "全部未归档会话";
  const running = () => choices().filter((s) => s.running).length;
  const queued = () => choices().reduce((count, s) => count + s.pending, 0);
  const phase = () =>
    status()?.reconnecting
      ? "正在重连"
      : status()?.paired
        ? "已连接"
        : status()?.approved
          ? "正在接入官方云…"
          : status()?.account
            ? "核对登录账号"
            : status()?.url
              ? "登录 Agents Anywhere"
              : "正在准备连接…";
  function start(allow: boolean) {
    if (pending() || stale()) return;
    setControl(allow);
    void request("start");
  }
  const close = () => props.onDismiss();
  const stop = () => void request("stop");
  const blocked = () => !!pending() || stale();
  const problem = () => (
    <Show when={error()}>
      <p class="phone-alert danger" role="alert">
        {error()}
      </p>
    </Show>
  );
  return (
    <dialog
      class="phone-login phone-settings"
      ref={dialog}
      aria-labelledby="phone-login-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === dialog) close();
      }}
    >
      <div class="login-body">
        <button class="close" aria-label="关闭手机控制" onClick={close}>
          <X />
        </button>
        <span class="device-tile">
          {!active() ? (
            <Smartphone />
          ) : status()?.paired && !status()?.reconnecting ? (
            <CheckCircle2 />
          ) : (
            <Cloud />
          )}
        </span>
        <h2 id="phone-login-title" role="status">
          {stale() || !active() ? "手机控制" : phase()}
        </h2>
        <Show
          when={!stale()}
          fallback={
            <>
              <p role="alert">无法读取本机连接状态，请重新检查。</p>
              <button class="pill" disabled={!!pending()} onClick={watch}>
                重新检查
              </button>
              <Show when={active()}>
                <button
                  class="pill danger"
                  disabled={!!pending()}
                  onClick={stop}
                >
                  断开连接
                </button>
              </Show>
            </>
          }
        >
          <Show
            when={status()}
            fallback={
              <p>
                {native
                  ? "正在读取连接状态…"
                  : "请在 Windows 桌面版 DH 中开启手机控制。"}
              </p>
            }
          >
            <Show
              when={active()}
              fallback={
                <>
                  <p class="phone-intro">
                    从手机切换会话、发送任务，随时查看执行进度。
                  </p>
                  <div class="phone-permissions">
                    <strong>全部未归档会话</strong>
                    <p>
                      包括全部项目和独立会话，后续新建的会话也会共享。请先归档敏感会话。
                    </p>
                    <p>
                      会话列表和访问的内容经 Agents Anywhere
                      官方云转发，操作审批保留在电脑上。
                    </p>
                    <label class="phone-remember">
                      <input
                        type="checkbox"
                        checked={remember()}
                        disabled={!!pending()}
                        aria-describedby="phone-remember-note"
                        onChange={(e) => setRemember(e.currentTarget.checked)}
                      />
                      启动 DH 时自动重连
                    </label>
                    <p id="phone-remember-note">
                      {remember()
                        ? "本机将记住核对过的账号和所选权限，直到你点击「断开连接」。"
                        : "仅本次运行有效。断开连接或退出 DH 后停止共享。"}
                    </p>
                  </div>
                  <button
                    class="primary pill"
                    disabled={blocked()}
                    onClick={() => start(true)}
                  >
                    {pending() === "start" && control()
                      ? "正在开启…"
                      : "登录并使用智能体"}
                  </button>
                  <button
                    class="pill"
                    disabled={blocked()}
                    onClick={() => start(false)}
                  >
                    {pending() === "start" && !control()
                      ? "正在开启…"
                      : "仅查看"}
                  </button>
                </>
              }
            >
              <p class="phone-scope">
                {title()} · {status()?.control ? "可发送和停止任务" : "仅查看"}
              </p>
              <Show
                when={
                  status()?.active &&
                  !status()?.approved &&
                  !linked() &&
                  status()?.account
                }
              >
                <div class="account-check">{status()?.account}</div>
                <p>确认后，此账号可访问这台电脑上的全部未归档会话。</p>
                <Show
                  when={
                    status()?.remember || status()?.remembered || remember()
                  }
                >
                  <p>本机将记住此账号和所选权限，启动 DH 时自动重连。</p>
                </Show>
                <button
                  class="primary pill"
                  disabled={!!pending() || stale()}
                  onClick={() => void request("approve")}
                >
                  确认是我的账号并连接
                </button>
              </Show>
              <Show
                when={
                  !linked() &&
                  ((!status()?.account && !status()?.url) || status()?.approved)
                }
              >
                <LoaderCircle class="phone-spinner" />
              </Show>
              <Show when={!pending() && !linked() && status()?.url && !link()}>
                <p class="phone-alert danger" role="alert">
                  登录链接无效或已过期，请关闭连接后重试。
                </p>
              </Show>
              <Show when={link()} keyed>
                {(url) => {
                  const image = pairingImage(url);
                  return (
                    <>
                      <Show when={image}>
                        <img
                          alt="手机配对二维码"
                          src={image}
                          draggable={false}
                        />
                      </Show>
                      <Show when={status()?.code}>
                        <span class="phone-code">
                          授权码 <b>{status()?.code}</b>
                        </span>
                      </Show>
                      <p>手机扫码或用浏览器登录，请勿转发。</p>
                      <OfficialActions
                        action="open_login"
                        url={url}
                        disabled={blocked()}
                      />
                    </>
                  );
                }}
              </Show>
              <Show when={status()?.reconnecting}>
                <LoaderCircle class="phone-spinner" />
                <p>暂时无法连接官方云。DH 会自动重试，也可以随时断开连接。</p>
              </Show>
              <Show when={status()?.paired && !status()?.reconnecting}>
                <div class="phone-permissions">
                  <strong>Agents Anywhere 官方云</strong>
                  <Show when={status()?.account}>
                    <p style={{ "overflow-wrap": "anywhere" }}>
                      {status()?.account}
                    </p>
                  </Show>
                  <p>
                    {choices().length} 个会话 · {running()} 个运行中 ·{" "}
                    {queued()} 个排队中
                  </p>
                  <label class="phone-remember">
                    <input
                      type="checkbox"
                      checked={!!status()?.outputs}
                      disabled={!!pending() || !status()?.account}
                      onChange={(e) => {
                        e.currentTarget.checked = !!status()?.outputs;
                        void request("share_outputs");
                      }}
                    />
                    共享独立会话生成的文件
                  </label>
                  <p>
                    本次连接有效。开启后，手机可经官方云读取未归档会话在 DH
                    默认目录中生成的文档。
                  </p>
                </div>
                <p>
                  「文件与
                  Git」可查看会话记录和已共享文档。「日志」显示连接活动。未开放远程终端和端口转发。
                  {status()?.control
                    ? "发送任务后可实时查看执行结果。"
                    : "当前为只读共享。"}
                </p>
                <OfficialActions
                  action="open_workspace"
                  url={workspace}
                  disabled={blocked()}
                />
                <button class="primary pill" onClick={close}>
                  完成
                </button>
              </Show>
            </Show>
          </Show>
        </Show>
        {problem()}
        <Show when={!stale() && active()}>
          <footer>
            <Show
              when={linked()}
              fallback={<span>配对剩余 {remaining()}</span>}
            >
              <span>
                {status()?.remembered
                  ? "已开启自动重连，断开后忘记授权"
                  : "仅本次运行有效"}
              </span>
            </Show>
            <button disabled={!!pending()} onClick={stop}>
              {linked() ? "断开连接" : "关闭连接"}
            </button>
          </footer>
        </Show>
      </div>
    </dialog>
  );
}
