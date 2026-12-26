import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, chmod, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { platform } from "node:os";
import { join, resolve } from "node:path";
import type { FrpLogEntry, FrpState, FrpView } from "@sbot/protocol";
import { httpError } from "./errors.ts";

const CONFIG_VERSION = 1;
const MAX_LOG_LINES = 300;
const MAX_LINE_LENGTH = 400;
const RESTART_BASE_DELAY_MS = 3_000;
const RESTART_MAX_DELAY_MS = 30_000;
/** frpc 日志出现 start proxy success 或进程存活 2s 即视为运行 */
const FRP_READY_DELAY_MS = 2_000;
const FRP_READY_PATTERN = /start proxy success/i;
const DEFAULT_FRPS_PORT = 7000;

interface StoredFrpConfig {
  version: number;
  server: string;
  token?: string;
  remotePort?: number;
  frpcPath?: string;
  enabled?: boolean;
}

export interface FrpServiceOptions {
  localPort: number;
  authRequired: boolean;
  logInfo?: (message: string) => void;
  onChanged?: (view: FrpView) => void;
}

/**
 * 内网穿透：托管单个 frpc 进程（仅 tcp + remotePort）。
 *
 * frpc 二进制由用户自行提供（frpcPath），这里不下载、不查找 GitHub、不内置。
 * 配置存 dataDir/frp.json（0600），临时 frpc toml 存 dataDir/frp/frpc-<pid>.toml（0600，停止后删除）。
 * token 只写进配置文件与 frpc toml，不出现在 API 响应、日志或错误文案里。
 */
export class FrpService {
  private readonly configPath: string;
  private readonly tmpDir: string;
  private readonly dataDir: string;
  private readonly logInfo: (message: string) => void;
  private readonly onChanged: (view: FrpView) => void;
  private localPort: number;
  private authRequired: boolean;
  private loaded = false;
  private initialized = false;
  private config: StoredFrpConfig = { version: CONFIG_VERSION, server: "" };
  private state: FrpState = "idle";
  private url?: string;
  private error?: string;
  private startedAt?: number;
  private pid?: number;
  private logs: FrpLogEntry[] = [];
  private child?: ChildProcess;
  private stopping = false;
  private restartAttempt = 0;
  private restartTimer?: NodeJS.Timeout;
  private readyTimer?: NodeJS.Timeout;
  private killTimer?: NodeJS.Timeout;
  private tomlPath?: string;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(dataDir: string, options: FrpServiceOptions) {
    this.dataDir = resolve(dataDir);
    this.configPath = join(this.dataDir, "frp.json");
    this.tmpDir = join(this.dataDir, "frp");
    this.localPort = options.localPort;
    this.authRequired = options.authRequired;
    this.logInfo = options.logInfo ?? (() => undefined);
    this.onChanged = options.onChanged ?? (() => undefined);
  }

  /** 访问密码模式在运行中变更时同步穿透风险提示，不启停或改写用户穿透配置。 */
  setAuthRequired(authRequired: boolean): void {
    if (this.authRequired === authRequired) return;
    this.authRequired = authRequired;
    this.changed();
  }

  /** listen 之后调用：注入实际监听端口与鉴权状态，读取配置并在 enabled 时自动拉起。 */
  async initialize(localPort: number, authRequired: boolean): Promise<void> {
    this.localPort = localPort;
    this.authRequired = authRequired;
    if (this.initialized) return;
    this.initialized = true;
    await this.loadConfig();
    if (this.config.enabled === true && this.config.server.trim() !== "") {
      this.logInfo("内网穿透自动启动中");
      await this.start().catch((error) => this.logInfo(`内网穿透自动启动失败: ${asMessage(error)}`));
    }
  }

  view(): FrpView {
    const server = this.config.server.trim();
    const configured = server !== "";
    return {
      configured,
      ...(configured ? { server } : {}),
      ...(this.config.remotePort === undefined ? {} : { remotePort: this.config.remotePort }),
      hasToken: typeof this.config.token === "string" && this.config.token !== "",
      enabled: this.config.enabled === true,
      ...(this.config.frpcPath ? { frpcPath: this.config.frpcPath } : {}),
      state: this.state,
      ...(this.url === undefined ? {} : { url: this.url }),
      ...(this.error === undefined ? {} : { error: this.error }),
      ...(this.startedAt === undefined ? {} : { startedAt: this.startedAt }),
      ...(this.pid === undefined ? {} : { pid: this.pid }),
      logs: [...this.logs],
      authRequired: this.authRequired,
    };
  }

