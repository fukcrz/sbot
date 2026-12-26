import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { SbotService } from "@sbot/bot-core";

const TOKEN_HEADER = "x-sbot-desktop-token";

function tokenMatches(got: unknown, expected: string): boolean {
  if (typeof got !== "string" || got.length === 0) return false;
  const a = Buffer.from(got, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * 桌面壳内部私有桥：仅在 Electron 主进程拉起后端并注入随机令牌时注册。
 * 只提供只读空闲查询与重启核验后的可见消息追加；不提供任何安装/重启/下载触发接口。
 */
export function registerDesktopUpdateRoutes(
  app: FastifyInstance,
  service: SbotService,
  options: { token?: string },
): void {
  const token = typeof options.token === "string" ? options.token : "";
  if (!token) return;

  const guard = async (req: FastifyRequest, reply: FastifyReply) => {
    const address = req.socket.remoteAddress || "";
    const normalized = address.startsWith("::ffff:") ? address.slice(7) : address;
    const loopback = normalized === "127.0.0.1" || normalized === "::1";
    const forwarded = req.headers["x-forwarded-for"] || req.headers["x-forwarded-proto"] || req.headers["x-forwarded-host"] || req.headers.forwarded;
    const host = String(req.headers.host || "");
    const localHost = /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host);
    if (loopback && !forwarded && localHost && tokenMatches(req.headers[TOKEN_HEADER], token)) return;
    return reply.code(403).send({
      error: "desktop_token_required",
      message: "仅本机桌面客户端可访问",
    });
  };

  app.get("/__desktop/update/idle", { preHandler: guard }, async () => {
    return service.getDesktopActivity();
  });

  app.post<{ Body: { botId?: string; text?: string; requestId?: string } }>(
    "/__desktop/update/notice",
    { preHandler: guard },
    async (req, reply) => {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const botId = typeof body.botId === "string" ? body.botId.trim() : "";
      const text = typeof body.text === "string" ? body.text.trim() : "";
      const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";
      if (!botId || !text || !requestId) {
        return reply.code(400).send({ error: "bad_request", message: "botId/text/requestId 不能为空" });
      }
      try {
        const result = await service.appendDesktopNotice(botId, { text, requestId });
        return { ok: true, messageId: result.messageId };
      } catch (error) {
        return reply.code(404).send({
          error: "notice_failed",
          message: String(error instanceof Error ? error.message : error),
        });
      }
    },
  );
}
