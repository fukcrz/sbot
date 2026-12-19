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

/** 逐跳头 + 由 fetch 重算的请求/响应头（content-length/host）不跟着透传 */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "host",
]);

/** Connection 头里逗号分隔列出的头也是逐跳头 */
function connectionTokens(value: string | null): Set<string> {
  const tokens = new Set<string>();
  if (!value) return tokens;
  for (const token of value.split(",")) {
    const name = token.trim().toLowerCase();
    if (name) tokens.add(name);
  }
  return tokens;
}

function isHopByHop(name: string, extra: Set<string>): boolean {
  return HOP_BY_HOP.has(name) || extra.has(name);
}

export function normalizeServerUrl(input: string): string {
  const value = input.trim();
  if (!value) return "";
  const withScheme = /^https?:\/\//i.test(value) ? value : `http://${value}`;
  return withScheme.replace(/\/+$/, "");
}

export function remoteHeaders(secret?: string, extra?: RequestInit["headers"]): Headers {
  const headers = new Headers(extra);
  for (const name of [...headers.keys()]) {
    if (isHopByHop(name.toLowerCase(), connectionTokens(headers.get("connection")))) headers.delete(name);
  }
  if (secret) headers.set("Authorization", `Bearer ${secret}`);
  return headers;
}

/**
 * 把远程响应原样送回。文件流必须透传，不能先读进内存（视频/音频要支持 Range）。
 */
export function pipeRemoteResponse(reply: FastifyReply, upstream: Response): FastifyReply {
  reply.code(upstream.status);
  const extraHop = connectionTokens(upstream.headers.get("connection"));
  for (const [key, value] of upstream.headers) {
    if (isHopByHop(key.toLowerCase(), extraHop)) continue;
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
  // 超时只约束建连与响应头；响应体是流式透传（视频/Range），不能跟着被中止
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  try {
    const response = await fetch(url, {
      method: init.method ?? "GET",
      headers: remoteHeaders(target.secret, init.headers),
      body: init.body ?? null,
      signal: controller.signal,
    });
    clearTimeout(timer);
    return response;
  } catch (error) {
    clearTimeout(timer);
    throw httpError(502, `无法连接到服务器：${String((error as Error)?.message || error)}`, "UNREACHABLE");
  }
}