  /** PUT /api/frp：校验并保存配置；不主动启停进程（自动启动开关在下次后端启动时生效）。 */
  async configure(input: {
    server?: unknown;
    token?: unknown;
    remotePort?: unknown;
    frpcPath?: unknown;
    enabled?: unknown;
  }): Promise<FrpView> {
    await this.ensureLoaded();
    const server = typeof input.server === "string" ? input.server.trim() : "";
    if (server === "") throw httpError(400, "请填写 frps 服务器地址", "FRP_SERVER_REQUIRED");

    const remotePort = parseRemotePort(input.remotePort);
    const next: StoredFrpConfig = { version: CONFIG_VERSION, server };
    // token：缺省保持原值，null/空串清空，否则设为新值
    if (input.token === undefined) {
      if (this.config.token) next.token = this.config.token;
    } else if (input.token === null) {
      // clear
    } else if (typeof input.token === "string") {
      const value = input.token.trim();
      if (value !== "") next.token = value;
    }
    if (remotePort === "keep") {
      if (this.config.remotePort !== undefined) next.remotePort = this.config.remotePort;
    } else if (remotePort !== undefined) {
      next.remotePort = remotePort;
    }
    // frpcPath：同样缺省保持、null/空串清空
    if (input.frpcPath === undefined) {
      if (this.config.frpcPath) next.frpcPath = this.config.frpcPath;
    } else if (input.frpcPath === null) {
      // clear
    } else if (typeof input.frpcPath === "string") {
      const value = input.frpcPath.trim();
      if (value !== "") next.frpcPath = value;
    }
    if (typeof input.enabled === "boolean") next.enabled = input.enabled;
    else if (this.config.enabled === true) next.enabled = true;

    this.config = next;
    await this.persist();
    this.changed();
    return this.view();
  }

  async start(): Promise<FrpView> {
    await this.ensureLoaded();
    const server = this.config.server.trim();
    if (server === "") throw httpError(400, "请填写 frps 服务器地址", "FRP_SERVER_REQUIRED");
    const frpcPath = this.config.frpcPath?.trim() ?? "";
    if (frpcPath === "") {
      throw httpError(400, "请填写 frpc 可执行文件路径（需用户自行提供 frpc 二进制）", "FRP_FRPC_PATH_REQUIRED");
    }
    await assertExecutable(frpcPath);
    await this.stopProcess();
    this.stopping = false;
    this.restartAttempt = 0;
    await this.spawnProcess();
    return this.view();
  }

  async stop(): Promise<FrpView> {
    this.stopping = true;
    this.clearTimers();
    await this.stopProcess();
    this.state = "idle";
    this.url = undefined;
    this.error = undefined;
    this.startedAt = undefined;
    this.pid = undefined;
    this.changed();
    return this.view();
  }

  async dispose(): Promise<void> {
    this.stopping = true;
    this.clearTimers();
    await this.stopProcess();
    await this.cleanupToml();
  }

