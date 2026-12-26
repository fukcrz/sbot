import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AuthStatus } from "@sbot/protocol";
import { AuthError, type AuthService } from "../auth.ts";

function noStore(reply: FastifyReply): void {
  reply.header("Cache-Control", "no-store");
  reply.header("Pragma", "no-cache");
}

function requireJson(req: FastifyRequest): void {
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (!contentType.startsWith("application/json")) {
    throw new AuthError(415, "仅支持 JSON 请求", "UNSUPPORTED_MEDIA_TYPE");
  }
}

function privateRoute(app: FastifyInstance, auth: AuthService): void {
  // 私有管理接口只接受桌面主进程注入的令牌，且必须真正来自本机 loopback 直连。
  app.addHook("preHandler", async (req, reply) => {
    if (!req.url.startsWith("/__desktop/auth")) return;
    if (auth.isDesktopAdmin(req)) return;
    return reply.code(403).send({ error: "仅本机桌面客户端可访问", code: "DESKTOP_ADMIN_REQUIRED" });
  });
}

/** 公开认证入口 + 桌面私有密码管理入口。 */
export function registerAuthRoutes(app: FastifyInstance, auth: AuthService): void {
  privateRoute(app, auth);

  app.get("/api/auth/status", async (req, reply) => {
    noStore(reply);
    const query = (req.query as { secret?: string } | undefined)?.secret;
    const status: AuthStatus = auth.status(req, typeof query === "string" ? query : undefined);
    return status;
  });

  app.post("/api/auth/login", { bodyLimit: 4096 }, async (req, reply) => {
    noStore(reply);
    if (!auth.isSameOrigin(req)) {
      throw new AuthError(403, "请从当前页面登录", "CROSS_ORIGIN");
    }
    requireJson(req);
    if (!auth.isSecureRequest(req)) {
      throw new AuthError(426, "请通过 HTTPS 打开后再登录", "HTTPS_REQUIRED");
    }
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as { password?: unknown; remember?: unknown };
    try {
      const result = await auth.login(body.password, body.remember === true, req);
      reply.header("Set-Cookie", auth.cookieHeader(auth.sessionCookieFor(req, result.token, result.persistent, result.expiresAt)));
      const current = auth.status(req);
      return {
        status: { ...current, authenticated: true, method: "session" as const, canLogout: true },
        remembered: result.persistent,
      };
    } catch (error) {
      if (error instanceof AuthError && error.statusCode === 429 && error.retryAfter) {
        reply.header("Retry-After", String(error.retryAfter));
      }
      throw error;
    }
  });

  app.post("/api/auth/logout", { bodyLimit: 1024 }, async (req, reply) => {
    noStore(reply);
    if (!auth.isSameOrigin(req)) {
      throw new AuthError(403, "请从当前页面退出", "CROSS_ORIGIN");
    }
    const token = auth.sessionTokenFromRequest(req);
    await auth.logout(token);
    reply.header("Set-Cookie", auth.cookieHeader(auth.clearCookieFor(req)));
    return reply.code(204).send();
  });

  app.post("/__desktop/auth/password", { bodyLimit: 4096 }, async (req) => {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as { password?: unknown };
    await auth.setPassword(body.password);
    return { ok: true, status: auth.status(req) };
  });

  app.delete("/__desktop/auth/password", async (req) => {
    await auth.clearPassword();
    return { ok: true, status: auth.status(req) };
  });

  app.post<{ Body: { label?: unknown } }>("/__desktop/auth/machine-token", { bodyLimit: 4096 }, async (req) => {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as { label?: unknown };
    const result = await auth.createMachineToken(body.label);
    return { ok: true, ...result };
  });
}
