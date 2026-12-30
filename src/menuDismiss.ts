import { onCleanup } from "solid-js";

// A pointerdown that dismisses a menu may still generate a click on a command
// underneath it. Consume only that click, never the next independent gesture.
function guardAction(button: Element) {
  const abort = new AbortController();
  const options = { capture: true, signal: abort.signal };
  const release = () => abort.abort();
  for (const event of ["pointerdown", "pointercancel", "keydown", "blur"])
    window.addEventListener(event, release, {
      ...options,
      capture: event !== "blur",
    });
  window.addEventListener(
    "click",
    (e) => {
      release();
      if (e.detail > 0 && e.composedPath().includes(button)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    options,
  );
}

// Call inside a Solid owner that lives only while the non-modal menu is open.
// Rely on a real focus destination, not blur with a null relatedTarget: native
// and accessibility focus transfers can briefly leave no element focused.
export function watchMenu(
  owns: (target: Element) => boolean,
  close: () => void,
  guardCommands = true,
) {
  const outside = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element) || owns(target)) return;
    // A scrim must stay mounted until its own click has been delivered.
    if (
      target.closest(
        ".dismiss,.project-scrim,.action-menu-dismiss,dialog[open],[aria-modal='true']",
      )
    )
      return;
    if (guardCommands && event.type === "pointerdown") {
      const action = target.closest(
        ".toolbar .circle,.approval button,.queue button,button.danger,.todo-stop",
      );
      if (action) guardAction(action);
    }
    close();
  };
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("focusin", outside, true);
  document.addEventListener("click", outside, true);
  window.addEventListener("blur", close);
  onCleanup(() => {
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("focusin", outside, true);
    document.removeEventListener("click", outside, true);
    window.removeEventListener("blur", close);
  });
}
