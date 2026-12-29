import { createEffect, createSignal, onCleanup } from "solid-js";
import { cfg } from "./state";

export const presets = {
  DH: {
    light: ["#ffffff", "#202123"],
    dark: ["#222325", "#f3f3f3"],
    accent: "dh",
  },
  极简: {
    light: ["#ffffff", "#1a1c1f"],
    dark: ["#171717", "#ededed"],
    accent: "mono",
  },
  纸张: {
    light: ["#fbf7ef", "#3b3226"],
    dark: ["#25221f", "#efe5d7"],
    accent: "green",
  },
  深海: {
    light: ["#f5f9ff", "#172842"],
    dark: ["#141e2e", "#dbe8ff"],
    accent: "blue",
  },
};
export const accents = {
  dh: ["#ab531e", "#f3ba83"],
  mono: ["#171719", "#f5f5f5"],
  blue: ["#0874d6", "#70b5ff"],
  green: ["#07745b", "#64d8b8"],
  purple: ["#7445c3", "#bb99ff"],
};
const [dark, setDark] = createSignal(false);
const [reducedMotion, setReducedMotion] = createSignal(false);
export { reducedMotion };
export const palette = () => (dark() ? "dark" : "light");
export const accentColor = (key: string) =>
  (accents[key as keyof typeof accents] || accents.dh)[+dark()];

export function luminance(hex: string) {
  return [0, 1, 2].reduce((lum, i) => {
    const v = parseInt(hex.slice(i * 2 + 1, i * 2 + 3), 16) / 255;
    return (
      lum +
      [0.2126, 0.7152, 0.0722][i] *
        (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    );
  }, 0);
}
export function contrast(colors: string[]) {
  const [a, b] = colors.map(luminance);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
function media(query: string) {
  const m = matchMedia(query);
  const [value, update] = createSignal(m.matches);
  const change = () => update(m.matches);
  m.addEventListener("change", change);
  onCleanup(() => m.removeEventListener("change", change));
  return value;
}
export function useAppearance() {
  const systemDark = media("(prefers-color-scheme: dark)"),
    systemContrast = media("(prefers-contrast: more)"),
    reduce = media("(prefers-reduced-motion: reduce)");
  const active = (mode: string, system: () => boolean) =>
    mode === "on" || (mode === "system" && system());
  const root = document.documentElement;
  createEffect(() =>
    setDark(cfg.theme === "dark" || (cfg.theme === "system" && systemDark())),
  );
  createEffect(() => {
    const prefs = cfg.prefs,
      a = prefs.appearance;
    const high = active(a.contrast, systemContrast);
    const colors = a[palette()];
    const [paper, fg] = high
      ? dark()
        ? ["#101010", "#ffffff"]
        : ["#ffffff", "#121212"]
      : colors;
    const accent = accentColor(a.accent);
    root.dataset.theme = cfg.theme;
    root.dataset.codeTheme = prefs.code_theme;
    root.classList.toggle("wrap-code", prefs.wrap_code);
    root.classList.toggle("line-numbers", prefs.line_numbers);
    const reduced = active(a.motion, reduce);
    setReducedMotion(reduced);
    root.classList.toggle("reduce-motion", reduced);
    root.classList.toggle("translucent", a.translucent && !high);
    root.classList.toggle("plain-cursor", !a.pointer);
    root.classList.toggle("high-contrast", high);
    const mix = (n: number) =>
      `color-mix(in srgb, var(--fg) ${n}%, var(--paper))`;
    const props = {
      "ui-size": `${prefs.ui_size}px`,
      "code-size": `${prefs.code_size}px`,
      "code-font": prefs.code_font,
      "content-size": `${a.content_size}px`,
      "content-font":
        a.content_font === "system"
          ? "system-ui"
          : a.content_font === "inherit"
            ? "inherit"
            : `${a.content_font}, system-ui, sans-serif`,
      thread: a.full_width ? "100%" : "748px",
      paper,
      fg,
      accent: contrast([accent, paper]) >= 3 ? accent : fg,
      line: high ? mix(55) : "",
      muted: mix(high ? 90 : 61),
      faint: mix(high ? 72 : 48),
      secondary: mix(high ? 96 : 78),
      action:
        a.accent === "dh" || high || contrast([accent, paper]) < 4.5
          ? ""
          : accent,
      soft: colors[0] !== presets.DH[palette()][0] ? mix(4) : "",
    };
    root.style.fontFamily =
      a.ui_font === "system" ? "" : `${a.ui_font}, system-ui, sans-serif`;
    for (const [key, value] of Object.entries(props))
      root.style.setProperty(`--${key}`, value);
  });
}
