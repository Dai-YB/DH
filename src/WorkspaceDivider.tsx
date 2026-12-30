import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
} from "solid-js";
import { drawer } from "./state";

const widthKey = "dh.workspace.width";
const minimum = 330;

function savedWidth() {
  try {
    const value = Number(localStorage.getItem(widthKey));
    if (Number.isFinite(value) && value >= minimum) return value;
  } catch {
    // The current window can still resize when storage is disabled.
  }
}

export function WorkspaceDivider(p: { onDrag: (active: boolean) => void }) {
  let handle!: HTMLDivElement;
  const overlay = matchMedia("(max-width: 1050px)");
  const [floating, setFloating] = createSignal(overlay.matches);
  const [available, setAvailable] = createSignal(0);
  const [preferred, setPreferred] = createSignal(savedWidth());
  const maximum = () =>
    Math.max(minimum, available() - (floating() ? 140 : 420));
  const clamp = (px: number) =>
    Math.max(minimum, Math.min(Math.round(px), maximum()));
  const width = createMemo(() => {
    const preview = drawer() === "artifact";
    const initial = Math.max(
      preview ? 400 : floating() ? 460 : minimum,
      available() * (preview ? 0.46 : 0.4),
    );
    return clamp(preferred() ?? initial);
  });
  function save(px?: number) {
    setPreferred(px);
    try {
      if (px === undefined) localStorage.removeItem(widthKey);
      else localStorage.setItem(widthKey, String(px));
    } catch {
      // Keep the in-memory choice for this drawer.
    }
  }

  let drag: { id: number; origin: number; previous?: number } | undefined;
  let frame = 0;
  let pending = 0;
  function finish(cancel: boolean) {
    if (!drag) return;
    const { id, previous } = drag;
    drag = undefined;
    cancelAnimationFrame(frame);
    frame = 0;
    if (cancel) setPreferred(previous);
    else if (pending !== width() || preferred() !== previous) save(pending);
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    handle.classList.remove("dragging");
    p.onDrag(false);
    window.removeEventListener("blur", abort);
    window.removeEventListener("keydown", escape, true);
  }
  const abort = () => finish(true);
  function escape(e: KeyboardEvent) {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    abort();
  }
  function start(e: PointerEvent) {
    if (drag || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    pending = width();
    drag = {
      id: e.pointerId,
      origin: e.clientX + pending,
      previous: preferred(),
    };
    handle.classList.add("dragging");
    p.onDrag(true);
    window.addEventListener("blur", abort);
    window.addEventListener("keydown", escape, true);
  }
  function move(e: PointerEvent) {
    if (drag?.id !== e.pointerId) return;
    pending = clamp(drag.origin - e.clientX);
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        setPreferred(pending);
      });
  }
  function key(e: KeyboardEvent) {
    if (drag) return;
    const step = e.shiftKey ? 64 : 16;
    switch (e.key) {
      case "ArrowLeft":
        save(clamp(width() + step));
        break;
      case "ArrowRight":
        save(clamp(width() - step));
        break;
      case "Home":
        save(minimum);
        break;
      case "End":
        save(maximum());
        break;
      case "Enter":
        save();
        break;
      default:
        return;
    }
    e.preventDefault();
  }
  onMount(() => {
    const work = handle.parentElement!;
    const panel = work.parentElement!;
    const measure = () => {
      setAvailable(panel.clientWidth);
      setFloating(overlay.matches);
    };
    measure();
    createEffect(() =>
      work.style.setProperty("--workspace-width", width() + "px"),
    );
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    overlay.addEventListener("change", measure);
    onCleanup(() => {
      abort();
      observer.disconnect();
      overlay.removeEventListener("change", measure);
    });
  });
  return (
    <div
      ref={handle}
      class="work-divider"
      role="separator"
      tabindex="0"
      aria-label="调整工作区宽度"
      title="左右拖动调整宽度，双击恢复默认"
      aria-orientation="vertical"
      aria-valuemin={minimum}
      aria-valuemax={maximum()}
      aria-valuenow={width()}
      aria-valuetext={width() + " px"}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={(e) => {
        if (drag?.id === e.pointerId) {
          pending = clamp(drag.origin - e.clientX);
          finish(false);
        }
      }}
      onPointerCancel={abort}
      onLostPointerCapture={abort}
      onDblClick={() => save()}
      onKeyDown={key}
    />
  );
}