  // ---------------- 配置持久化 ----------------

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    await this.loadConfig();
  }

  private async loadConfig(): Promise<void> {
    this.loaded = true;
    try {
      const raw = await readFile(this.configPath, "utf8");
      const parsed = JSON.parse(raw) as Partial<StoredFrpConfig>;
      if (!parsed || typeof parsed !== "object") return;
      const server = typeof parsed.server === "string" ? parsed.server.trim() : "";
      const config: StoredFrpConfig = { version: CONFIG_VERSION, server };
      if (typeof parsed.token === "string" && parsed.token.trim() !== "") config.token = parsed.token.trim();
      if (isValidPort(parsed.remotePort)) config.remotePort = parsed.remotePort;
      if (typeof parsed.frpcPath === "string" && parsed.frpcPath.trim() !== "") config.frpcPath = parsed.frpcPath.trim();
      if (parsed.enabled === true) config.enabled = true;
      this.config = config;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.logInfo(`读取内网穿透配置失败: ${asMessage(error)}`);
      }
      this.config = { version: CONFIG_VERSION, server: "" };
    }
  }

  private persist(): Promise<void> {
    const payload = JSON.stringify(this.config, null, 2);
    const run = this.writeChain.then(async () => {
      await mkdir(this.dataDir, { recursive: true });
      const tmp = `${this.configPath}.${Date.now()}.tmp`;
      await writeFile(tmp, `${payload}\n`, { encoding: "utf8", mode: 0o600 });
      await chmod(tmp, 0o600).catch(() => undefined);
      await rename(tmp, this.configPath);
      await chmod(this.configPath, 0o600).catch(() => undefined);
    });
    this.writeChain = run.catch(() => undefined);
    return run;
  }

  // ---------------- 进程控制 ----------------

  private async spawnProcess(): Promise<void> {
    const server = this.config.server.trim();
    const frpcPath = this.config.frpcPath?.trim() ?? "";
    const [host, hostPort] = parseHostPort(server, DEFAULT_FRPS_PORT);
    const remotePort = isValidPort(this.config.remotePort) ? this.config.remotePort : this.localPort;
    this.state = "starting";
    this.startedAt = Date.now();
    this.error = undefined;
    this.url = undefined;
    this.changed();

    let tomlPath: string;
    try {
      tomlPath = await this.writeFrpcConfig(host, hostPort, this.localPort, remotePort);
    } catch (error) {
      this.fail(`生成 frpc 配置失败：${asMessage(error)}`);
      return;
    }
    this.tomlPath = tomlPath;
    const token = this.config.token ?? "";
    const url = `http://${host}:${remotePort}`;

    let child: ChildProcess;
    try {
      child = spawn(frpcPath, ["-c", tomlPath], {
        detached: platform() !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      this.fail(`无法启动 frpc：${asMessage(error)}`);
      return;
    }
    this.child = child;
    this.pid = child.pid;
    this.changed();

    const splitter = createLineSplitter((line) => {
      this.appendLog(line, token);
      if (this.child === child && this.state === "starting" && FRP_READY_PATTERN.test(stripAnsi(line))) {
        this.setRunning(url);
      }
    });
    child.stdout?.on("data", splitter);
    child.stderr?.on("data", splitter);
    child.on("error", (error) => {
      if (this.child !== child) return;
      this.fail(`无法启动 frpc：${asMessage(error)}（请确认 frpc 路径正确且为可执行文件）`);
    });
    child.on("exit", (code, signal) => {
      if (this.child !== child) return;
      this.handleExit(code, signal);
    });
    this.readyTimer = setTimeout(() => {
      if (this.child === child && this.state === "starting") this.setRunning(url);
    }, FRP_READY_DELAY_MS);
  }

  private setRunning(url: string): void {
    this.restartAttempt = 0;
    if (this.state !== "running" || this.url !== url) this.logInfo(`内网穿透就绪: ${url}`);
    this.state = "running";
    this.url = url;
    this.error = undefined;
    this.changed();
  }

  private fail(message: string): void {
    this.logInfo(`内网穿透失败: ${message}`);
    this.state = "error";
    this.error = message;
    this.url = undefined;
    this.pid = undefined;
    this.child = undefined;
    this.changed();
  }

  private handleExit(code: number | null, signal: string | null): void {
    this.child = undefined;
    clearTimeout(this.readyTimer);
    this.readyTimer = undefined;
    if (this.stopping) {
      this.state = "idle";
      this.pid = undefined;
      this.changed();
      return;
    }
    const reason = signal !== null ? `信号 ${signal}` : `退出码 ${code ?? "?"}`;
    this.logInfo(`frpc 进程退出 (${reason})，自动重连中`);
    this.state = "error";
    this.error = `隧道已断开（${reason}），正在自动重连…`;
    this.url = undefined;
    this.pid = undefined;
    this.changed();
    this.scheduleRestart();
  }

  private scheduleRestart(): void {
    if (this.stopping) return;
    const delay = Math.min(RESTART_BASE_DELAY_MS * 2 ** this.restartAttempt, RESTART_MAX_DELAY_MS);
    this.restartAttempt += 1;
    clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      if (this.stopping) return;
      void this.spawnProcess();
    }, delay);
  }

  private clearTimers(): void {
    clearTimeout(this.restartTimer);
    clearTimeout(this.readyTimer);
    clearTimeout(this.killTimer);
    this.restartTimer = undefined;
    this.readyTimer = undefined;
    this.killTimer = undefined;
  }

  private async stopProcess(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.restartTimer);
    clearTimeout(this.readyTimer);
    this.restartTimer = undefined;
    this.readyTimer = undefined;
    const child = this.child;
    this.child = undefined;
    if (child !== undefined && child.pid !== undefined) {
      this.logInfo("停止内网穿透进程");
      const pid = child.pid;
      killProcess(pid);
      clearTimeout(this.killTimer);
      this.killTimer = setTimeout(() => killProcess(pid, true), 2_000);
    }
    await this.removeToml();
  }

  private async writeFrpcConfig(host: string, hostPort: number, localPort: number, remotePort: number): Promise<string> {
    await mkdir(this.tmpDir, { recursive: true });
    const stale = await readdir(this.tmpDir).catch(() => [] as string[]);
    await Promise.all(
      stale
        .filter((name) => name.startsWith("frpc-") && name.endsWith(".toml"))
        .map((name) => rm(join(this.tmpDir, name), { force: true })),
    );
    const configPath = join(this.tmpDir, `frpc-${process.pid}.toml`);
    const content = buildFrpcToml(host, hostPort, localPort, remotePort, this.config.token ?? "");
    await writeFile(configPath, content, { encoding: "utf8", mode: 0o600 });
    await chmod(configPath, 0o600).catch(() => undefined);
    return configPath;
  }

  private async removeToml(): Promise<void> {
    const path = this.tomlPath;
    this.tomlPath = undefined;
    if (path) await rm(path, { force: true }).catch(() => undefined);
  }

  private async cleanupToml(): Promise<void> {
    await this.removeToml();
    const files = await readdir(this.tmpDir).catch(() => [] as string[]);
    await Promise.all(
      files
        .filter((name) => name.startsWith("frpc-") && name.endsWith(".toml"))
        .map((name) => rm(join(this.tmpDir, name), { force: true }).catch(() => undefined)),
    );
  }

  private appendLog(line: string, token: string): void {
    const redacted = token === "" ? line : line.split(token).join("***");
    this.logs = [
      ...this.logs.slice(-(MAX_LOG_LINES - 1)),
      { t: Date.now(), line: redacted.slice(0, MAX_LINE_LENGTH) },
    ];
    this.changed();
  }

  private changed(): void {
    try {
      this.onChanged(this.view());
    } catch {
      // 观察者异常不影响服务状态
    }
  }
}

