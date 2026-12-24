// 新版本准备：更新各处版本号，提交 chore(release) 并打 v<version> 标签。
// 用法：npm run release:prepare -- 0.1.1 [push]
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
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

const rootPkgFile = path.join(root, "package.json");
const rootPkg = JSON.parse(readFileSync(rootPkgFile, "utf8"));
rootPkg.version = version;
writeJson(rootPkgFile, rootPkg);

const packagesDir = path.join(root, "packages");
for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const file = path.join(packagesDir, entry.name, "package.json");
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    continue;
  }
  pkg.version = version;
  writeJson(file, pkg);
}

const lockFile = path.join(root, "package-lock.json");
const lock = JSON.parse(readFileSync(lockFile, "utf8"));
lock.version = version;
for (const key of Object.keys(lock.packages ?? {})) {
  if (key === "" || /^packages\/[^/]+$/.test(key)) lock.packages[key].version = version;
}
writeJson(lockFile, lock);

const appFile = path.join(root, "packages", "backend", "src", "app.ts");
const appSource = readFileSync(appFile, "utf8");
const updatedSource = appSource.replace(
  /export const VERSION = process\.env\.SBOT_VERSION \|\| "\d+\.\d+\.\d+";/,
  `export const VERSION = process.env.SBOT_VERSION || "${version}";`,
);
if (updatedSource === appSource) fail("未能更新 packages/backend/src/app.ts 的默认版本号");
writeFileSync(appFile, updatedSource);

// 发版后校验版本号来源一致：桌面安装包（app.getVersion）、后端 VERSION、Web 构建期版本（vite 从 package.json 注入）
const sources = {
  desktop: JSON.parse(readFileSync(path.join(packagesDir, "desktop", "package.json"), "utf8")).version,
  web: JSON.parse(readFileSync(path.join(packagesDir, "web", "package.json"), "utf8")).version,
  backend: /export const VERSION = process\.env\.SBOT_VERSION \|\| "(\d+\.\d+\.\d+)";/.exec(updatedSource)?.[1],
};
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
