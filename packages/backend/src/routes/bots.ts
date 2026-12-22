import type { FastifyInstance } from "fastify";
import type {
  CreateBotRequest,
  ThinkingLevel,
  UpdateBotProfileRequest,
  UsageRange,
} from "@sbot/protocol";
import type { SbotService } from "@sbot/bot-core";
import { badRequest, requireObject } from "../errors.ts";
import {
  THINKING_LEVELS,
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

const UPDATE_PROFILE_BODY = objectBody({
  name: { type: "string" },
  role: { type: "string" },
  color: { type: "string" },
  shape: { type: "string" },
});


export function registerBotRoutes(app: FastifyInstance, service: SbotService): void {
  app.get("/api/bots", async () => service.listBots());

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

  app.get<{ Params: BotParams }>("/api/bots/:botId/heartbeat", async (req) => service.getHeartbeat(req.params.botId));

  app.put<{ Params: BotParams }>("/api/bots/:botId/heartbeat", async (req) => {
    const body = requireObject(req.body, "请求体");
    if (typeof body.enabled !== "boolean") throw badRequest("enabled 必须是布尔值");
    const minutes = Number(body.minutes);
    if (!Number.isFinite(minutes) || minutes <= 0) throw badRequest("minutes 必须是正数");
    return service.saveHeartbeat(req.params.botId, { enabled: body.enabled, minutes: Math.floor(minutes) });
  });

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
  app.get<{ Params: BotParams; Querystring: { range?: string } }>("/api/bots/:botId/usage", async (req) => {
    const range = (req.query.range || "today") as UsageRange;
    if (!USAGE_RANGES.includes(range)) throw badRequest("range 无效");
    return service.queryUsage(req.params.botId, range);
  });
}
