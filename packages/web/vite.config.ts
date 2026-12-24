import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 构建期版本号取自本包 package.json（发版脚本会同步更新），作为关于页版本号的兜底显示。
const pkg = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { version: string };

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  server: {
    host: "127.0.0.1",
    port: 7269,
    strictPort: true,
    proxy: {
      "/api": { target: "http://127.0.0.1:7268", ws: true },
    },
  },
});
