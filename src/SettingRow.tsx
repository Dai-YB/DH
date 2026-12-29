import { Show, type JSX } from "solid-js";
export function Row(p: {
  label: string;
  note?: string;
  children: JSX.Element;
}) {
  return (
    <div class="setting-row">
      <div>
        <strong>{p.label}</strong>
        <Show when={p.note}>
          <p>{p.note}</p>
        </Show>
      </div>
      <div class="row">{p.children}</div>
    </div>
  );
}
