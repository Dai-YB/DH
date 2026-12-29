import {
  createEffect,
  createSignal,
  onCleanup,
  onMount,
  untrack,
} from "solid-js";
import { listen } from "@tauri-apps/api/event";
import {
  api,
  attempt,
  hideSidebar,
  index,
  native,
  leaveFile,
  notify,
  pid,
  platform,
  setDrawer,
  setPopup,
  setSettings,
  sid,
  uuid,
} from "./state";
import { ask } from "./Confirm";

export const hasBrowser = platform.os === "windows";
export const [browserOverlay, setBrowserOverlay] = createSignal(false);
export type WebTab = {
  id: string;
  sid: string;
  project: string;
  url: string;
  title: string;
  loading: boolean;
};
export type WebRect = { x: number; y: number; width: number; height: number };
export const [tabs, setTabs] = createSignal<WebTab[]>([]);
export const [requestedUrl, requestUrl] = createSignal<{
  url: string;
  sid: string;
  project: string;
}>();
export const here = (t: WebTab) => t.sid === sid() && t.project === pid();
export const currentTab = () => tabs().find(here);
export const tabLabel = (tab: WebTab) => tab.title || new URL(tab.url).host;
export function address(raw: string) {
  let value = raw.trim();
  if (/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(value))
    value = "http://" + value;
  if (!/^https?:\/\//i.test(value) || /[\x00-\x1f\\]/.test(value))
    throw Error("请输入 HTTP(S) 网址或本地开发地址");
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    /^(tauri|ipc|asset)\.localhost\.?$/i.test(url.hostname)
  )
    throw Error("不能打开此地址");
  return url.href;
}
export async function openBrowser(raw = "", confirmLink = false) {
  const owner = sid(),
    project = pid();
  if (!hasBrowser) return notify("内置浏览器目前仅支持 Windows");
  const url = raw ? address(raw) : "";
  if (confirmLink && !(await ask("在 DH 中打开链接？", url, "打开网页")))
    return false;
  if (!(await leaveFile()) || owner !== sid() || project !== pid())
    return false;
  hideSidebar();
  setPopup("");
  setSettings("");
  if (url) requestUrl({ url, sid: owner, project });
  setDrawer("browser");
  return true;
}
export async function external(raw: string, target: string) {
  const url = address(raw);
  if (!(await ask("交给外部浏览器打开？", url, "打开网页"))) return false;
  await api("web_open", { target, url });
  return true;
}
export function selectTab(id: string) {
  setTabs((all) => {
    const t = all.find((t) => t.id === id);
    return t ? [t, ...all.filter((x) => x !== t)] : all;
  });
}
export function updateTab(id: string, change: Partial<WebTab>) {
  setTabs((all) => all.map((t) => (t.id === id ? { ...t, ...change } : t)));
}
// Serialize geometry, ownership and lifetime changes. Native views can outlive the sidebar.
let pending: Promise<unknown> = Promise.resolve();
export function view<T = void>(t: WebTab, op: string, extra: object = {}) {
  const task = pending.then(() =>
    api<T>("browser", { id: t.id, sid: t.sid, op, ...extra }),
  );
  pending = task.catch(() => {});
  return task;
}
export async function addTab(url: string, rect: WebRect) {
  if (tabs().length >= 10)
    throw Error("最多保留 10 个网页，请先关闭不用的标签");
  const tab = {
    id: uuid(),
    sid: sid(),
    project: pid(),
    url: address(url),
    title: "",
    loading: true,
  };
  const ready = view(tab, "create", { url: tab.url, ...rect });
  setTabs((all) => [tab, ...all]);
  try {
    await ready;
  } catch (error) {
    setTabs((all) => all.filter((t) => t.id !== tab.id));
    throw error;
  }
}
export function closeTab(t: WebTab) {
  setTabs((all) => all.filter((x) => x.id !== t.id));
  attempt(view(t, "close"));
}

export function trackBrowser() {
  onMount(() => {
    const first = (event: Event) => {
      const owner = (event as CustomEvent<string>).detail;
      for (const tab of tabs().filter((t) => !t.sid && t.project === pid())) {
        const move = view(tab, "attach", { owner });
        updateTab(tab.id, { sid: owner });
        attempt(
          move.catch((e) => {
            closeTab(tab);
            throw e;
          }),
        );
      }
    };
    const close = (event: Event) => {
      for (const t of tabs().filter(
        (t) => t.sid === (event as CustomEvent<string>).detail,
      ))
        closeTab(t);
    };
    window.addEventListener("dh-first-turn", first);
    window.addEventListener("dh-close-session", close);
    const stop = native
      ? listen<{ id: string; title?: string; url?: string; loading?: boolean }>(
          "browser-page",
          ({ payload }) => {
            const { id, ...change } = payload;
            if (change.url && !/^https?:/i.test(change.url)) return;
            updateTab(id, change);
          },
        )
      : undefined;
    onCleanup(() => {
      window.removeEventListener("dh-first-turn", first);
      window.removeEventListener("dh-close-session", close);
      if (stop) attempt(stop.then((off) => off()));
    });
  });
  createEffect(() => {
    const ids = new Set(index.projects.map((p) => p.id));
    for (const t of untrack(tabs))
      if (t.project && !ids.has(t.project)) closeTab(t);
  });
}
