import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AddServerRequest, ClientPrefs, ServerView, UpdateServerRequest, UserTodoMarkRequest } from "@sbot/protocol";
import { badRequest, httpError, notFound, requireObject } from "./errors.ts";
import type { PrefsStore } from "./prefs.ts";
import type { UserTodoStore } from "./userTodos.ts";
import { normalizeServerUrl, ServerRegistry, type ServerRecord } from "./serverRegistry.ts";
import { pipeRemoteResponse, remoteFetch } from "./remoteClient.ts";
import { objectBody } from "./routes/shared.ts";

const UPDATE_SERVER_BODY = objectBody({
  name: { type: "string" },
  url: { type: "string" },
  secret: { type: ["string", "null"] },
});

const CLIENT_PREFS_BODY = objectBody({
  theme: { type: "string" },
  settings: { type: "object", additionalProperties: true },
});

const USER_TODO_BODY = objectBody({
  kind: { type: "string" },
  serverId: { type: "string" },
  botId: { type: "string" },
  messageId: { type: "string" },
  role: { type: "string" },
  preview: { type: "string" },
  attachment: { type: "object", additionalProperties: true },
});

export interface ServerRouteContext {
  registry: ServerRegistry;
  prefs: PrefsStore;
  todos: UserTodoStore;
  serverId: string;
  selfHostname: string;
  selfVersion: string;
  selfSecret?: string;
  localPasswordActive?: boolean;
}

function toView(record: ServerRecord, online: boolean, version?: string): ServerView {
  return {
    id: record.self ? record.id : (record.remoteServerId ?? record.id),
    name: record.name,
    url: record.url,
    local: record.self === true,
    online,
    ...(record.self ? { hostname: record.hostname } : {}),
    ...(version ? { version } : {}),
  };
}

/** 服务器列表：本机自身 + 已登记的其他后端，附带在线状态 */
export async function listServerViews(ctx: ServerRouteContext): Promise<ServerView[]> {
  const records = ctx.registry.list({ hostname: ctx.selfHostname, version: ctx.selfVersion });
  const views: ServerView[] = [];
  for (const record of records) {
    if (record.self) {
      views.push(toView(record, true, record.version));
      continue;
    }
    const info = await ctx.registry.probe(record);
    views.push(toView(record, !!info, info?.version));
  }
  return views;
}

export function registerServerRoutes(app: FastifyInstance, ctx: ServerRouteContext): void {
  app.get("/api/servers", async () => listServerViews(ctx));

  app.post("/api/servers", async (req) => {
    const body = requireObject(req.body);
    const url = normalizeServerUrl(String(body.url ?? ""));
    if (!url) throw badRequest("url 不能为空");
    const record = await ctx.registry.add({
      name: typeof body.name === "string" ? body.name : undefined,
      url,
      secret: typeof body.secret === "string" ? body.secret : undefined,
    });
    req.log.info({ serverId: record.remoteServerId, url: record.url }, "servers.added");
    const views = await listServerViews(ctx);
    return views.find((view) => view.id === (record.remoteServerId ?? record.id)) ?? toView(record, true);
  });

  app.patch<{ Body: UpdateServerRequest }>("/api/servers/:serverId", { schema: { body: UPDATE_SERVER_BODY } }, async (req) => {
    const { serverId } = req.params as { serverId: string };
    const body = req.body;
    const record = await ctx.registry.update(serverId, {
      name: body.name,
      url: body.url,
      secret: body.secret === null ? null : body.secret,
    });
    req.log.info({ serverId, url: record.url }, "servers.updated");
    return toView(record, true);
  });

  app.delete("/api/servers/:serverId", async (req, reply) => {
    const { serverId } = req.params as { serverId: string };
    await ctx.registry.remove(serverId);
    req.log.info({ serverId }, "servers.removed");
    return reply.code(204).send();
  });

  app.post("/api/servers/:serverId/move", async (req) => {
    const { serverId } = req.params as { serverId: string };
    const body = requireObject(req.body);
    if (body.direction !== "up" && body.direction !== "down" && body.direction !== -1 && body.direction !== 1) {
      throw badRequest("direction 只能是 up 或 down");
    }
    const direction = body.direction === "up" || body.direction === -1 ? -1 : 1;
    await ctx.registry.move(serverId, direction);
    return listServerViews(ctx);
  });

  app.get("/api/prefs", async () => ctx.prefs.get() ?? { theme: "dark", settings: {} });

  app.put<{ Body: ClientPrefs }>("/api/prefs", { schema: { body: CLIENT_PREFS_BODY } }, async (req) => {
    await ctx.prefs.save(req.body);
    return ctx.prefs.get();
  });

  // 个人待办：只落直连后端的用户数据文件，按条目里的 serverId + botId 归属具体会话
  app.get("/api/user-todos", async () => ctx.todos.view());
  app.post<{ Body: UserTodoMarkRequest }>("/api/user-todos", { schema: { body: USER_TODO_BODY } }, async (req) =>
    ctx.todos.mark(req.body),
  );
  app.delete<{ Params: { todoId: string } }>("/api/user-todos/:todoId", async (req) =>
    ctx.todos.remove(req.params.todoId),
  );

  /**
   * 远程后端 API 代理：/api/remote/:serverId/api/...
   *
   * JSON 与普通请求体直接转发；multipart 由 @fastify/multipart 解出后重新组装成 FormData 发给远程，
   * 不需要先把文件落到直连后端。
   */
  app.route({
    method: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"],
    url: "/api/remote/:serverId/*",
    handler: async (req, reply) => proxyRequest(req, reply, ctx),
  });
}

