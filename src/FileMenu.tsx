import { createSignal, createEffect, onMount, onCleanup, Show } from "solid-js";
import { render } from "solid-js/web";
import { ChevronRight, ChevronLeft, FolderOpen } from "lucide-solid";
import { api, attempt, copyText, sid } from "./state";
import { language } from "./locale";
import { watchMenu } from "./menuDismiss";
import "./actionMenu.css";

export type FileTarget =
  { project: string; path: string } | { sid: string; message: number };
type FileAction = {
  target: FileTarget;
  name: string;
  binary?: boolean;
  image?: boolean;
  open: () => void;
};
let active: (() => void) | undefined;
export function showFileMenu(
  anchor: HTMLElement,
  x: number,
  y: number,
  file: FileAction,
) {
  active?.();
  const root = document.createElement("div");
  (anchor.closest("dialog[open]") || document.body).append(root);
  const owner = sid();
  function close() {
    if (active !== close) return;
    active = undefined;
    dispose();
    root.remove();
  }
  active = close;
  const dispose = render(() => {
    let panel!: HTMLDivElement;
    const [apps, setApps] = createSignal(false);
    const label = (zh: string, en: string) => (language() === "en" ? en : zh);
    const native = (action: string) =>
      api<string>("output_location", { ...file.target, action });
    const choose =
      /\.(txt|md|csv|tsv|json|xml|ya?ml|html?|svg|css|pdf|png|jpe?g|gif|webp|bmp|mp4|mp3|docx|xlsx|pptx|zip|log|rs|tsx|jsx|toml)$/i.test(
        file.name,
      );
    const contents = async () => {
      const value = await api<string | null>(
        "message" in file.target ? "artifact_read" : "read",
        file.target,
      );
      if (value == null) throw Error(label("文件已移除", "File unavailable"));
      await copyText(value);
    };
    const buttons = () =>
      Array.from(panel.querySelectorAll<HTMLButtonElement>("button:enabled"));
    function position() {
      panel.style.left =
        Math.max(8, Math.min(x, innerWidth - panel.offsetWidth - 8)) + "px";
      panel.style.top =
        Math.max(8, Math.min(y, innerHeight - panel.offsetHeight - 8)) + "px";
    }
    function submenu(value: boolean) {
      setApps(value);
      position();
      (value
        ? buttons()[0]
        : panel.querySelector<HTMLButtonElement>("[aria-haspopup]")
      )?.focus({ preventScroll: true });
    }
    function keys(e: KeyboardEvent) {
      const rows = buttons();
      const i = rows.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === "ArrowRight" && rows[i]?.hasAttribute("aria-haspopup"))
        submenu(true);
      else if (apps() && ["ArrowLeft", "Escape"].includes(e.key))
        submenu(false);
      else if (e.key === "Escape") {
        close();
        anchor.focus({ preventScroll: true });
      } else if (["ArrowDown", "ArrowUp"].includes(e.key))
        rows[
          (i + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length
        ]?.focus();
      else if (e.key === "Tab") {
        close();
        return;
      } else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    onMount(() => {
      position();
      buttons()[0]?.focus({ preventScroll: true });
      watchMenu((node) => panel.contains(node), close);
      const scroll = (e: Event) => {
        if (!panel.contains(e.target as Node)) close();
      };
      const observer = new MutationObserver(() => {
        if (!anchor.isConnected) close();
      });
      observer.observe(document.body, { subtree: true, childList: true });
      window.addEventListener("resize", close);
      window.addEventListener("scroll", scroll, true);
      window.addEventListener("keydown", keys, true);
      onCleanup(() => {
        observer.disconnect();
        window.removeEventListener("resize", close);
        window.removeEventListener("scroll", scroll, true);
        window.removeEventListener("keydown", keys, true);
      });
    });
    createEffect(() => {
      if (owner !== sid()) close();
    });
    function run(action: () => unknown) {
      close();
      attempt(Promise.resolve().then(action));
    }
    const entry = (text: string, action: () => unknown, folder = false) => (
      <button role="menuitem" onClick={() => run(action)}>
        {folder && <FolderOpen />}
        {text}
      </button>
    );
    return (
      <div
        class="action-menu file-menu"
        ref={panel}
        role="menu"
        aria-label={file.name}
        onContextMenu={(e) => e.preventDefault()}
      >
        <Show
          when={apps()}
          fallback={
            <>
              {(!file.binary || file.image) &&
                entry(label("打开文件", "Open file"), file.open)}
              {entry(
                label("在文件夹中显示", "Show in File Explorer"),
                () => native("reveal"),
                true,
              )}
              {(!file.binary || choose) && (
                <button
                  role="menuitem"
                  aria-haspopup="menu"
                  onClick={() => submenu(true)}
                >
                  {label("打开方式", "Open with")}
                  <ChevronRight />
                </button>
              )}
              <hr />
              {entry(label("另存为…", "Save as…"), () => native("save_as"))}
              {entry(label("复制路径", "Copy path"), async () =>
                copyText(await native("path")),
              )}
              {!file.binary &&
                entry(label("复制文件内容", "Copy file contents"), contents)}
              {entry(label("打开所在文件夹", "Open containing folder"), () =>
                native("folder"),
              )}
            </>
          }
        >
          <button role="menuitem" onClick={() => submenu(false)}>
            <ChevronLeft />
            {label("返回", "Back")}
          </button>
          {(!file.binary || file.image) && entry("DH", file.open)}
          {!file.binary &&
            entry(label("记事本", "Notepad"), () => native("notepad"))}
          {choose &&
            entry(label("选择其他应用…", "Choose another app…"), () =>
              native("choose"),
            )}
        </Show>
      </div>
    );
  }, root);
}
