import type { FastifyInstance, FastifyRequest } from "fastify";
import type {
  CreateBotRequest,
  CreateProviderRequest,
  ImportDefinitionRequest,
  LoginAction,
  ProviderAuthMethod,
  ProviderModelInput,
  SaveInheritanceRequest,
  SendMessageRequest,
  ThinkingLevel,
  UpdateBotProfileRequest,
  UpdateProviderRequest,
  UsageRange,
} from "@sbot/protocol";
import type { SbotService } from "@sbot/bot-core";
import { badRequest } from "./errors.ts";
import { sendFileStream } from "./mime.ts";

/** 与 @sbot/bot-core 的 UploadFileInput 结构一致（backend 只依赖 SbotService 契约） */
export interface UploadFileInput {
  name: string;
  data: Buffer;
  mime?: string;
}

const USAGE_RANGES: readonly UsageRange[] = ["today", "yesterday", "week", "lastWeek", "month", "lastMonth", "all"];
const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "low", "medium", "high", "xhigh", "max"];
const LOGIN_ACTIONS: readonly LoginAction[] = ["start", "finish", "cancel", "logout"];
const AUTH_METHODS: readonly ProviderAuthMethod[] = ["api_key", "oauth", "none"];

type BotParams = { botId: string };
type ProviderParams = BotParams & { providerId: string };
type ProviderModelParams = ProviderParams & { modelId: string };
type MessageParams = BotParams & { messageId: string };
type DefinitionParams = BotParams & { key: string };
type FileParams = BotParams & { fileId: string };
type LoginParams = ProviderParams & { action: string };

function requireObject(body: unknown, what: string): Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw badRequest(`${what} 必须是 JSON 对象`);
  }
  return body as Record<string, unknown>;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) throw badRequest(`${field} 必须是非空字符串`);
  return value;
}

function parseLimit(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  if (!Number.isFinite(n)) throw badRequest("limit 必须是数字");
  return Math.min(200, Math.max(1, Math.floor(n)));
}

function parseIncludeKey(value: unknown): boolean {
  return value === true || value === "1" || value === "true";
}

function parseKeys(value: unknown): string[] | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (Array.isArray(value)) return value.map((v) => String(v)).filter((v) => v.length > 0);
  if (typeof value === "string") {
    return value
      .split(",")
      .map((v) => v.trim())
      .filter((v) => v.length > 0);
  }
  return undefined;
}

async function readMultipart(req: FastifyRequest): Promise<UploadFileInput[]> {
  if (!req.isMultipart()) throw badRequest("需要 multipart/form-data 上传", "UNSUPPORTED_MEDIA_TYPE");
  const files: UploadFileInput[] = [];
  try {
    for await (const part of req.parts()) {
      if (part.type === "file") {
        const data = await part.toBuffer();
        if (data.length === 0) continue;
        const name = part.filename && part.filename.trim().length > 0 ? part.filename.trim() : `upload-${files.length + 1}`;
        files.push({ name, data, mime: part.mimetype });
      }
    }
  } catch (err) {
    const e = err as { statusCode?: number; code?: string; message?: string };
    if (e.statusCode === 413 || e.code === "FST_REQ_FILE_TOO_LARGE") {
      throw badRequest("上传文件超过大小限制", "TOO_LARGE");
    }
    throw err;
  }
  if (files.length === 0) throw badRequest("没有收到文件（字段名应为 file）", "BAD_REQUEST");
  return files;
}

