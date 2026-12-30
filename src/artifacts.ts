import { createSignal } from "solid-js";
import {
  hideSidebar,
  leaveFile,
  pid,
  setDrawer,
  setPopup,
  sid,
  type Item,
} from "./state";

type Preview = {
  sid: string;
  project: string;
  path: string;
  message?: number;
  source?: boolean;
};
export const [preview, setPreview] = createSignal<Preview>();

export function artifact(item: Item) {
  const a = item.activity;
  return item.kind === "tool" &&
    a?.name === "save_artifact" &&
    a.ok &&
    a.artifact &&
    a.owner &&
    !pid() &&
    a.path
    ? a
    : undefined;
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
  setPreview({ sid: owner, project, path, message, source });
  setDrawer("artifact");
}