/** 生成 frpc.toml 配置内容（对齐 jarvis 的 TOML 格式）。 */
export function buildFrpcToml(host: string, hostPort: number, localPort: number, remotePort: number, token: string): string {
  const lines = [
    `serverAddr = "${host}"`,
    `serverPort = ${hostPort}`,
    ...(token === "" ? [] : [`auth.token = "${token.replaceAll("\"", "\\\"")}"`]),
    "",
    "[[proxies]]",
    `name = "sbot-${remotePort}"`,
    `type = "tcp"`,
    `localIP = "127.0.0.1"`,
    `localPort = ${localPort}`,
    `remotePort = ${remotePort}`,
    "",
  ];
  return lines.join("\n");
}

async function assertExecutable(path: string): Promise<void> {
  let metadata;
  try {
    metadata = await stat(path);
  } catch {
    throw httpError(400, `找不到 frpc 可执行文件：${path}（请自行提供 frpc 二进制并填写其绝对路径）`, "FRP_BINARY_MISSING");
  }
  if (!metadata.isFile()) {
    throw httpError(400, `frpc 路径不是文件：${path}`, "FRP_BINARY_MISSING");
  }
  if (platform() !== "win32") {
    try {
      await access(path, fsConstants.X_OK);
    } catch {
      throw httpError(400, `frpc 文件不可执行：${path}`, "FRP_BINARY_MISSING");
    }
  }
}

function parseRemotePort(value: unknown): number | "keep" | undefined {
  if (value === undefined) return "keep";
  if (value === null || value === "") return undefined;
  const port = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw httpError(400, "远程端口必须是 1–65535 的整数（留空表示与本地端口相同）", "FRP_INVALID_PORT");
  }
  return port;
}

function parseHostPort(value: string, defaultPort: number): [string, number] {
  const trimmed = value.trim();
  const index = trimmed.lastIndexOf(":");
  if (index > 0) {
    const port = Number(trimmed.slice(index + 1));
    if (isValidPort(port)) return [trimmed.slice(0, index), port];
  }
  return [trimmed, defaultPort];
}

function killProcess(pid: number, force = false): void {
  try {
    if (platform() === "win32") {
      spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } else {
      process.kill(-pid, force ? "SIGKILL" : "SIGTERM");
    }
  } catch {
    // 进程可能已退出
  }
}

function createLineSplitter(onLine: (line: string) => void): (chunk: Buffer) => void {
  let pending = "";
  return (chunk: Buffer) => {
    pending += chunk.toString("utf8");
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.replace(/\r$/, "").trimEnd();
      if (trimmed !== "") onLine(trimmed);
    }
  };
}

function stripAnsi(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/\u001b\[[0-9;]*m/g, "");
}

function isValidPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;
}

function asMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
