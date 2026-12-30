import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import type { SbotService } from "@sbot/bot-core";
import type { HealthResponse, WatchEvent } from "@sbot/protocol";
import { installErrorHandler } from "./errors.ts";
import { AuthService } from "./auth.ts";
import { registerAuthRoutes } from "./routes/auth.ts";
import { registerRoutes } from "./routes.ts";
import { attachAggregateWatch } from "./watchAggregate.ts";
import { PrefsStore } from "./prefs.ts";
import { UserTodoStore } from "./userTodos.ts";
import { ServerRegistry } from "./serverRegistry.ts";
import { listServerViews, registerServerRoutes } from "./serverRoutes.ts";
import { FrpService } from "./frp.ts";
import { registerFrpRoutes } from "./routes/frp.ts";
import { registerDesktopUpdateRoutes } from "./desktopUpdate.ts";

export const VERSION = process.env.SBOT_VERSION || "0.1.27";
export const DEFAULT_PORT = 7268;
/** 旧版本默认端口：仅用于启动时把指向旧本机地址的服务器记录迁移到当前本机地址 */
export const LEGACY_DEFAULT_PORT = 37459;
export const DEFAULT_HOST = "127.0.0.1";
// 以源码位置为准定位默认数据目录与 web dist，不依赖进程 cwd（npm workspace 脚本的 cwd 是包目录）
const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DATA_DIR = resolve(MODULE_DIR, "../../../sbot-data");
const DEFAULT_STATIC_DIR = resolve(MODULE_DIR, "../../web/dist");
export const DEFAULT_CORS_ORIGINS = [
  "http://127.0.0.1:7269",
  "http://localhost:7269",
];

export interface BackendOptions {
  port?: number;
  host?: string;
  dataDir?: string;
  secret?: string;
  /** 静态目录（web dist）。null 表示不托管静态文件 */
  staticDir?: string | null;
  corsOrigins?: string[];
  /** false 关闭请求日志（测试用） */
  logger?: boolean;
  /** 桌面临时更新私有桥令牌（仅由 Electron 主进程经环境变量传入；未提供时不注册桌面路由） */
  desktopToken?: string;
  /** 显式信任来自 loopback 反向代理的 X-Forwarded-* 头（用于 HTTPS 终止代理） */
  trustProxy?: boolean;
}

export interface ResolvedOptions {
  port: number;
  host: string;
  dataDir: string;
  secret?: string;
  staticDir: string | null;
  corsOrigins: string[];
  logger: boolean;
  desktopToken?: string;
  trustProxy: boolean;
}

export function resolveOptions(options: BackendOptions = {}): ResolvedOptions {
  const port = options.port ?? (Number(process.env.SBOT_PORT) || DEFAULT_PORT);
  const host = options.host ?? (process.env.SBOT_HOST || DEFAULT_HOST);
  const dataDir = resolve(options.dataDir ?? (process.env.SBOT_DATA_DIR || DEFAULT_DATA_DIR));
  const secret = options.secret ?? (process.env.SBOT_SECRET || undefined);
  const staticDirSource =
    options.staticDir !== undefined
      ? options.staticDir
      : (process.env.SBOT_STATIC_DIR || DEFAULT_STATIC_DIR);
  const staticDir = staticDirSource === null || staticDirSource === "" ? null : resolve(staticDirSource);
  const corsOrigins = options.corsOrigins ?? DEFAULT_CORS_ORIGINS;
  const logger = options.logger ?? true;
  const desktopToken = options.desktopToken ?? (process.env.SBOT_DESKTOP_TOKEN || undefined);
  const trustProxy = options.trustProxy ?? /^(1|true|yes)$/i.test(process.env.SBOT_TRUST_PROXY || "");
  return { port, host, dataDir, secret: secret || undefined, staticDir, corsOrigins, logger, desktopToken: desktopToken || undefined, trustProxy };
}

