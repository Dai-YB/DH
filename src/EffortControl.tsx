import { createSignal, For, Show } from "solid-js";
import { ChevronRight, RotateCcw, Zap } from "lucide-solid";
import { tr } from "./locale";
import { effortName, efforts } from "./models";
import "./effortControl.css";

export function EffortControl(p: {
  model: string;
  protocol: string;
  value: string;
  change: (value: string | null) => void;
  shortcut?: string;
  locate?: () => void;
}) {
  const levels = () => efforts(p.protocol);
  const [preview, setPreview] = createSignal<number>();
  const position = () => preview() ?? Math.max(0, levels().indexOf(p.value));
  const label = () => tr(effortName[levels()[position()]]);
  const title = () => tr(p.locate ? "思考强度" : "默认思考强度");
  function commit(index: number) {
    setPreview(undefined);
    const next = levels()[index];
    if (next && next !== p.value) p.change(next);
  }
  return (
    <div class="effort-control">
      <div class="effort-head">
        <button
          type="button"
          class="effort-cycle"
          aria-label={
            title() +
            " · " +
            tr(effortName[levels()[(position() + 1) % levels().length]])
          }
          title={title() + (p.shortcut ? " · " + p.shortcut : "")}
          onClick={() => commit((position() + 1) % levels().length)}
        >
          <Zap size={16} />
        </button>
        <div class="effort-caption">
          <strong>{label()}</strong>
          <Show when={p.locate} fallback={<span>{title()}</span>}>
            <button
              type="button"
              class="effort-current"
              title={p.model}
              onClick={() => p.locate?.()}
            >
              <span class="ellipsis">{p.model}</span>
              <ChevronRight size={12} />
            </button>
          </Show>
        </div>
        <button
          type="button"
          class="effort-reset"
          title={tr("重置思考强度")}
          aria-label={tr("重置思考强度")}
          onClick={() => {
            setPreview(undefined);
            p.change(null);
          }}
        >
          <RotateCcw size={16} />
        </button>
      </div>
      <div
        class="effort-range"
        style={{ "--progress": position() / (levels().length - 1) }}
      >
        <div class="effort-track" aria-hidden="true">
          <For each={levels()}>
            {(_, i) => <i classList={{ filled: i() <= position() }} />}
          </For>
        </div>
        <input
          type="range"
          min="0"
          max={levels().length - 1}
          step="1"
          aria-label={title()}
          aria-valuetext={label()}
          value={position()}
          onInput={(e) => setPreview(e.currentTarget.valueAsNumber)}
          onChange={(e) => commit(e.currentTarget.valueAsNumber)}
          onPointerCancel={() => setPreview(undefined)}
          onBlur={() => setPreview(undefined)}
        />
      </div>
    </div>
  );
}
