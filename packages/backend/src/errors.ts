import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

const CODE_STATUS: Record<string, number> = {
  NOT_FOUND: 404,
  BAD_REQUEST: 400,
  INVALID: 400,
  INVALID_INPUT: 400,
  VALIDATION: 400,
  CONFLICT: 409,
  ALREADY_EXISTS: 409,
  UNSUPPORTED: 400,
  FORBIDDEN: 403,
  UNAUTHORIZED: 401,
  TOO_LARGE: 413,
  RATE_LIMITED: 429,
};

export function statusFromError(err: unknown): number {
  const e = err as { statusCode?: unknown; status?: unknown; code?: unknown };
  if (typeof e?.statusCode === "number") return e.statusCode;
  if (typeof e?.status === "number") return e.status;
  if (typeof e?.code === "string" && CODE_STATUS[e.code] !== undefined) return CODE_STATUS[e.code]!;
  return 500;
}

export interface HttpError extends Error {
  statusCode?: number;
  code?: string;
  /** 由 httpError 显式创建：可带业务 code 与可读消息返回给客户端 */
  expose?: boolean;
}

export function httpError(statusCode: number, message: string, code?: string): HttpError {
  const err = new Error(message) as HttpError;
  err.statusCode = statusCode;
  err.expose = true;
  if (code) err.code = code;
  return err;
}

export function badRequest(message: string, code = "BAD_REQUEST"): Error {
  return httpError(400, message, code);
}

export function notFound(message = "not_found"): Error {
  return httpError(404, message, "NOT_FOUND");
}

export function requireObject(body: unknown, what = "请求体"): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw badRequest(`${what} 必须是 JSON 对象`);
  }
  return body as Record<string, unknown>;
}

export function installErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | Error, req: FastifyRequest, reply: FastifyReply) => {
    const status = Math.min(599, Math.max(400, statusFromError(err)));
    const code = (err as { code?: string }).code;
    // JSON Schema 校验失败：统一为业务 400（具体字段问题进 error 文本）
    if ((err as FastifyError).validation || (typeof code === "string" && code.startsWith("FST_ERR_VALIDATION"))) {
      req.log.info({ err: err.message }, "request validation failed");
      return reply.code(400).send({ error: `请求体无效：${(err as Error).message}`, code: "BAD_REQUEST" });
    }
    // 契约（docs/接口契约.md）：5xx 只返回 { error: "internal_error" }，细节只进日志。
    // 例外：经 httpError 显式标记 expose 且带业务 code 的上游/依赖失败（如 502 UNREACHABLE）按原样返回。
    const expose = (err as HttpError).expose === true && typeof code === "string";
    if (status >= 500 && !expose) {
      req.log.error({ err }, "request failed");
      return reply.code(status).send({ error: "internal_error" });
    }
    if (status >= 500) req.log.warn({ err: (err as Error).message, code }, "request failed");
    const body: { error: string; code?: string } = { error: (err as Error).message || "error" };
    if (typeof code === "string") body.code = code;
    return reply.code(status).send(body);
  });
}
