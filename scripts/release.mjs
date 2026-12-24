// 新版本准备：更新各处版本号，提交 chore(release) 并打 v<version> 标签。
// 用法：npm run release:prepare -- 0.1.1 [push]
import { execFileSync } from "node:child_process";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const push = args.includes("--push") || args.includes("push");
const versionArg = args.find((arg) => !arg.startsWith("--"));
const version = versionArg?.replace(/^v/, "");
const SEMVER = /^\d+\.\d+\.\d+$/;

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!version || !SEMVER.test(version)) fail("用法：npm run release:prepare -- <x.y.z> [push]");

function git(argsList) {
  return execFileSync("git", argsList, { cwd: root, encoding: "utf8", windowsHide: true }).trim();
}

const status = git(["status", "--porcelain"]);
if (status !== "") fail("工作区不干净，先提交或清理再发版");

const current = JSON.parse(readFileSync(path.join(root, "packages", "desktop", "package.json"), "utf8")).version;
if (current === version) fail(`当前版本已是 ${version}`);
const tag = `v${version}`;
if (git(["tag", "--list", tag]) !== "") fail(`标签 ${tag} 已存在`);

function writeJson(file, data) {
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

// 写入前对照 workspace 和锁文件，避免漏掉任一侧的版本仍然打标签。
const lockFile = path.join(root, "package-lock.json");
const lock = JSON.parse(readFileSync(lockFile, "utf8"));
const keys = new Set(["", "packages/desktop", "packages/web", "packages/backend"]);
for (const file of globSync("packages/*/package.json", { cwd: root })) {
  keys.add(path.dirname(file).split(path.sep).join("/"));
}
for (const key of Object.keys(lock.packages ?? {})) {
  if (/^packages\/[^/]+$/.test(key) && !keys.has(key)) fail(`找不到锁文件对应的 ${key}/package.json`);
}
const manifests = new Map();
for (const key of keys) {
  if (!lock.packages?.[key]) fail(`package-lock.json 缺少 ${key || "根包"}，请先同步锁文件`);
  const file = path.join(root, key, "package.json");
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  pkg.version = version;
  manifests.set(key, { file, pkg });
  lock.packages[key].version = version;
}
lock.version = version;

const appFile = path.join(root, "packages", "backend", "src", "app.ts");
const appSource = readFileSync(appFile, "utf8");
const updatedSource = appSource.replace(
  /export const VERSION = process\.env\.SBOT_VERSION \|\| "\d+\.\d+\.\d+";/,
  `export const VERSION = process.env.SBOT_VERSION || "${version}";`,
);
if (updatedSource === appSource) fail("未能更新 packages/backend/src/app.ts 的默认版本号");
for (const { file, pkg } of manifests.values()) writeJson(file, pkg);
writeJson(lockFile, lock);
writeFileSync(appFile, updatedSource);

// 提交前回读所有版本来源，包含锁文件的顶层、根包和各 workspace。
const writtenLock = JSON.parse(readFileSync(lockFile, "utf8"));
const sources = {
  "package-lock.json": writtenLock.version,
  backend: /export const VERSION = process\.env\.SBOT_VERSION \|\| "(\d+\.\d+\.\d+)";/.exec(readFileSync(appFile, "utf8"))?.[1],
};
for (const [key, { file }] of manifests) {
  sources[path.relative(root, file)] = JSON.parse(readFileSync(file, "utf8")).version;
  sources[`package-lock.json:${key || "根包"}`] = writtenLock.packages?.[key]?.version;
}
const mismatched = Object.entries(sources).filter(([, value]) => value !== version);
if (mismatched.length > 0) fail(`版本号来源未同步：${mismatched.map(([key, value]) => `${key}=${value}`).join(" ")}`);

git(["add", "package.json", "package-lock.json", "packages"]);
git(["commit", "-m", `chore(release): v${version}`]);
git(["tag", tag]);
console.log(JSON.stringify({ scope: "release", version, tag }));

if (push) {
  git(["push", "origin", "main", tag]);
  console.log(JSON.stringify({ scope: "release", pushed: true, tag }));
}
