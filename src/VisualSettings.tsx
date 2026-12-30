import { tr } from "./locale";
import { ask } from "./Confirm";
import { For, Show, type JSX } from "solid-js";
import { ChevronDown } from "lucide-solid";
import {
  presets,
  palette,
  contrast,
  accentColor,
  luminance,
} from "./appearance";
import {
  attempt,
  cfg,
  defaultAppearance,
  notify,
  savePreferences,
  type AppearancePrefs,
} from "./state";
import { Row } from "./SettingRow";

const view = () => cfg.prefs.appearance;
function patch(values: Partial<AppearancePrefs>) {
  attempt(savePreferences({ appearance: values }));
}
function FontChoice(p: { field: "ui_font" | "content_font"; label: string }) {
  const fonts: Record<string, string> = {
    system: "HarmonyOS Sans",
    "Microsoft YaHei UI": tr("微软雅黑"),
    "Segoe UI": "Segoe UI",
    serif: tr("衬线字体"),
    monospace: tr("等宽字体"),
  };
  return (
    <Row label={p.label}>
      <select
        title={
          view()[p.field] === "system"
            ? "Segoe UI · HarmonyOS Sans SC"
            : undefined
        }
        aria-label={p.label}
        value={view()[p.field]}
        onChange={(e) => patch({ [p.field]: e.currentTarget.value })}
      >
        <Show when={p.field === "content_font"}>
          <option value="inherit" selected={view()[p.field] === "inherit"}>
            {tr("跟随界面")}
          </option>
        </Show>
        <For each={Object.entries(fonts)}>
          {([id, label]) => (
            <option selected={view()[p.field] === id} value={id}>
              {label}
            </option>
          )}
        </For>
      </select>
    </Row>
  );
}
function ColorChoice(p: { label: string; index: number }) {
  const colors = () => view()[palette()];
  function change(input: HTMLInputElement) {
    const next = colors().slice();
    next[p.index] = input.value;
    if (
      contrast(next) < 4.5 ||
      (palette() === "dark") !== luminance(next[0]) < luminance(next[1])
    ) {
      input.value = colors()[p.index];
      return notify(
        "请保持当前颜色模式，并选择对比度至少为 4.5:1 的前景与背景色",
      );
    }
    patch({ [palette()]: next });
  }
  return (
    <Row
      label={p.label}
      note={`设置${palette() === "dark" ? "深色" : "浅色"}模式下的${p.index ? "主要文字" : "内容背景"}颜色。`}
    >
      <label class="color-choice">
        <input
          aria-label={p.label}
          type="color"
          value={colors()[p.index]}
          onChange={(e) => change(e.currentTarget)}
        />
        {colors()[p.index].toUpperCase()}
      </label>
    </Row>
  );
}
export function Appearance(p: { children: JSX.Element }) {
  const preset = () =>
    Object.entries(presets).find(
      ([, v]) =>
        v.accent === view().accent &&
        v.light.join() === view().light.join() &&
        v.dark.join() === view().dark.join(),
    )?.[0] || "";
  const options = { system: "跟随系统", on: "开启", off: "关闭" };
  const accents = {
    dh: "琥珀色",
    mono: "黑白",
    blue: "蓝色",
    green: "绿色",
    purple: "紫色",
  };
  const flags = [
    ["translucent", "半透明侧边栏", "让应用背景透过侧边栏显示。"],
    ["full_width", "页面全宽显示", "让聊天消息和输入框使用更多横向空间。"],
    ["pointer", "使用指针光标", "悬停在按钮上时显示手形光标。"],
    [
      "spellcheck",
      "拼写检查",
      "输入聊天消息时使用系统拼写检查，不检查代码文件。",
    ],
  ] as const;
  return (
    <>
      <h2 class="pref-heading">视觉风格</h2>
      <Row label="颜色模式" note="使用浅色或深色模式，或跟随系统设置。">
        <div class="row themes" role="group" aria-label="颜色模式">
          <For
            each={[
              ["system", "跟随系统"],
              ["light", "浅色"],
              ["dark", "深色"],
            ]}
          >
            {([id, label]) => (
              <button
                class={"swatch " + id}
                aria-label={label}
                title={label}
                aria-pressed={cfg.theme === id}
                onClick={() => attempt(savePreferences({ theme: id }))}
              >
                <i />
                <i />
                <i />
              </button>
            )}
          </For>
        </div>
      </Row>
      <Row
        label="高对比度模式"
        note="提高文字、图标和控件的对比度，暂时覆盖自定义配色。"
      >
        <select
          aria-label="高对比度模式"
          value={view().contrast}
          onChange={(e) => patch({ contrast: e.currentTarget.value })}
        >
          <For each={Object.entries(options)}>
            {([id, label]) => (
              <option value={id} selected={view().contrast === id}>
                {label}
              </option>
            )}
          </For>
        </select>
      </Row>
      <Row
        label={tr("主题")}
        note="从预设开始，浅色和深色模式的前景与背景可单独调整。"
      >
        <select
          aria-label={tr("主题")}
          value={preset()}
          onChange={(e) =>
            patch(presets[e.currentTarget.value as keyof typeof presets])
          }
        >
          <option disabled value="">
            自定义
          </option>
          <For each={Object.keys(presets)}>
            {(id) => <option selected={preset() === id}>{id}</option>}
          </For>
        </select>
      </Row>
      <Row label="强调色">
        <span
          class="color-dot"
          style={{ background: accentColor(view().accent) }}
        />
        <select
          aria-label="强调色"
          value={view().accent}
          onChange={(e) => patch({ accent: e.currentTarget.value })}
        >
          <For each={Object.entries(accents)}>
            {([id, label]) => (
              <option selected={view().accent === id} value={id}>
                {label}
              </option>
            )}
          </For>
        </select>
      </Row>
      <ColorChoice label="背景" index={0} />
      <ColorChoice label="前景" index={1} />
      <details class="appearance-advanced">
        <summary>
          {tr("高级")} <ChevronDown />
        </summary>
        <FontChoice field="ui_font" label={tr("界面字体")} />
        <Row label={tr("界面字号")}>
          <select
            aria-label={tr("界面字号")}
            onChange={(e) =>
              attempt(savePreferences({ ui_size: +e.currentTarget.value }))
            }
          >
            <For each={[13, 14, 15, 16, 17, 18]}>
              {(n) => (
                <option selected={cfg.prefs.ui_size === n} value={n}>
                  {n} px
                </option>
              )}
            </For>
          </select>
        </Row>
        <FontChoice field="content_font" label={tr("内容字体")} />
        <Row label={tr("内容字号")} note="调整聊天消息和输入框的基础字号。">
          <select
            aria-label={tr("内容字号")}
            onChange={(e) => patch({ content_size: +e.currentTarget.value })}
          >
            <For each={Array.from({ length: 13 }, (_, i) => i + 12)}>
              {(n) => (
                <option selected={view().content_size === n} value={n}>
                  {n} px
                </option>
              )}
            </For>
          </select>
        </Row>
        <Row label="减少动态效果">
          <div class="row segments">
            <For each={Object.entries(options)}>
              {([id, label]) => (
                <button
                  aria-pressed={view().motion === id}
                  onClick={() => patch({ motion: id })}
                >
                  {label}
                </button>
              )}
            </For>
          </div>
        </Row>
        <For each={flags}>
          {([field, label, note]) => (
            <Row label={label} note={note}>
              <input
                aria-label={label}
                role="switch"
                type="checkbox"
                checked={view()[field]}
                onChange={(e) => patch({ [field]: e.currentTarget.checked })}
              />
            </Row>
          )}
        </For>
        {p.children}
      </details>
      <div class="reset-row">
        <button
          class="pill reset-appearance"
          onClick={async () => {
            if (
              !(await ask(
                "恢复默认外观？",
                "主题、字体、颜色和代码显示将恢复初始设置。聊天和模型配置不受影响。",
                "确认恢复",
              ))
            )
              return;
            attempt(
              savePreferences({
                theme: "system",
                appearance: defaultAppearance(),
                ui_size: 14,
                code_theme: "auto",
                code_size: 13,
                code_font: "Consolas",
                wrap_code: false,
                line_numbers: false,
              }),
            );
          }}
        >
          {tr("恢复默认外观")}
        </button>
      </div>
    </>
  );
}
