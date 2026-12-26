import type { FastifyInstance } from "fastify";
import type {
  CreateBotRequest,
  ThinkingLevel,
  UpdateBotProfileRequest,
  UsageRange,
  UsageSourceFilter,
  MatterEventInput,
  MatterPriority,
} from "@sbot/protocol";
import type { SbotService } from "@sbot/bot-core";
import { badRequest, requireObject } from "../errors.ts";
import {
  THINKING_LEVELS,
  USAGE_SOURCE_FILTERS,
  USAGE_RANGES,
  objectBody,
  readMultipartForm,
  requireString,
  type BotParams,
  type DefinitionParams,
} from "./shared.ts";

const CREATE_BOT_BODY = objectBody({
  name: { type: "string" },
  role: { type: "string" },
  color: { type: "string" },
  shape: { type: "string" },
  mode: { type: "string" },
  sourceBotId: { type: "string" },
  selectedKeys: { type: "array" },
});

const MATTER_PRIORITIES: MatterPriority[] = ["user", "urgent", "acceptance", "worker", "routine"];
const MATTER_STATUSES = ["active", "waiting_user", "blocked", "reviewing", "ready_to_deliver", "delivered", "cancelled"] as const;
const MATTER_HANDLED = ["pending", "processing", "handled"] as const;

const stringArray = { type: "array", items: { type: "string" } };
const MATTER_CREATE_BODY = objectBody({ title: { type: "string" }, goal: { type: "string" }, messageRefs: stringArray, workerRefs: stringArray });
const MATTER_PATCH_BODY = objectBody({ title: { type: "string" }, goal: { type: "string" }, status: { type: "string", enum: [...MATTER_STATUSES] }, messageRefs: stringArray, workerRefs: stringArray, pendingDecision: { type: ["string", "null"] } });
const MATTER_EVENT_BODY = objectBody({ id: { type: "string" }, type: { type: "string" }, source: { type: "string" }, priority: { type: "string", enum: [...MATTER_PRIORITIES] } });
const MATTER_DELIVERABLE_BODY = objectBody({ path: { type: "string" }, summary: { type: "string" }, workerCheck: { type: "string" }, goalRevision: { type: "integer" } });

function optionalString(body: Record<string, unknown>, key: string): void {
  if (body[key] !== undefined && body[key] !== null && typeof body[key] !== "string") throw badRequest(`${key} 必须是字符串或 null`);
}
function optionalStringArray(body: Record<string, unknown>, key: string): void {
  if (body[key] !== undefined && (!Array.isArray(body[key]) || body[key].some((item) => typeof item !== "string"))) throw badRequest(`${key} 必须是字符串数组`);
}

const UPDATE_PROFILE_BODY = objectBody({
  name: { type: "string" },
  role: { type: "string" },
  color: { type: "string" },
  shape: { type: "string" },
});


