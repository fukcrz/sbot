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

export function httpError(statusCode: number, message: string, code?: string): Error {
  const err = new Error(message) as Error & { statusCode?: number; code?: string };
  err.statusCode = statusCode;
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
    // 明确标注 code 的 5xx 是可读的上游/依赖失败（如远程后端不可达），按原样返回
    if (status >= 500 && !code) {
      req.log.error({ err }, "request failed");
      return reply.code(status).send({ error: "internal_error" });
    }
    if (status >= 500) req.log.warn({ err: (err as Error).message, code }, "request failed");
    const body: { error: string; code?: string } = { error: (err as Error).message || "error" };
    if (typeof code === "string") body.code = code;
    return reply.code(status).send(body);
  });
}
