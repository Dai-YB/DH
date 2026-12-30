import { createSignal } from "solid-js";
import {
  api,
  copyText,
  project,
  platform,
  hideSidebar,
  leaveFile,
  pid,
  setDrawer,
  setPopup,
  sid,
  type Item,
} from "./state";

export type Preview = {
  sid: string;
  project: string;
  path: string;
  message?: number;
  source?: boolean;
};
export const [preview, setPreview] = createSignal<Preview>();
export const [previewTabs, setPreviewTabs] = createSignal<Preview[]>([]);
export const samePreview = (a: Preview, b: Preview) =>
  a.sid === b.sid &&
  a.project === b.project &&
  a.path === b.path &&
  a.message === b.message;
export function closePreview(file: Preview) {
  const current = preview();
  const tabs = previewTabs();
  const position = tabs.indexOf(file);
  if (position < 0 || file.sid !== sid() || file.project !== pid()) return;
  const rest = tabs.filter((t) => t !== file);
  setPreviewTabs(rest);
  if (current && samePreview(current, file)) {
    setPreview(rest[Math.min(position, rest.length - 1)]);
    if (!rest.length) setDrawer("");
  }
}

export function artifact(item: Item) {
  const a = item.activity;
  return item.kind === "tool" &&
    a?.ok &&
    ((a.name === "save_artifact" && a.artifact && a.owner) ||
      (a.storage === "folder" &&
        (a.name === "write_file" || a.name === "edit_file"))) &&
    !pid() &&
    a.path
    ? a
    : undefined;
}
export const onThisComputer = () => !project()?.host;
export const canReveal = () => platform.os === "windows" && onThisComputer();

export async function locateOutput(
  path: string,
  message?: number,
  reveal = false,
) {
  const owner = sid();
  if (!onThisComputer() || (reveal && !canReveal())) return;
  const target =
    message == null ? { project: pid(), path } : { sid: owner, message };
  const location = await api<string>("output_location", { ...target, reveal });
  if (!reveal && owner === sid()) await copyText(location);
}

export function rasterImage(path: string) {
  return /\.(png|jpe?g|bmp|webp|gif)$/i.test(path);
}
export function previewable(path: string) {
  return /\.(?:html?|svg)$/i.test(path);
}
export async function openPreview(
  path: string,
  project: string,
  message?: number,
  source = false,
) {
  const owner = sid();
  if (project !== pid() || (!project && !message) || !(await leaveFile()))
    return;
  if (owner !== sid() || project !== pid()) return;
  hideSidebar();
  setPopup("");
  const next = { sid: owner, project, path, message, source };
  const files = previewTabs().filter(
    (t) => t.sid === owner && t.project === project,
  );
  const at = files.findIndex((t) => samePreview(t, next));
  if (at < 0) files.push(next);
  else files[at] = next;
  setPreviewTabs(files.slice(-16));
  setPreview(next);
  setDrawer("artifact");
}

// Keep earlier receipt references out of the new turn's card list. A name
// resolves to the newest version visible when that answer was written.
export function fileReferences(items: Item[]) {
  const replies = new Map<number, Item[]>();
  if (pid()) return replies;
  const files = new Map<string, Item>();
  for (const item of items) {
    const saved = artifact(item);
    if (saved?.path) {
      files.delete(saved.path);
      files.set(saved.path, item);
    } else if (item.kind === "assistant" && files.size)
      replies.set(item.id, [...files.values()]);
  }
  return replies;
}
