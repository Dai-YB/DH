import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

export default defineConfig({
  plugins: [
    solid(),
    {
      // Use the published SC subsets only. Leave ASCII/Latin to Segoe UI on Windows.
      name: "dh-cjk-font",
      enforce: "pre",
      transform(css, id) {
        if (!id.endsWith("/@luzixu/harmonyos-sans/index.css")) return;
        return css.replace(/@font-face\s*\{[^}]+\}/g, (face) =>
          face.includes("/files/sc-")
            ? face.replace('"HarmonyOS Sans"', '"HarmonyOS Sans SC"')
            : "",
        );
      },
    },
  ],
  worker: { format: "es" },
  optimizeDeps: { entries: ["index.html"] },
  server: {
    watch: {
      ignored: [
        "**/参考/**",
        "**/.tools/**",
        "**/src-tauri/**",
        "**/DH-Windows/**",
        "**/DH-Linux/**",
      ],
    },
    fs: {
      deny: [
        "**/参考/**",
        "**/.tools/**",
        "**/DH-Windows/**",
        "**/DH-Linux/**",
        "**/.git/**",
        "**/.env*",
        "**/*.pem",
      ],
    },
  },
  build: { target: "es2022" },
});
