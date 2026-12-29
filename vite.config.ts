import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

export default defineConfig({
  plugins: [solid()],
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
