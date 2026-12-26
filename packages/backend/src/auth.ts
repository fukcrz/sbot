import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, writeFile, chmod } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { AuthMode, AuthStatus } from "@sbot/protocol";

/** HTTP 与 WebSocket 共用的旧版环境变量鉴权判断。 */
function sameSecret(a: string, b: string): boolean {
  const digestA = createHash("sha256").update(a).digest();
  const digestB = createHash("sha256").update(b).digest();
  return timingSafeEqual(digestA, digestB);
}

export function verifySecret(
  authorization: string | undefined,
  querySecret: string | null | undefined,
  secret: string,
): boolean {
  const header = authorization || "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  return sameSecret(bearer, secret) || sameSecret(querySecret ?? "", secret);
}

export class AuthError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public code: string,
    public retryAfter?: number,
  ) {
    super(message);
  }
}

export interface AuthCookieOptions {
  name: string;
  value: string;
  maxAge?: number;
  secure: boolean;
}

export type AuthPrincipal =
  | { kind: "open"; method: "open" }
  | { kind: "desktop"; method: "desktop" }
  | { kind: "environment"; method: "environment" }
  | { kind: "machine"; method: "machine"; tokenHash: string }
  | { kind: "session"; method: "session"; sessionHash: string; expiresAt: number; persistent: boolean };

export type AuthChangeEvent =
  | { type: "revoked-all"; revision: number }
  | { type: "session-revoked"; sessionHash: string }
  | { type: "state-changed"; mode: AuthMode; required: boolean; revision: number };

interface StoredPassword {
  algorithm: "scrypt";
  N: number;
  r: number;
  p: number;
  keyLength: number;
  salt: string;
  hash: string;
}

interface StoredSession {
  idHash: string;
  expiresAt: number;
}

interface StoredMachineToken {
  id: string;
  label: string;
  tokenHash: string;
  createdAt: number;
}

interface StoredAuth {
  version: 1;
  password?: StoredPassword;
  sessions: StoredSession[];
  machineTokens?: StoredMachineToken[];
}

export interface AuthRequestLike {
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string; encrypted?: boolean };
}

interface AuthOptions {
  dataDir: string;
  envSecret?: string;
  desktopToken?: string;
  /** 仅显式开启时才信任来自 loopback 反向代理的 X-Forwarded-* 头 */
  trustProxy?: boolean;
  /** 已在后端配置中明确允许的跨源开发地址（仅用于明确同源校验例外） */
  allowedOrigins?: string[];
}

const AUTH_FILE = "auth.json";
const SESSION_COOKIE = "sbot_session";
const HOST_SESSION_COOKIE = "__Host-sbot_session";
const REMEMBER_MAX_AGE = 30 * 24 * 60 * 60;
const MAX_PASSWORD_BYTES = 256;
const MIN_PASSWORD_LENGTH = 12;
// scrypt 存储参数；每次验证从记录读取参数，便于以后提高成本而无需迁移旧记录。
const SCRYPT_N = 65536;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LENGTH = 64;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_FAILURES = 5;

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const normalized = address.startsWith("::ffff:") ? address.slice(7) : address;
  return normalized === "127.0.0.1" || normalized === "::1";
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]" || hostname === "::1";
}

function parseHost(value: string | undefined): { host: string; hostname: string } | null {
  if (!value) return null;
  try {
    const parsed = new URL(`http://${value}`);
    return { host: parsed.host, hostname: parsed.hostname };
  } catch {
    return null;
  }
}

function scryptAsync(password: string, salt: Buffer, N: number, r: number, p: number, keyLength: number): Promise<Buffer> {
  return new Promise((resolvePromise, reject) => {
    scryptCallback(password, salt, keyLength, { N, r, p, maxmem: 256 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error);
      else resolvePromise(key as Buffer);
    });
  });
}

function digestToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function parseCookies(header: string | undefined): Map<string, string> {
  const result = new Map<string, string>();
  if (!header) return result;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) result.set(name, value);
  }
  return result;
}

