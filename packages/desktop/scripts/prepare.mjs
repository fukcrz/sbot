// 桌面打包前准备：把主进程和后端分别打成单文件 ESM，并收集内置知识文档。
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(desktopDir, "../..");
const outDir = path.join(desktopDir, "dist");

if (!existsSync(path.join(repoRoot, "packages", "web", "dist", "index.html"))) {
  console.error("packages/web/dist 不存在，请先执行 npm run build");
  process.exit(1);
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [path.join(desktopDir, "main.js")],
  outfile: path.join(outDir, "main.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  external: ["electron"],
  banner: {
    js: 'import { createRequire as __sbotCreateRequire } from "node:module"; const require = __sbotCreateRequire(import.meta.url);',
  },
  logLevel: "warning",
});

await build({
  entryPoints: [path.join(repoRoot, "packages", "backend", "src", "index.ts")],
  outfile: path.join(outDir, "backend.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  banner: {
    js: 'import { createRequire as __sbotCreateRequire } from "node:module"; const require = __sbotCreateRequire(import.meta.url);',
  },
  logLevel: "warning",
});

cpSync(path.join(repoRoot, "packages", "bot-core", "knowledge"), path.join(outDir, "knowledge"), {
  recursive: true,
});

console.log(JSON.stringify({ scope: "desktop-prepare", outDir }));
