import { createSignal, onCleanup, onMount, Show, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { Ellipsis } from "lucide-solid";
import "./actionMenu.css";

export function ActionMenu(props: {
  label: string;
  icon?: JSX.Element;
  disabled?: boolean;
  children: JSX.Element;
}) {
  const [open, setOpen] = createSignal(false);
  let trigger!: HTMLButtonElement;
  function close() {
    setOpen(false);
    trigger.focus({ preventScroll: true });
  }
  function Options() {
    let panel!: HTMLDivElement;
    onMount(() => {
      const rect = trigger.getBoundingClientRect();
      panel.style.left =
        Math.max(
          8,
          Math.min(
            innerWidth - panel.offsetWidth - 8,
            rect.right - panel.offsetWidth,
          ),
        ) + "px";
      panel.style.top =
        Math.max(
          8,
          rect.bottom + panel.offsetHeight + 12 <= innerHeight
            ? rect.bottom + 4
            : rect.top - panel.offsetHeight - 4,
        ) + "px";
      panel
        .querySelector<HTMLButtonElement>("button:enabled")
        ?.focus({ preventScroll: true });
      window.addEventListener("resize", close);
      onCleanup(() => window.removeEventListener("resize", close));
    });
    return (
      <Portal>
        <div class="action-menu-dismiss" onClick={close} />
        <div
          ref={panel}
          class="action-menu"
          role="group"
          aria-label={props.label}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              close();
            }
            if (["ArrowDown", "ArrowUp"].includes(e.key)) {
              e.preventDefault();
              const buttons = Array.from(
                panel.querySelectorAll<HTMLButtonElement>("button:enabled"),
              );
              const i = buttons.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              buttons[
                (i + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) %
                  buttons.length
              ]?.focus();
            }
          }}
          onFocusOut={(e) => {
            if (
              e.relatedTarget instanceof Node &&
              !panel.contains(e.relatedTarget)
            )
              setOpen(false);
          }}
          onClick={(e) => {
            if (e.target.closest("button")) setOpen(false);
          }}
        >
          {props.children}
        </div>
      </Portal>
    );
  }
  return (
    <>
      <button
        ref={trigger}
        class="action-trigger"
        title={props.label}
        aria-label={props.label}
        aria-expanded={open()}
        disabled={props.disabled}
        onClick={() => setOpen(!open())}
      >
        {props.icon ?? <Ellipsis />}
      </button>
      <Show when={open()}>
        <Options />
      </Show>
    </>
  );
}