function isStoredPassword(value: unknown): value is StoredPassword {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<StoredPassword>;
  return (
    candidate.algorithm === "scrypt" &&
    Number.isInteger(candidate.N) && (candidate.N as number) > 1 && (candidate.N as number) <= 2 ** 20 &&
    Number.isInteger(candidate.r) && (candidate.r as number) >= 1 && (candidate.r as number) <= 32 &&
    Number.isInteger(candidate.p) && (candidate.p as number) >= 1 && (candidate.p as number) <= 16 &&
    Number.isInteger(candidate.keyLength) && (candidate.keyLength as number) >= 16 && (candidate.keyLength as number) <= 128 &&
    typeof candidate.salt === "string" && typeof candidate.hash === "string"
  );
}

function isStoredSession(value: unknown): value is StoredSession {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<StoredSession>;
  return typeof candidate.idHash === "string" && /^[0-9a-f]{64}$/.test(candidate.idHash) &&
    typeof candidate.expiresAt === "number" && Number.isFinite(candidate.expiresAt);
}

function isStoredMachineToken(value: unknown): value is StoredMachineToken {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<StoredMachineToken>;
  return typeof candidate.id === "string" && typeof candidate.label === "string" &&
    typeof candidate.tokenHash === "string" && /^[0-9a-f]{64}$/.test(candidate.tokenHash) &&
    typeof candidate.createdAt === "number" && Number.isFinite(candidate.createdAt);
}

export class AuthService {
  private readonly file: string;
  private readonly envSecret?: string;
  private readonly desktopToken?: string;
  private readonly trustProxy: boolean;
  private readonly allowedOrigins: Set<string>;
  private mode: AuthMode = "open";
  private password?: StoredPassword;
  /** 记住登录的会话摘要，持久化到 auth.json */
  private readonly storedSessions = new Map<string, StoredSession>();
  /** 本次启动的临时会话与环境变量模式会话，仅驻内存 */
  private readonly ephemeralSessions = new Map<string, { expiresAt: number }>();
  /** 本机桌面为远程服务器生成的长期访问令牌，仅存摘要 */
  private readonly machineTokens = new Map<string, StoredMachineToken>();
  private revision = 0;
  private loaded = false;
  private readonly listeners = new Set<(event: AuthChangeEvent) => void>();
  private readonly failures = new Map<string, number[]>();
  private queue: Promise<unknown> = Promise.resolve();
  private activeVerifications = 0;
  private readonly verificationWaiters: Array<() => void> = [];

  constructor(options: AuthOptions) {
    this.file = join(resolve(options.dataDir), AUTH_FILE);
    this.envSecret = options.envSecret || undefined;
    this.desktopToken = options.desktopToken || undefined;
    this.trustProxy = options.trustProxy === true;
    this.allowedOrigins = new Set(options.allowedOrigins ?? []);
  }

  async init(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    if (this.envSecret) {
      this.mode = "environment";
      return;
    }
    await this.loadLocal();
  }