export function registerRoutes(app: FastifyInstance, service: SbotService): void {
  // ---------------- Bot ----------------
  app.get("/api/bots", async () => service.listBots());

  app.post("/api/bots", async (req) => {
    const body = requireObject(req.body, "请求体") as unknown as CreateBotRequest;
    requireString(body.name, "name");
    requireString(body.color, "color");
    requireString(body.shape, "shape");
    requireString(body.mode, "mode");
    const bot = await service.createBot(body);
    req.log.info({ botId: bot.id, mode: body.mode, copyFrom: body.sourceBotId }, "bot created");
    return bot;
  });

  app.get<{ Params: BotParams }>("/api/bots/:botId", async (req) => service.getBot(req.params.botId));

  app.patch<{ Params: BotParams }>("/api/bots/:botId", async (req) => {
    const body = requireObject(req.body, "请求体") as unknown as UpdateBotProfileRequest;
    if (body.shape !== undefined && typeof body.shape !== "string") throw badRequest("shape 无效");
    return service.updateBotProfile(req.params.botId, body);
  });

  app.delete<{ Params: BotParams }>("/api/bots/:botId", async (req) => {
    await service.deleteBot(req.params.botId);
    req.log.info({ botId: req.params.botId }, "bot deleted");
    return { ok: true };
  });

  // ---------------- 定义文件 ----------------
  app.get<{ Params: DefinitionParams }>("/api/bots/:botId/definition/:key", async (req) => {
    const key = req.params.key;
    if (key !== "soul" && key !== "rules") throw badRequest("key 只能是 soul 或 rules");
    return service.getDefinition(req.params.botId, key);
  });

  app.put<{ Params: DefinitionParams }>("/api/bots/:botId/definition/:key", async (req) => {
    const key = req.params.key;
    if (key !== "soul" && key !== "rules") throw badRequest("key 只能是 soul 或 rules");
    const body = requireObject(req.body, "请求体");
    if (typeof body.content !== "string") throw badRequest("content 必须是字符串");
    await service.saveDefinition(req.params.botId, key, body.content);
    return { ok: true };
  });

  app.get<{ Params: BotParams }>("/api/bots/:botId/memory", async (req) => service.listMemory(req.params.botId));

  app.put<{ Params: BotParams }>("/api/bots/:botId/memory", async (req) => {
    const body = requireObject(req.body, "请求体");
    const name = requireString(body.name, "name");
    if (typeof body.content !== "string") throw badRequest("content 必须是字符串");
    const oldName = typeof body.oldName === "string" && body.oldName.length > 0 ? body.oldName : undefined;
    return service.saveMemory(req.params.botId, { name, content: body.content, oldName });
  });

  app.delete<{ Params: BotParams; Querystring: { name?: string } }>("/api/bots/:botId/memory", async (req) => {
    const name = req.query.name;
    if (!name) throw badRequest("缺少 name 查询参数");
    return service.deleteMemory(req.params.botId, name);
  });

  app.get<{ Params: BotParams }>("/api/bots/:botId/skills", async (req) => service.listSkills(req.params.botId));
  app.get<{ Params: BotParams }>("/api/bots/:botId/routines", async (req) => service.listRoutines(req.params.botId));

  app.get<{ Params: BotParams }>("/api/bots/:botId/heartbeat", async (req) => service.getHeartbeat(req.params.botId));

  app.put<{ Params: BotParams }>("/api/bots/:botId/heartbeat", async (req) => {
    const body = requireObject(req.body, "请求体");
    if (typeof body.enabled !== "boolean") throw badRequest("enabled 必须是布尔值");
    const minutes = Number(body.minutes);
    if (!Number.isFinite(minutes) || minutes <= 0) throw badRequest("minutes 必须是正数");
    return service.saveHeartbeat(req.params.botId, { enabled: body.enabled, minutes: Math.floor(minutes) });
  });

  // ---------------- 供应商与模型 ----------------
  app.get<{ Params: BotParams }>("/api/bots/:botId/providers", async (req) => service.listProviders(req.params.botId));

  app.post<{ Params: ProviderParams }>("/api/bots/:botId/providers/:providerId/models/fetch", async (req) => {
    const startedAt = Date.now();
    req.log.info({ botId: req.params.botId, providerId: req.params.providerId }, "provider.models.fetch.started");
    try {
      const models = await service.fetchProviderModels(req.params.botId, req.params.providerId);
      req.log.info({ botId: req.params.botId, providerId: req.params.providerId, count: models.length, durationMs: Date.now() - startedAt }, "provider.models.fetch.completed");
      return { models };
    } catch (error) {
      req.log.warn({ botId: req.params.botId, providerId: req.params.providerId, durationMs: Date.now() - startedAt, err: error }, "provider.models.fetch.failed");
      if ((error as { statusCode?: number }).statusCode) throw error;
      throw badRequest(error instanceof Error ? error.message : "无法获取模型列表", "PROVIDER_MODELS_FETCH_FAILED");
    }
  });

  app.post<{ Params: BotParams }>("/api/bots/:botId/providers", async (req) => {
    const body = requireObject(req.body, "请求体") as unknown as CreateProviderRequest;
    requireString(body.name, "name");
    requireString(body.api, "api");
    if (!Array.isArray(body.headers)) body.headers = [];
    if (!AUTH_METHODS.includes(body.authMethod)) throw badRequest("authMethod 无效");
    return service.createProvider(req.params.botId, body);
  });

  app.patch<{ Params: ProviderParams }>("/api/bots/:botId/providers/:providerId", async (req) => {
    const body = requireObject(req.body, "请求体") as unknown as UpdateProviderRequest;
    if (body.headers !== undefined && !Array.isArray(body.headers)) throw badRequest("headers 必须是数组");
    return service.updateProvider(req.params.botId, req.params.providerId, body);
  });

  app.delete<{ Params: ProviderParams }>("/api/bots/:botId/providers/:providerId", async (req) => {
    await service.deleteProvider(req.params.botId, req.params.providerId);
    return { ok: true };
  });

  app.put<{ Params: ProviderParams }>("/api/bots/:botId/providers/:providerId/auth", async (req) => {
    const body = requireObject(req.body, "请求体");
    const authMethod = body.authMethod as ProviderAuthMethod;
    if (!AUTH_METHODS.includes(authMethod)) throw badRequest("authMethod 无效");
    return service.setProviderAuth(req.params.botId, req.params.providerId, authMethod);
  });

  app.put<{ Params: ProviderParams }>("/api/bots/:botId/providers/:providerId/api-key", async (req) => {
    const body = requireObject(req.body, "请求体");
    if (typeof body.apiKey !== "string") throw badRequest("apiKey 必须是字符串");
    return service.setProviderApiKey(req.params.botId, req.params.providerId, body.apiKey);
  });

  app.post<{ Params: LoginParams }>("/api/bots/:botId/providers/:providerId/login/:action", async (req) => {
    const action = req.params.action as LoginAction;
    if (!LOGIN_ACTIONS.includes(action)) throw badRequest("action 只能是 start/finish/cancel/logout");
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const code = typeof body.code === "string" ? body.code : undefined;
    const result = await service.providerLogin(req.params.botId, req.params.providerId, action, code === undefined ? undefined : { code });
    req.log.info({ botId: req.params.botId, providerId: req.params.providerId, action }, "provider login action");
    return result;
  });

  app.post<{ Params: ProviderParams }>("/api/bots/:botId/providers/:providerId/models", async (req) => {
    const body = requireObject(req.body, "请求体") as unknown as ProviderModelInput;
    requireString(body.name, "name");
    requireString(body.model, "model");
    if (!Number.isFinite(Number(body.contextWindow))) throw badRequest("contextWindow 必须是数字");
    if (!Array.isArray(body.inputModalities)) body.inputModalities = ["text"];
    return service.addProviderModel(req.params.botId, req.params.providerId, body);
  });

  app.patch<{ Params: ProviderModelParams }>(
    "/api/bots/:botId/providers/:providerId/models/:modelId",
    async (req) => {
      const body = requireObject(req.body, "请求体") as unknown as ProviderModelInput;
      if (body.name !== undefined && typeof body.name !== "string") throw badRequest("name 无效");
      if (body.model !== undefined && typeof body.model !== "string") throw badRequest("model 无效");
      return service.updateProviderModel(req.params.botId, req.params.providerId, req.params.modelId, body);
    },
  );

  app.delete<{ Params: ProviderModelParams }>(
    "/api/bots/:botId/providers/:providerId/models/:modelId",
    async (req) => service.deleteProviderModel(req.params.botId, req.params.providerId, req.params.modelId),
  );

  app.put<{ Params: BotParams }>("/api/bots/:botId/model", async (req) => {
    const body = requireObject(req.body, "请求体");
    const input: { modelRef?: string; thinking?: ThinkingLevel } = {};
    if (body.modelRef !== undefined) {
      if (typeof body.modelRef !== "string") throw badRequest("modelRef 必须是字符串");
      input.modelRef = body.modelRef;
    }
    if (body.thinking !== undefined) {
      if (!THINKING_LEVELS.includes(body.thinking as ThinkingLevel)) throw badRequest("thinking 无效");
      input.thinking = body.thinking as ThinkingLevel;
    }
    if (input.modelRef === undefined && input.thinking === undefined) throw badRequest("至少提供 modelRef 或 thinking");
    return service.setBotModel(req.params.botId, input);
  });

  // ---------------- 继承与导入导出 ----------------
  app.get<{ Params: BotParams }>("/api/bots/:botId/inheritance", async (req) => service.getInheritance(req.params.botId));

  app.put<{ Params: BotParams }>("/api/bots/:botId/inheritance", async (req) => {
    const body = requireObject(req.body, "请求体");
    if (typeof body.parentId !== "string") throw badRequest("parentId 必须是字符串");
    if (!Array.isArray(body.links)) throw badRequest("links 必须是数组");
    const input: SaveInheritanceRequest = {
      parentId: body.parentId,
      links: body.links.map((v) => String(v)),
    };
    return service.saveInheritance(req.params.botId, input);
  });

  app.post<{ Params: BotParams }>("/api/bots/:botId/inheritance/reset", async (req) => {
    const body = requireObject(req.body, "请求体");
    const key = requireString(body.key, "key");
    return service.resetInheritanceItem(req.params.botId, key);
  });

  app.get<{ Params: BotParams; Querystring: { includeKey?: string; keys?: string } }>(
    "/api/bots/:botId/export",
    async (req) => {
      return service.exportBot(req.params.botId, {
        includeKey: parseIncludeKey(req.query.includeKey),
        keys: parseKeys(req.query.keys),
      });
    },
  );

  app.post<{ Params: BotParams }>("/api/bots/:botId/import", async (req) => {
    const body = requireObject(req.body, "请求体");
    if (!body.definition || typeof body.definition !== "object") throw badRequest("definition 必须是 Bot 定义对象", "invalid_definition");
    const applyModelBody = body.applyModel && typeof body.applyModel === "object" ? (body.applyModel as Record<string, unknown>) : null;
    const applyModel = applyModelBody
      ? {
          modelRef: typeof applyModelBody.modelRef === "string" ? applyModelBody.modelRef : "",
          thinking: (THINKING_LEVELS.includes(applyModelBody.thinking as ThinkingLevel) ? applyModelBody.thinking : "low") as ThinkingLevel,
        }
      : undefined;
    const request: ImportDefinitionRequest = {
      definition: body.definition as ImportDefinitionRequest["definition"],
      keys: Array.isArray(body.keys) ? body.keys.map((v) => String(v)) : [],
      applyModel,
    };
    if (request.keys.length === 0) throw badRequest("未选择任何可导入内容", "nothing_selected");
    const result = await service.importDefinition(req.params.botId, request);
    req.log.info({ botId: req.params.botId, keys: result.imported }, "bot definition imported");
    return result;
  });

  // ---------------- 对话与消息 ----------------
  app.get<{ Params: BotParams; Querystring: { before?: string; limit?: string } }>(
    "/api/bots/:botId/messages",
    async (req) => {
      return service.listMessages(req.params.botId, {
        before: req.query.before || undefined,
        limit: parseLimit(req.query.limit),
      });
    },
  );

  app.post<{ Params: BotParams }>("/api/bots/:botId/messages", async (req) => {
    const body = requireObject(req.body, "请求体") as unknown as SendMessageRequest;
    if (typeof body.text !== "string") throw badRequest("text 必须是字符串");
    if (body.attachments !== undefined && !Array.isArray(body.attachments)) throw badRequest("attachments 必须是数组");
    if (body.quoteMessageId !== undefined && typeof body.quoteMessageId !== "string") throw badRequest("quoteMessageId 必须是字符串");
    // 本机路径只对声明与后端同机的客户端有效（Electron 壳提供本机路径桥）；
    // 浏览器与经代理转发的远程请求拿到的路径不属于这台后端所在的机器。
    const localClient = String(req.headers["x-sbot-client"] || "").toLowerCase() === "local";
    if (!localClient && body.attachments?.some((item) => item?.type === "local-path")) {
      throw badRequest("本机路径只对同机客户端有效，请改为上传文件内容", "UPLOAD_REQUIRED");
    }
    const result = await service.sendMessage(req.params.botId, body);
    req.log.info({ botId: req.params.botId, messageId: result.messageId, attachments: body.attachments?.length ?? 0, quoteMessageId: body.quoteMessageId }, "message accepted");
    return result;
  });

  app.post<{ Params: MessageParams }>("/api/bots/:botId/messages/:messageId/answer", async (req) => {
    const body = requireObject(req.body, "请求体");
    const choice = requireString(body.choice, "choice");
    const requestId = typeof body.requestId === "string" && body.requestId.length > 0 ? body.requestId : undefined;
    return service.answerQuestion(req.params.botId, req.params.messageId, { choice, requestId });
  });

  app.post<{ Params: BotParams }>("/api/bots/:botId/abort", async (req) => service.abortBot(req.params.botId));

  // ---------------- 附件 ----------------
  app.post<{ Params: BotParams }>("/api/bots/:botId/files", async (req) => {
    const files = await readMultipart(req);
    const attachments = await service.uploadFiles(req.params.botId, files);
    req.log.info({ botId: req.params.botId, count: attachments.length }, "files uploaded");
    return attachments;
  });

  app.post<{ Params: BotParams }>("/api/bots/:botId/files/register", async (req) => {
    const body = requireObject(req.body, "请求体");
    const path = requireString(body.path, "path");
    // 与发消息一致：本机路径只接受声明同机的客户端，否则必须先上传文件内容
    if (String(req.headers["x-sbot-client"] || "").toLowerCase() !== "local") {
      throw badRequest("本机路径只对同机客户端有效，请改为上传文件内容", "UPLOAD_REQUIRED");
    }
    const input = {
      path,
      copy: body.copy === true,
      name: typeof body.name === "string" ? body.name : undefined,
      size: Number.isFinite(Number(body.size)) ? Number(body.size) : undefined,
      kind: typeof body.kind === "string" ? body.kind : undefined,
    };
    return service.registerFile(req.params.botId, input);
  });

  app.get<{ Params: FileParams; Querystring: { download?: string; secret?: string } }>(
    "/api/bots/:botId/files/:fileId",
    async (req, reply) => {
      const fileId = decodeURIComponent(req.params.fileId);
      const resolved = await service.resolveFile(req.params.botId, fileId);
      if (!resolved) return reply.code(404).send({ error: "file_not_found", code: "NOT_FOUND" });
      return sendFileStream(req, reply, {
        path: resolved.path,
        name: resolved.name,
        kind: resolved.kind,
        download: parseIncludeKey(req.query.download),
      });
    },
  );

  // ---------------- 用量 ----------------
  app.get<{ Params: BotParams; Querystring: { range?: string } }>("/api/bots/:botId/usage", async (req) => {
    const range = (req.query.range || "today") as UsageRange;
    if (!USAGE_RANGES.includes(range)) throw badRequest("range 无效");
    return service.queryUsage(req.params.botId, range);
  });
}
