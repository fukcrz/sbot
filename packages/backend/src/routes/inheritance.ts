import type { FastifyInstance } from "fastify";
import type { ImportDefinitionRequest, SaveInheritanceRequest, ThinkingLevel } from "@sbot/protocol";
import type { SbotService } from "@sbot/bot-core";
import { badRequest, requireObject } from "../errors.ts";
import { THINKING_LEVELS, parseKeys, parseQueryFlag, type BotParams } from "./shared.ts";

export function registerInheritanceRoutes(app: FastifyInstance, service: SbotService): void {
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

  app.post<{ Params: BotParams }>("/api/bots/:botId/inheritance/sync", async (req) => {
    const body = req.body === undefined || req.body === null ? {} : requireObject(req.body, "请求体");
    const keys = Array.isArray(body.keys) ? body.keys.map((v) => String(v)) : undefined;
    return service.syncInheritance(req.params.botId, keys);
  });

  app.get<{ Params: BotParams; Querystring: { includeKey?: string; keys?: string } }>(
    "/api/bots/:botId/export",
    async (req) => {
      return service.exportBot(req.params.botId, {
        includeKey: req.query.includeKey === undefined ? undefined : parseQueryFlag(req.query.includeKey),
        keys: parseKeys(req.query.keys),
      });
    },
  );

  app.post<{ Params: BotParams }>("/api/bots/:botId/import", async (req) => {
    const body = requireObject(req.body, "请求体");
    if (!body.definition || typeof body.definition !== "object" || Array.isArray(body.definition)) throw badRequest("definition 必须是 Bot 定义对象", "invalid_definition");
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
}