  private async loadLocal(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.mode = "open";
        return;
      }
      this.mode = "locked";
      return;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<StoredAuth>;
      if (parsed.version !== 1 || !Array.isArray(parsed.sessions)) throw new Error("invalid shape");
      if (parsed.password !== undefined && !isStoredPassword(parsed.password)) throw new Error("invalid password");
      if (!parsed.sessions.every(isStoredSession)) throw new Error("invalid session");
      if (parsed.machineTokens !== undefined && (!Array.isArray(parsed.machineTokens) || !parsed.machineTokens.every(isStoredMachineToken))) throw new Error("invalid machine token");
      const now = Date.now();
      this.password = parsed.password;
      this.storedSessions.clear();
      for (const session of parsed.sessions) if (session.expiresAt > now) this.storedSessions.set(session.idHash, session);
      this.machineTokens.clear();
      for (const token of parsed.machineTokens ?? []) this.machineTokens.set(token.tokenHash, token);
      this.mode = this.password ? "password" : "open";
    } catch {
      this.password = undefined;
      this.storedSessions.clear();
      this.machineTokens.clear();
      this.mode = "locked";
    }
  }

  get authRequired(): boolean {
    return this.mode !== "open";
  }

  get currentMode(): AuthMode {
    return this.mode;
  }

  get currentRevision(): number {
    return this.revision;
  }

  onChange(listener: (event: AuthChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: AuthChangeEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // 监听器失败不影响已提交的认证状态
      }
    }
  }

  private isDesktopRequest(req: AuthRequestLike): boolean {
    const token = this.desktopToken;
    if (!token) return false;
    const header = firstHeader(req.headers["x-sbot-desktop-token"]);
    if (typeof header !== "string" || !sameSecret(header, token)) return false;
    return this.isDirectLocalRequest(req);
  }

  /** 私有桌面头只在真正经 loopback 直连、且未被任何代理改写的请求上生效。 */
  private isDirectLocalRequest(req: AuthRequestLike): boolean {
    if (!isLoopbackAddress(req.socket?.remoteAddress)) return false;
    if (req.headers["x-forwarded-for"] || req.headers["x-forwarded-proto"] || req.headers["x-forwarded-host"] || req.headers.forwarded) return false;
    const host = parseHost(firstHeader(req.headers.host));
    return !!host && isLoopbackHostname(host.hostname);
  }

  private transport(req: AuthRequestLike): { secure: boolean; protocol: "http" | "https"; host?: string } {
    const encrypted = req.socket?.encrypted === true;
    const remoteLoopback = isLoopbackAddress(req.socket?.remoteAddress);
    const forwardedProto = firstHeader(req.headers["x-forwarded-proto"])?.split(",")[0]?.trim().toLowerCase();
    const forwardedHost = firstHeader(req.headers["x-forwarded-host"])?.split(",")[0]?.trim();
    const proxyTrusted = this.trustProxy && remoteLoopback && (forwardedProto || forwardedHost);
    const protocol: "http" | "https" = encrypted || (proxyTrusted && forwardedProto === "https") ? "https" : "http";
    const host = proxyTrusted && forwardedHost ? forwardedHost : firstHeader(req.headers.host);
    const parsedHost = parseHost(host);
    const directLocal = this.isDirectLocalRequest(req);
    // 本机开发代理（例如 Vite）或本机 HTTP 代理：连接、Host 与转发来源均为 loopback 时仍在可信本机内。
    const forwardedFor = firstHeader(req.headers["x-forwarded-for"]);
    const forwardedLoopback = !forwardedFor || forwardedFor.split(",").map((v) => v.trim()).filter(Boolean).every(isLoopbackAddress);
    const localProxy = remoteLoopback && !!parsedHost && isLoopbackHostname(parsedHost.hostname) && forwardedLoopback;
    const secure = protocol === "https" || directLocal || localProxy;
    return { secure, protocol, host: parsedHost?.host };
  }

  isSecureRequest(req: AuthRequestLike): boolean {
    return this.transport(req).secure;
  }

  /** 网页登录/退出与敏感写操作的同源校验；完全匹配协议、主机与端口。 */
  isSameOrigin(req: AuthRequestLike): boolean {
    const origin = firstHeader(req.headers.origin);
    if (!origin) return false;
    const info = this.transport(req);
    if (!info.host) return false;
    try {
      const parsed = new URL(origin);
      if (this.allowedOrigins.has(parsed.origin)) return true;
      return parsed.origin === `${info.protocol}://${info.host}`;
    } catch {
      return false;
    }
  }

  private sessionTokenFrom(req: AuthRequestLike): string | null {
    const cookies = parseCookies(firstHeader(req.headers.cookie));
    const secure = this.transport(req).protocol === "https";
    return cookies.get(secure ? HOST_SESSION_COOKIE : SESSION_COOKIE) ?? cookies.get(SESSION_COOKIE) ?? null;
  }

  /** 判断请求是否为可信桌面私有通道（用于管理路由）。 */
  isDesktopAdmin(req: AuthRequestLike): boolean {
    return this.isDesktopRequest(req);
  }

  authenticate(req: AuthRequestLike, querySecret?: string | null): AuthPrincipal | null {
    if (this.isDesktopRequest(req)) return { kind: "desktop", method: "desktop" };
    if (this.mode === "open") return { kind: "open", method: "open" };
    if (this.mode === "locked") return null;
    if (this.mode === "environment" && this.envSecret) {
      if (verifySecret(firstHeader(req.headers.authorization), querySecret, this.envSecret)) {
        return { kind: "environment", method: "environment" };
      }
      const envToken = this.sessionTokenFrom(req);
      if (envToken) {
        const envHash = digestToken(envToken);
        const envSession = this.ephemeralSessions.get(envHash);
        if (envSession && envSession.expiresAt > Date.now()) {
          return { kind: "session", method: "session", sessionHash: envHash, expiresAt: envSession.expiresAt, persistent: false };
        }
      }
    }
    if (this.mode === "password") {
      const authorization = firstHeader(req.headers.authorization) || "";
      const bearer = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
      if (bearer) {
        const tokenHash = digestToken(bearer);
        if (this.machineTokens.has(tokenHash)) return { kind: "machine", method: "machine", tokenHash };
      }
      const token = this.sessionTokenFrom(req);
      if (!token) return null;
      const idHash = digestToken(token);
      const now = Date.now();
      const stored = this.storedSessions.get(idHash);
      if (stored && stored.expiresAt > now) {
        return { kind: "session", method: "session", sessionHash: idHash, expiresAt: stored.expiresAt, persistent: true };
      }
      const ephemeral = this.ephemeralSessions.get(idHash);
      if (ephemeral && ephemeral.expiresAt > now) {
        return { kind: "session", method: "session", sessionHash: idHash, expiresAt: ephemeral.expiresAt, persistent: false };
      }
    }
    return null;
  }

  status(req: AuthRequestLike, querySecret?: string | null): AuthStatus {
    const transport = this.transport(req);
    const admin = this.isDesktopRequest(req);
    const principal = this.authenticate(req, querySecret);
    const method = principal?.method ?? (admin ? "desktop" : "open");
    const mode = this.mode;
    // HTTP 与 HTTPS 均可登录；secure 仅表示传输是否加密，HTTPS 下 Cookie 才带 Secure。
    const canLogin = mode === "password" || mode === "environment";
    return {
      required: this.authRequired,
      mode,
      authenticated: !!principal,
      method,
      secure: transport.secure,
      canManage: admin && mode !== "environment",
      canLogin,
      canLogout: principal?.kind === "session",
      machineTokenCount: this.machineTokens.size,
    };
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  private async writeStored(password: StoredPassword | undefined, sessions: StoredSession[], machineTokens: StoredMachineToken[]): Promise<void> {
    const payload: StoredAuth = { version: 1, ...(password ? { password } : {}), sessions, ...(machineTokens.length ? { machineTokens } : {}) };
    const dir = dirname(this.file);
    const tmp = `${this.file}.${randomBytes(6).toString("hex")}.tmp`;
    await mkdir(dir, { recursive: true });
    await writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await chmod(tmp, 0o600).catch(() => undefined);
    await rename(tmp, this.file);
    await chmod(this.file, 0o600).catch(() => undefined);
  }

  private validatePassword(password: unknown): string {
    if (typeof password !== "string" || password.length === 0) {
      throw new AuthError(400, "请输入访问密码", "PASSWORD_REQUIRED");
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new AuthError(400, `访问密码至少 ${MIN_PASSWORD_LENGTH} 个字符`, "PASSWORD_TOO_SHORT");
    }
    if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
      throw new AuthError(400, "访问密码过长", "PASSWORD_TOO_LONG");
    }
    return password;
  }

  private async hashPassword(password: string): Promise<StoredPassword> {
    const salt = randomBytes(16);
    const hash = await scryptAsync(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P, SCRYPT_KEY_LENGTH);
    return {
      algorithm: "scrypt",
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      keyLength: SCRYPT_KEY_LENGTH,
      salt: salt.toString("base64"),
      hash: hash.toString("base64"),
    };
  }

  /** 限制并行 scrypt 计算数量，避免未认证请求耗尽内存；等待者不持有密码副本以外的资源。 */
  private async withVerificationSlot<T>(work: () => Promise<T>): Promise<T> {
    while (this.activeVerifications >= 2) {
      await new Promise<void>((resolveWait) => this.verificationWaiters.push(resolveWait));
    }
    this.activeVerifications += 1;
    try {
      return await work();
    } finally {
      this.activeVerifications -= 1;
      this.verificationWaiters.shift()?.();
    }
  }

  private async verifyPassword(password: string, stored: StoredPassword): Promise<boolean> {
    try {
      const salt = Buffer.from(stored.salt, "base64");
      const expected = Buffer.from(stored.hash, "base64");
      const actual = await scryptAsync(password, salt, stored.N, stored.r, stored.p, stored.keyLength);
      return actual.length === expected.length && timingSafeEqual(actual, expected);
    } catch {
      return false;
    }
  }

  /** 设置或修改本地访问密码。仅桌面私有通道调用；成功后所有网页会话立即失效。 */
  setPassword(password: unknown): Promise<void> {
    return this.enqueue(async () => {
      if (this.mode === "environment") {
        throw new AuthError(409, "访问密码由环境变量 SBOT_SECRET 管理", "ENV_MANAGED");
      }
      const value = this.validatePassword(password);
      const stored = await this.hashPassword(value);
      await this.writeStored(stored, [], []);
      this.password = stored;
      this.mode = "password";
      this.storedSessions.clear();
      this.machineTokens.clear();
      this.ephemeralSessions.clear();
      this.revision += 1;
      this.emit({ type: "revoked-all", revision: this.revision });
      this.emit({ type: "state-changed", mode: this.mode, required: true, revision: this.revision });
    });
  }

  /** 清除本地访问密码并恢复未设密码模式。FRP 配置不会被改动。 */
  clearPassword(): Promise<void> {
    return this.enqueue(async () => {
      if (this.mode === "environment") {
        throw new AuthError(409, "访问密码由环境变量 SBOT_SECRET 管理", "ENV_MANAGED");
      }
      await this.writeStored(undefined, [], []);
      this.password = undefined;
      this.mode = "open";
      this.storedSessions.clear();
      this.machineTokens.clear();
      this.ephemeralSessions.clear();
      this.revision += 1;
      this.emit({ type: "revoked-all", revision: this.revision });
      this.emit({ type: "state-changed", mode: this.mode, required: false, revision: this.revision });
    });
  }

  private rateLimitKey(req: AuthRequestLike): string {
    const remote = req.socket?.remoteAddress || "unknown";
    if (this.trustProxy && isLoopbackAddress(req.socket?.remoteAddress)) {
      const forwarded = firstHeader(req.headers["x-forwarded-for"])?.split(",")[0]?.trim();
      if (forwarded) return forwarded;
    }
    return remote;
  }

  checkLoginAllowed(key: string): void {
    const now = Date.now();
    const recent = (this.failures.get(key) ?? []).filter((time) => now - time < RATE_WINDOW_MS);
    if (recent.length >= RATE_MAX_FAILURES) {
      const retryAfter = Math.max(1, Math.ceil((RATE_WINDOW_MS - (now - recent[0])) / 1000));
      throw new AuthError(429, "尝试次数过多，请稍后再试", "TOO_MANY_ATTEMPTS", retryAfter);
    }
    this.failures.set(key, recent);
  }

  private recordFailure(key: string): void {
    const now = Date.now();
    if (this.failures.size > 1024 && !this.failures.has(key)) {
      for (const [oldKey, times] of this.failures) {
        if (!times.some((time) => now - time < RATE_WINDOW_MS)) this.failures.delete(oldKey);
      }
    }
    const recent = (this.failures.get(key) ?? []).filter((time) => now - time < RATE_WINDOW_MS);
    recent.push(now);
    this.failures.set(key, recent);
  }

  /**
   * 网页密码登录。密码验证在密码修改前开始、修改完成后才完成时，会因 revision 改变而拒绝签发会话。
   * 返回值仅在记住登录时含持久 Cookie 标记；调用方只通过 HttpOnly Cookie 下发令牌。
   */
  async login(password: unknown, remember: boolean, req: AuthRequestLike): Promise<{ token: string; persistent: boolean; expiresAt: number }> {
    if (this.mode === "open") throw new AuthError(409, "当前未设置访问密码", "AUTH_NOT_REQUIRED");
    if (this.mode === "locked") throw new AuthError(423, "访问密码配置损坏，请在桌面端重置", "AUTH_LOCKED");
    const rateKey = this.rateLimitKey(req);
    this.checkLoginAllowed(rateKey);
    if (typeof password !== "string" || password.length === 0) {
      this.recordFailure(rateKey);
      throw new AuthError(400, "访问密码错误", "INVALID_PASSWORD");
    }
    if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
      this.recordFailure(rateKey);
      throw new AuthError(400, "访问密码错误", "INVALID_PASSWORD");
    }
    const expectedRevision = this.revision;
    const expectedMode = this.mode;
    let verified = false;
    if (this.mode === "environment" && this.envSecret) {
      verified = sameSecret(password, this.envSecret);
    } else if (this.mode === "password" && this.password) {
      const stored = this.password;
      verified = await this.withVerificationSlot(() => this.verifyPassword(password, stored));
    }
    if (!verified) {
      this.recordFailure(rateKey);
      throw new AuthError(401, "访问密码错误", "INVALID_PASSWORD");
    }
    return this.enqueue(async () => {
      if (this.revision !== expectedRevision || this.mode !== expectedMode) {
        throw new AuthError(401, "访问密码已变更，请重新登录", "AUTH_CHANGED");
      }
      const token = randomBytes(32).toString("base64url");
      const idHash = digestToken(token);
      const persistent = this.mode === "password" && remember;
      const expiresAt = Date.now() + (persistent ? REMEMBER_MAX_AGE * 1000 : 12 * 60 * 60 * 1000);
      if (persistent) {
        const next = [...this.storedSessions.values()].filter((s) => s.expiresAt > Date.now());
        next.push({ idHash, expiresAt });
        try {
          await this.writeStored(this.password, next, [...this.machineTokens.values()]);
        } catch {
          throw new AuthError(500, "无法保存登录状态", "AUTH_STORAGE_FAILED");
        }
        this.storedSessions.clear();
        for (const session of next) this.storedSessions.set(session.idHash, session);
      } else {
        this.ephemeralSessions.set(idHash, { expiresAt });
      }
      this.failures.delete(rateKey);
      return { token, persistent, expiresAt };
    });
  }

  /** 为另一台 Sbot 服务器生成远程访问令牌；明文只返回这一次，存储仅有 SHA-256 摘要。 */
  createMachineToken(label: unknown): Promise<{ token: string; label: string; count: number }> {
    return this.enqueue(async () => {
      if (this.mode !== "password" || !this.password) {
        throw new AuthError(409, "仅在本地访问密码模式下可生成服务器令牌", "MACHINE_TOKEN_UNAVAILABLE");
      }
      const cleanLabel = typeof label === "string" ? label.trim().slice(0, 80) : "";
      const token = `sbot_${randomBytes(32).toString("base64url")}`;
      const record: StoredMachineToken = {
        id: randomBytes(8).toString("hex"),
        label: cleanLabel || "服务器",
        tokenHash: digestToken(token),
        createdAt: Date.now(),
      };
      const next = [...this.machineTokens.values(), record];
      await this.writeStored(this.password, [...this.storedSessions.values()], next);
      this.machineTokens.set(record.tokenHash, record);
      return { token, label: record.label, count: this.machineTokens.size };
    });
  }

  async logout(token: string | null): Promise<void> {
    if (!token) return;
    const idHash = digestToken(token);
    await this.enqueue(async () => {
      let changed = false;
      if (this.storedSessions.has(idHash)) {
        const next = [...this.storedSessions.values()].filter((s) => s.idHash !== idHash && s.expiresAt > Date.now());
        await this.writeStored(this.password, next, [...this.machineTokens.values()]);
        this.storedSessions.clear();
        for (const session of next) this.storedSessions.set(session.idHash, session);
        changed = true;
      }
      if (this.ephemeralSessions.delete(idHash)) changed = true;
      if (changed) this.emit({ type: "session-revoked", sessionHash: idHash });
    });
  }

  sessionCookieFor(req: AuthRequestLike, token: string, persistent: boolean, expiresAt: number): AuthCookieOptions {
    const secureCookie = this.transport(req).protocol === "https";
    return {
      name: secureCookie ? HOST_SESSION_COOKIE : SESSION_COOKIE,
      value: token,
      ...(persistent ? { maxAge: Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)) } : {}),
      secure: secureCookie,
    };
  }

  clearCookieFor(req: AuthRequestLike): AuthCookieOptions {
    const secureCookie = this.transport(req).protocol === "https";
    return { name: secureCookie ? HOST_SESSION_COOKIE : SESSION_COOKIE, value: "", maxAge: 0, secure: secureCookie };
  }

  cookieHeader(cookie: AuthCookieOptions): string {
    const parts = [`${cookie.name}=${cookie.value}`, "Path=/", "HttpOnly", "SameSite=Strict"];
    if (cookie.maxAge !== undefined) parts.push(`Max-Age=${cookie.maxAge}`);
    if (cookie.secure) parts.push("Secure");
    return parts.join("; ");
  }

  sessionTokenFromRequest(req: AuthRequestLike): string | null {
    return this.sessionTokenFrom(req);
  }

}