async function proxyMultipart(
  req: FastifyRequest,
  record: ServerRecord,
  path: string,
): Promise<Response> {
  const form = new FormData();
  for await (const part of req.parts()) {
    if (part.type === "file") {
      const data = await part.toBuffer();
      form.append(part.fieldname, new Blob([new Uint8Array(data)], { type: part.mimetype }), part.filename);
    } else {
      form.append(part.fieldname, String((part as { value: unknown }).value));
    }
  }
  return remoteFetch({ url: record.url, secret: record.secret }, path, { method: req.method, body: form });
}

async function proxyRequest(req: FastifyRequest, reply: FastifyReply, ctx: ServerRouteContext): Promise<FastifyReply> {
  const { serverId } = req.params as { serverId: string };
  const rest = (req.params as Record<string, string>)["*"] || "";
  const record = ctx.registry.byId(serverId);
  if (!record) throw notFound("服务器不存在");
  if (record.self) throw badRequest("当前服务器不需要经代理访问");

  const queryIndex = req.raw.url?.indexOf("?") ?? -1;
  const query = queryIndex >= 0 ? req.raw.url!.slice(queryIndex) : "";
  const path = `/${rest}${query}`;
  const contentType = String(req.headers["content-type"] || "");

  let upstream: Response;
  try {
    if (contentType.startsWith("multipart/form-data")) {
      upstream = await proxyMultipart(req, record, path);
    } else {
      const headers = new Headers();
      if (contentType) headers.set("Content-Type", contentType);
      const accept = req.headers.accept;
      if (typeof accept === "string") headers.set("Accept", accept);
      const range = req.headers.range;
      if (typeof range === "string") headers.set("Range", range);
      const init: { method: string; headers: RequestInit["headers"]; body?: RequestInit["body"] } = {
        method: req.method,
        headers,
      };
      if (req.method !== "GET" && req.method !== "HEAD") {
        if (Buffer.isBuffer(req.body)) init.body = req.body;
        else if (typeof req.body === "string") init.body = req.body;
        else if (req.body && typeof req.body === "object") {
          init.body = JSON.stringify(req.body);
          if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
        }
      }
      upstream = await remoteFetch({ url: record.url, secret: record.secret }, path, init);
    }
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode) throw error;
    req.log.warn({ err: error, serverId, path }, "remote.proxy_failed");
    throw httpError(502, "无法连接到服务器", "UNREACHABLE");
  }
  req.log.debug({ serverId, method: req.method, path, status: upstream.status }, "remote.proxied");
  return pipeRemoteResponse(reply, upstream);
}
