import { Readable } from "node:stream";
import type { FastifyReply } from "fastify";
import { httpError } from "./errors.ts";

/** 远程后端健康检查结果中客户端需要的那部分 */
export interface ResultServer {
  serverId: string;
  hostname: string;
  version: string;
}

export interface RemoteTarget {
  url: string;
  secret?: string;
}

const HOP_BY_HOP = new Set(["connection", "keep-alive", "transfer-encoding", "content-encoding"]);

export function normalizeServerUrl(input: string): string {
  const value = input.trim();
  if (!value) return "";
  const withScheme = /^https?:\/\//i.test(value) ? value : `http://${value}`;
  return withScheme.replace(/\/+$/, "");
}

export function remoteHeaders(secret?: string, extra?: RequestInit["headers"]): Headers {
  const headers = new Headers(extra);
  if (secret) headers.set("Authorization", `Bearer ${secret}`);
  return headers;
}

/**
 * 把远程响应原样送回。文件流必须透传，不能先读进内存（视频/音频要支持 Range）。
 */
export function pipeRemoteResponse(reply: FastifyReply, upstream: Response): FastifyReply {
  reply.code(upstream.status);
  for (const [key, value] of upstream.headers) {
    if (HOP_BY_HOP.has(key.toLowerCase())) continue;
    reply.header(key, value);
  }
  if (!upstream.body) return reply.send();
  return reply.send(Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]));
}

export async function remoteFetch(
  target: RemoteTarget,
  path: string,
  init: { method?: string; headers?: RequestInit["headers"]; body?: RequestInit["body"] } = {},
): Promise<Response> {
  const url = `${target.url}${path.startsWith("/") ? path : `/${path}`}`;
  try {
    return await fetch(url, {
      method: init.method ?? "GET",
      headers: remoteHeaders(target.secret, init.headers),
      body: init.body ?? null,
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    throw httpError(502, `无法连接到服务器：${String((error as Error)?.message || error)}`, "UNREACHABLE");
  }
}
