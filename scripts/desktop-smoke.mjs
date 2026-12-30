// 桌面产物隔离启动冒烟：启动打包产物 → 等本机后端健康 → 校验 desktop.log 关键事件 → 结束进程并确认端口释放。
// 只用于 CI / 本地验证，不触碰用户真实数据目录（全部指向临时目录，独立端口）。
// 用法：node scripts/desktop-smoke.mjs --exe <可执行文件> [--platform linux|darwin|win32] [--timeout 60000]
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const argOf = (name, fallback = "") => {
  const i = args.indexOf(name);
  return i === -1 ? fallback : args[i + 1];
};
const exe = path.resolve(argOf("--exe"));
const platform = argOf("--platform", process.platform);
const timeoutMs = Math.max(15_000, Number(argOf("--timeout", "60000")) || 60_000);
if (!existsSync(exe)) fail(`找不到可执行文件：${exe}`);

const root = path.resolve(".tmp", "desktop-smoke", `${platform}-${Date.now()}`);
const dataDir = path.join(root, "data");
const configDir = path.join(root, "config");
const cacheDir = path.join(root, "cache");
for (const dir of [dataDir, configDir, cacheDir]) mkdirSync(dir, { recursive: true });
const port = 47000 + Math.floor(Math.random() * 1000);
const baseUrl = `http://127.0.0.1:${port}`;

let child = null;
let cleaning = false;

function cleanup() {
  if (cleaning) return;
  cleaning = true;
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    // 清理失败不影响判定
  }
}

function fail(message) {
  console.error(`SMOKE_FAIL: ${message}`);
  if (child && child.pid) {
    if (platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        try {
          child.kill("SIGTERM");
        } catch {
          // 已退出
        }
      }
    }
  }
  cleanup();
  process.exit(1);
}

const appDataDir = path.join(root, "appdata");
const localAppDataDir = path.join(root, "localappdata");
mkdirSync(appDataDir, { recursive: true });
mkdirSync(localAppDataDir, { recursive: true });
const env = {
  ...process.env,
  SBOT_DESKTOP_TEST: "1",
  SBOT_CAPTURE: "0",
  SBOT_PORT: String(port),
  SBOT_DATA_DIR: dataDir,
  XDG_CONFIG_HOME: configDir,
  XDG_CACHE_HOME: cacheDir,
  ELECTRON_ENABLE_LOGGING: "0",
  ...(platform === "win32" ? { APPDATA: appDataDir, LOCALAPPDATA: localAppDataDir } : {}),
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.SBOT_DESKTOP_TOKEN;
delete env.SBOT_POWER_TEST;

const userDataDir = path.join(root, "userdata");
mkdirSync(userDataDir, { recursive: true });
const launchArgs = [`--user-data-dir=${userDataDir}`, ...(platform === "linux" ? ["--no-sandbox"] : [])];
child = spawn(exe, launchArgs, {
  env,
  cwd: path.dirname(exe),
  stdio: ["ignore", "pipe", "pipe"],
  detached: platform !== "win32",
});
let stdout = "";
let stderr = "";
child.stdout?.on("data", (chunk) => {
  stdout += String(chunk);
});
child.stderr?.on("data", (chunk) => {
  stderr += String(chunk);
});
let exited = false;
let exitInfo = "";
child.on("exit", (code, signal) => {
  exited = true;
  exitInfo = `code=${code} signal=${signal}`;
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function healthy() {
  try {
    const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return false;
    const body = await res.json();
    return body?.ok === true;
  } catch {
    return false;
  }
}

const deadline = Date.now() + timeoutMs;
let ok = false;
while (Date.now() < deadline) {
  if (exited) fail(`客户端提前退出（${exitInfo}）：\nstdout=${stdout.slice(-2000)}\nstderr=${stderr.slice(-2000)}`);
  if (await healthy()) {
    ok = true;
    break;
  }
  await sleep(500);
}
if (!ok) fail(`等待 /api/health 超时（${timeoutMs}ms）：\nstdout=${stdout.slice(-2000)}\nstderr=${stderr.slice(-2000)}`);

// 留时间让 app.ready / tray / update.disabled 写入日志
await sleep(1500);
const logPath = path.join(dataDir, "desktop.log");
if (!existsSync(logPath)) fail("desktop.log 未生成");
const logText = readFileSync(logPath, "utf8");
const entries = logText
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  })
  .filter(Boolean);
const has = (predicate) => entries.some(predicate);
const failures = [];
if (!has((e) => e.msg === "app.ready")) failures.push("缺少 app.ready");
if (!has((e) => e.msg === "backend.ready")) failures.push("缺少 backend.ready");
if (has((e) => e.msg === "startup.failed")) failures.push("出现 startup.failed");
if (!has((e) => e.msg === "tray.created" || e.msg === "tray.create_failed" || e.msg === "tray.icon_missing")) {
  failures.push("托盘未记录 created/failed/icon_missing");
}
const expectedReason = platform === "darwin" ? "unsigned_mac" : platform === "linux" ? "linux_manual" : "";
if (expectedReason) {
  if (!has((e) => e.msg === "update.disabled" && e.reason === expectedReason)) {
    failures.push(`缺少 update.disabled reason=${expectedReason}`);
  }
  if (has((e) => e.msg === "update.error" || e.msg === "update.check_failed")) {
    failures.push("非 Windows 平台不应发起更新检查");
  }
}
if (platform === "win32" && has((e) => e.msg === "update.disabled" && e.reason !== "test_mode")) {
  failures.push("Windows 打包态冒烟不应出现 update.disabled（应为 test_mode 跳过网络更新检查）");
}
if (has((e) => e.msg === "power.config_loaded" && e.enabled === true && platform !== "win32")) {
  failures.push("非 Windows 平台空闲关机不应被武装");
}

// 结束进程（打包壳 before-quit 会顺带停后端）
if (platform === "win32") {
  spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
} else {
  try {
    if (child.pid) process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}
const exitDeadline = Date.now() + 8000;
while (!exited && Date.now() < exitDeadline) await sleep(200);
if (!exited) {
  if (platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else {
    try {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}
await sleep(1000);
if (await healthy()) failures.push("退出后本机后端仍在监听端口");

const summary = {
  scope: "desktop-smoke",
  platform,
  exe,
  ok: failures.length === 0,
  exit: exitInfo,
  failures,
  events: entries.map((e) => e.msg),
};
console.log(JSON.stringify(summary));
cleanup();
if (failures.length > 0) process.exit(1);
