import { Show, type JSX } from "solid-js";
import { attempt } from "./state";

// Native controls change before a serialized write finishes. Restore their
// committed value on rejection without blocking unrelated settings or navigation.
export function saveControl(
  node: HTMLInputElement | HTMLSelectElement,
  write: Promise<unknown>,
  read: () => string | boolean,
  disabled = () => false,
) {
  node.disabled = true;
  attempt(
    write.finally(() => {
      if (!node.isConnected) return;
      const value = read();
      if (node instanceof HTMLInputElement) node.checked = !!value;
      else node.value = String(value);
      node.disabled = disabled();
    }),
  );
}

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