export function registerBotRoutes(app: FastifyInstance, service: SbotService): void {
  // 归档 Bot 只读：所有写方法统一在后端入口拒绝，历史 GET 仍可读；归档/恢复本身放行。
  app.addHook("preHandler", async (req, reply) => {
    const pathname = (req.url.split("?")[0] || "").replace(/\/$/, "");
    if (!pathname.startsWith("/api/bots/")) return;
    const rest = pathname.slice("/api/bots/".length);
    const segments = rest.split("/");
    const botId = decodeURIComponent(segments[0] || "");
    if (!botId || botId === "import") return;
    const method = req.method.toUpperCase();
    if (method === "GET" || method === "HEAD") return;
    if ((segments[1] === "archive" || segments[1] === "restore") && segments.length === 2 && method === "POST") return;
    const bot = service.getBot(botId);
    if (bot.archivedAt) {
      return reply.code(409).send({ error: "Bot 已归档，仅可查看历史或恢复", code: "bot_archived" });
    }
  });

  app.get<{ Querystring: { includeArchived?: string } }>("/api/bots", async (req) => {
    const includeArchived = req.query.includeArchived === "true" || req.query.includeArchived === "1";
    return service.listBots(includeArchived);
  });

  app.post<{ Params: BotParams }>("/api/bots/:botId/archive", async (req) => service.archiveBot(req.params.botId));
  app.post<{ Params: BotParams }>("/api/bots/:botId/restore", async (req) => service.restoreBot(req.params.botId));

  app.post<{ Body: CreateBotRequest }>(
    "/api/bots",
    { schema: { body: CREATE_BOT_BODY } },
    async (req) => {
      const body = req.body;
      requireString(body.name, "name");
      requireString(body.color, "color");
      requireString(body.shape, "shape");
      requireString(body.mode, "mode");
      const bot = await service.createBot(body);
      req.log.info({ botId: bot.id, mode: body.mode, copyFrom: body.sourceBotId }, "bot created");
      return bot;
    },
  );

  // 从 `.sbot.zip` 压缩包创建新 Bot：multipart（file=压缩包，name/role/color/shape，keys=JSON 数组）
  app.post("/api/bots/import", async (req) => {
    const { files, fields } = await readMultipartForm(req);
    const archive = files[0]?.data;
    if (!archive) throw badRequest("缺少压缩包文件（字段名应为 file）", "BAD_REQUEST");
    let keys: string[] = [];
    if (fields.keys) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(fields.keys);
      } catch {
        throw badRequest("keys 不是有效的 JSON");
      }
      if (!Array.isArray(parsed)) throw badRequest("keys 必须是数组");
      keys = parsed.map((item) => String(item));
    }
    if (keys.length === 0) throw badRequest("未选择任何可导入内容", "nothing_selected");
    const bot = await service.createBotFromArchive({
      name: fields.name ?? "",
      role: fields.role ?? "",
      color: fields.color ?? "",
      shape: fields.shape ?? "",
      archive,
      keys,
    });
    req.log.info({ botId: bot.id, mode: "import", bytes: archive.length }, "bot created");
    return bot;
  });

  app.get<{ Params: BotParams }>("/api/bots/:botId", async (req) => service.getBot(req.params.botId));

  app.patch<{ Params: BotParams; Body: UpdateBotProfileRequest }>(
    "/api/bots/:botId",
    { schema: { body: UPDATE_PROFILE_BODY } },
    async (req) => {
      const body = req.body;
      if (body.shape !== undefined && typeof body.shape !== "string") throw badRequest("shape 无效");
      return service.updateBotProfile(req.params.botId, body);
    },
  );

  app.get<{ Params: BotParams }>("/api/bots/:botId/matters", async (req) => service.listMatterState(req.params.botId));
  app.post<{ Params: BotParams; Body: { title: string; goal: string; messageRefs?: string[]; workerRefs?: string[] } }>("/api/bots/:botId/matters", { schema: { body: MATTER_CREATE_BODY } }, async (req) => {
    const body = requireObject(req.body, "请求体");
    const title = requireString(body.title, "title"); const goal = requireString(body.goal, "goal");
    optionalStringArray(body, "messageRefs"); optionalStringArray(body, "workerRefs");
    return service.createMatter(req.params.botId, { title, goal, messageRefs: body.messageRefs as string[] | undefined, workerRefs: body.workerRefs as string[] | undefined });
  });
  app.get<{ Params: BotParams & { matterId: string } }>("/api/bots/:botId/matters/:matterId", async (req) => service.getMatter(req.params.botId, req.params.matterId));
  app.delete<{ Params: BotParams & { matterId: string } }>("/api/bots/:botId/matters/:matterId", async (req) => { await service.deleteMatter(req.params.botId, req.params.matterId); return { ok: true }; });
  app.patch<{ Params: BotParams & { matterId: string }; Body: import("@sbot/protocol").MatterPatch }>("/api/bots/:botId/matters/:matterId", { schema: { body: MATTER_PATCH_BODY } }, async (req) => {
    const body = requireObject(req.body, "请求体"); optionalString(body, "title"); optionalString(body, "goal"); optionalString(body, "pendingDecision"); optionalStringArray(body, "messageRefs"); optionalStringArray(body, "workerRefs");
    if (body.status !== undefined && !MATTER_STATUSES.includes(body.status as typeof MATTER_STATUSES[number])) throw badRequest("status 无效");
    return service.updateMatter(req.params.botId, req.params.matterId, body as import("@sbot/protocol").MatterPatch);
  });
  app.get<{ Params: BotParams & { matterId: string } }>("/api/bots/:botId/matters/:matterId/events", async (req) => service.listMatterEvents(req.params.botId, req.params.matterId));
  app.post<{ Params: BotParams & { matterId: string }; Body: MatterEventInput }>("/api/bots/:botId/matters/:matterId/events", async (req) => {
    const body = requireObject(req.body, "请求体"); const type = requireString(body.type, "type"); const source = requireString(body.source, "source");
    if (body.id !== undefined) optionalString(body, "id");
    if (!MATTER_PRIORITIES.includes(body.priority as MatterPriority)) throw badRequest("priority 无效");
    return service.appendMatterEvent(req.params.botId, { id: body.id as string | undefined, type, source, priority: body.priority as MatterPriority, matterId: req.params.matterId });
  });
  app.get<{ Params: BotParams & { matterId: string } }>("/api/bots/:botId/matters/:matterId/deliverables", async (req) => service.listDeliverables(req.params.botId, req.params.matterId));
  app.post<{ Params: BotParams & { matterId: string }; Body: import("@sbot/protocol").MatterDeliverableInput }>("/api/bots/:botId/matters/:matterId/deliverables", { schema: { body: MATTER_DELIVERABLE_BODY } }, async (req) => {
    const body = requireObject(req.body, "请求体"); const filePath = requireString(body.path, "path"); const summary = requireString(body.summary, "summary"); optionalString(body, "workerCheck");
    if (body.goalRevision !== undefined && (!Number.isInteger(body.goalRevision) || Number(body.goalRevision) < 1)) throw badRequest("goalRevision 必须是正整数");
    return service.addDeliverable(req.params.botId, req.params.matterId, { path: filePath, summary, workerCheck: body.workerCheck as string | undefined, goalRevision: body.goalRevision as number | undefined });
  });
  app.get<{ Params: BotParams }>("/api/bots/:botId/deliverables", async (req) => service.listDeliverables(req.params.botId));

  app.delete<{ Params: BotParams }>("/api/bots/:botId", async (req) => {
    await service.deleteBot(req.params.botId);
    req.log.info({ botId: req.params.botId }, "bot deleted");
    return { ok: true };
  });

  // ---------------- 定义文件 ----------------
  app.get<{ Params: DefinitionParams }>("/api/bots/:botId/definition/:key", async (req) => {
    const key = req.params.key;
    if (key !== "rules") throw badRequest("key 只能是 rules");
    return service.getDefinition(req.params.botId, key);
  });

  app.put<{ Params: DefinitionParams }>("/api/bots/:botId/definition/:key", async (req) => {
    const key = req.params.key;
    if (key !== "rules") throw badRequest("key 只能是 rules");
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

  app.get<{ Params: BotParams }>("/api/bots/:botId/compaction", async (req) =>
    service.getBot(req.params.botId).compaction,
  );

  app.put<{ Params: BotParams }>("/api/bots/:botId/compaction", async (req) => {
    const body = requireObject(req.body, "请求体");
    return service.saveCompaction(req.params.botId, {
      botTokens: Number(body.botTokens),
      workerTokens: Number(body.workerTokens),
    });
  });

  // 主会话上下文压缩：状态与手动执行（不改阈值；豁免旧的 upsert 契约）
  app.get<{ Params: BotParams }>("/api/bots/:botId/compaction/status", async (req) =>
    service.getCompactionStatus(req.params.botId),
  );

  app.post<{ Params: BotParams; Body: { requestId?: string } }>("/api/bots/:botId/compaction/run", async (req, reply) => {
    const body = requireObject(req.body, "请求体");
    const requestId = requireString(body.requestId, "requestId");
    const result = await service.runCompaction(req.params.botId, { requestId });
    const settled =
      result.operation.state === "applied" ||
      result.operation.state === "skipped" ||
      result.operation.state === "stale" ||
      result.operation.state === "aborted" ||
      result.operation.state === "failed";
    return reply.code(settled ? 200 : 202).send(result);
  });

  app.get<{ Params: BotParams }>("/api/bots/:botId/question-timeout", async (req) =>
    service.getBot(req.params.botId).questionTimeout,
  );

  app.put<{ Params: BotParams }>("/api/bots/:botId/question-timeout", async (req) => {
    const body = requireObject(req.body, "请求体");
    return service.saveQuestionTimeout(req.params.botId, { minutes: Number(body.minutes) });
  });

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

  // ---------------- 用量 ----------------
  app.get<{ Params: BotParams; Querystring: { range?: string; source?: string; provider?: string } }>("/api/bots/:botId/usage", async (req) => {
    const range = (req.query.range || "today") as UsageRange;
    if (!USAGE_RANGES.includes(range)) throw badRequest("range 无效");
    const source = (req.query.source || "all") as UsageSourceFilter;
    if (!USAGE_SOURCE_FILTERS.includes(source)) throw badRequest("source 无效");
    const provider = typeof req.query.provider === "string" ? req.query.provider : "";
    return service.queryUsage(req.params.botId, range, source, provider);
  });
}