/** 日志脱敏：URL 查询串中的 secret 参数值替换为 ***（不隐藏参数名与路径）。 */
export function redactSecretInUrl(url: string): string {
  return url.replace(/([?&])(secret)=([^&#]*)/gi, (_match, sep: string, name: string) => `${sep}${name}=***`);
}

function serverId(dataDir: string, host: string, port: number): string {
  return createHash("sha256").update(`${host}:${port}:${dataDir}`).digest("hex").slice(0, 12);
}

/**
 * 创建 Fastify 应用（不 listen）。用于生产入口与测试注入 service。
 */
export async function createApp(service: SbotService, options: BackendOptions = {}): Promise<FastifyInstance> {
  const opts = resolveOptions(options);

  const app = Fastify({
    logger: opts.logger
      ? {
          level: process.env.SBOT_LOG_LEVEL || "info",
          serializers: {
            // 访问日志不记录凭据：去掉 URL 查询串里的 secret 值（保留路径与参数名）
            req(request: {
              method?: string;
              url?: string;
              hostname?: string;
              ip?: string;
              socket?: { remoteAddress?: string; remotePort?: number };
            }) {
              return {
                method: request.method,
                url: redactSecretInUrl(request.url ?? ""),
                host: request.hostname,
                remoteAddress: request.ip ?? request.socket?.remoteAddress,
                remotePort: request.socket?.remotePort,
              };
            },
          },
        }
      : false,
    bodyLimit: 10 * 1024 * 1024,
    trustProxy: false,
    // 请求体校验只检查类型，不做隐式转换，也不删除未声明字段
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });

  installErrorHandler(app);

  // CORS：开发时 Web 跑在 7269，直连 7268；生产同源不需要但无害。
  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      if (opts.corsOrigins.includes(origin)) return cb(null, true);
      return cb(null, false);
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Authorization", "Content-Type", "X-Sbot-Client"],
    credentials: true,
    maxAge: 600,
  });

  await app.register(multipart, {
    limits: {
      fileSize: 50 * 1024 * 1024,
      files: 20,
      fields: 50,
    },
  });

  const selfId = service.getServerId?.() || serverId(opts.dataDir, opts.host, opts.port);
  const selfHostname = hostname();

  // 访问认证：环境变量 SBOT_SECRET 优先且只读；否则用本地密码；均未设置时保持原来的免密模式。
  // /api/health 与认证入口保持公开，静态页面壳公开以显示登录页；其余 API 与附件统一鉴权。
  const auth = new AuthService({
    dataDir: opts.dataDir,
    envSecret: opts.secret,
    desktopToken: opts.desktopToken,
    trustProxy: opts.trustProxy,
    allowedOrigins: opts.corsOrigins,
  });
  await auth.init();
  registerAuthRoutes(app, auth);
  app.addHook("onRequest", async (req, reply) => {
    if (req.method === "OPTIONS") return;
    const pathname = req.url.split("?")[0] || "/";
    if (!pathname.startsWith("/api/")) return;
    if (pathname === "/api/auth/logout") {
      liveSockets.delete(req.socket);
      return;
    }
    if (pathname === "/api/health" || pathname === "/api/auth/status" || pathname === "/api/auth/login") return;
    const query = (req.query as { secret?: string } | undefined)?.secret;
    const principal = auth.authenticate(req, typeof query === "string" ? query : undefined);
    if (!principal) return reply.code(401).send({ error: "unauthorized", code: "UNAUTHORIZED" });
    if (principal.kind === "session" && req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS" && !auth.isSameOrigin(req)) {
      return reply.code(403).send({ error: "请从当前页面操作", code: "CROSS_ORIGIN" });
    }
    trackSocket(req, reply, principal);
  });

  // 改密/清除时除关闭 watch 外，也中断仍占用旧会话的长响应（例如附件下载）。
  const liveSockets = new Map<import("node:net").Socket, { kind: string; sessionHash?: string }>();
  const trackSocket = (
    req: { socket: import("node:net").Socket },
    reply: { raw: import("node:http").ServerResponse },
    principal: { kind: string; sessionHash?: string },
  ) => {
    const socket = req.socket;
    if (!socket || principal.kind === "desktop") return;
    liveSockets.set(socket, { kind: principal.kind, sessionHash: principal.sessionHash });
    const release = () => liveSockets.delete(socket);
    reply.raw.once("finish", release);
    reply.raw.once("close", release);
    socket.once("close", release);
  };
  auth.onChange((event) => {
    if (event.type === "session-revoked") {
      for (const [socket, principal] of liveSockets) {
        if (principal.kind === "session" && principal.sessionHash === event.sessionHash) socket.destroy();
      }
      return;
    }
    if (event.type === "revoked-all" || event.type === "state-changed") {
      for (const [socket, principal] of liveSockets) {
        if (principal.kind !== "desktop") socket.destroy();
      }
    }
  });

  // 健康检查（免鉴权）
  app.get("/api/health", async () => {
    const health: HealthResponse = {
      ok: true,
      name: "sbot-backend",
      version: VERSION,
      hostname: selfHostname,
      serverId: selfId,
      platform: process.platform,
      time: new Date().toISOString(),
      features: ["messageNotes", "multiQuote", "quoteAnnotated"],
    };
    return health;
  });

  registerRoutes(app, service);
  registerDesktopUpdateRoutes(app, service, { token: opts.desktopToken });

  // 内网穿透（frp）：直连后端托管 frpc 进程；listen 后注入实际端口并自动拉起 enabled 配置
  const frpListeners = new Set<(event: WatchEvent) => void>();
  let frpSeq = service.currentSeq?.() ?? 0;
  const frp = new FrpService(opts.dataDir, {
    localPort: opts.port,
    authRequired: auth.authRequired,
    logInfo: (message) => app.log.info({ event: "frp" }, message),
    onChanged: (view) => {
      frpSeq = Math.max(frpSeq, service.currentSeq?.() ?? 0) + 1;
      const event = { seq: frpSeq, type: "frp.updated", frp: view } as WatchEvent;
      for (const listener of [...frpListeners]) {
        try {
          listener(event);
        } catch {
          // 监听器异常不影响服务
        }
      }
    },
  });
  registerFrpRoutes(app, frp);
  app.addHook("onListen", async () => {
    const address = app.server.address();
    const port = typeof address === "object" && address !== null ? address.port : opts.port;
    await frp.initialize(port, auth.authRequired);
    auth.onChange(() => frp.setAuthRequired(auth.authRequired));
  });

  // 多后端：服务器登记表、客户端偏好与远程代理
  // 升级兼容：旧版默认端口 37459 的本机地址迁移到新默认地址 127.0.0.1:7268；
  // 若当前后端本身就在该地址（loopback 监听 7268），迁移后的条目即本机自身，由「本机服务」条目代表。
  const loopbackHosts = new Set(["127.0.0.1", "localhost", "::1", "0.0.0.0", "::"]);
  const selfOrigins = loopbackHosts.has(opts.host)
    ? [
        `http://127.0.0.1:${opts.port}`,
        `http://localhost:${opts.port}`,
        `http://[::1]:${opts.port}`,
      ]
    : [];
  const registry = new ServerRegistry(opts.dataDir, {
    selfName: "本机服务",
    selfSecret: opts.secret,
    localDefaultOrigin: `http://127.0.0.1:${DEFAULT_PORT}`,
    legacyLocalOrigins: [
      `http://127.0.0.1:${LEGACY_DEFAULT_PORT}`,
      `http://localhost:${LEGACY_DEFAULT_PORT}`,
      `http://[::1]:${LEGACY_DEFAULT_PORT}`,
    ],
    selfOrigins,
  });
  await registry.start(selfId);
  const prefs = new PrefsStore(opts.dataDir);
  await prefs.start();
  const todos = new UserTodoStore(opts.dataDir);
  await todos.start();
  const serverCtx = {
    registry,
    prefs,
    todos,
    serverId: selfId,
    selfHostname,
    selfVersion: VERSION,
    selfSecret: opts.secret,
    localPasswordActive: auth.currentMode === "password" || auth.currentMode === "locked",
  };
  registerServerRoutes(app, serverCtx);

  // 静态资源（web dist）+ SPA fallback
  const staticDir = opts.staticDir;
  if (staticDir && existsSync(staticDir) && existsSync(resolve(staticDir, "index.html"))) {
    await app.register(fastifyStatic, {
      root: staticDir,
      prefix: "/",
      wildcard: true,
      index: ["index.html"],
      cacheControl: false,
      setHeaders: (res, filePath) => {
        const normalized = filePath.replace(/\\/g, "/");
        // index.html 每次更新都应重新校验；带哈希的构建产物可长期缓存。
        if (normalized.endsWith("/index.html") || !normalized.includes("/assets/")) {
          res.setHeader("Cache-Control", "no-cache");
        } else {
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        }
      },
    });
    app.setNotFoundHandler((req, reply) => {
      const pathname = req.url.split("?")[0] || "/";
      if (pathname.startsWith("/api/")) {
        return reply.code(404).send({ error: "not_found", code: "NOT_FOUND" });
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        return reply.code(404).send({ error: "not_found", code: "NOT_FOUND" });
      }
      reply.header("Cache-Control", "no-cache");
      return reply.type("text/html; charset=utf-8").sendFile("index.html");
    });
  } else {
    app.setNotFoundHandler((req, reply) => {
      return reply.code(404).send({ error: "not_found", code: "NOT_FOUND" });
    });
  }

  // WebSocket watch（本机 + 各远程后端汇聚）+ 关闭时清理
  const cleanupWatch = attachAggregateWatch(
    app,
    {
      subscribe: (listener) => {
        const unsubscribe = service.subscribe((event) => {
          if (event.seq > frpSeq) frpSeq = event.seq;
          listener(event);
        });
        frpListeners.add(listener);
        return () => {
          unsubscribe();
          frpListeners.delete(listener);
        };
      },
    },
    {
      auth,
      serverId: selfId,
      listServers: () => listServerViews(serverCtx),
      resolveRemote: (id) => registry.byId(id),
      onRegistryChange: (listener) => registry.onChange(listener),
      log: app.log,
    },
  );
  app.addHook("onClose", async () => {
    cleanupWatch();
    await frp.dispose();
    await registry.stop();
  });

  return app;
}
