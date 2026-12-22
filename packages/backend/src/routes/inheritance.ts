import type { FastifyInstance } from "fastify";
import type { ImportArchiveOptions, SaveInheritanceRequest, ThinkingLevel } from "@sbot/protocol";
import type { SbotService } from "@sbot/bot-core";
import { badRequest, requireObject } from "../errors.ts";
import { THINKING_LEVELS, parseKeys, parseQueryFlag, readMultipartForm, type BotParams } from "./shared.ts";

function parseJsonField(value: string | undefined, field: string): unknown {
  if (value === undefined || value === "") return undefined;
  try {
    return JSON.parse(value);
  } catch {
    throw badRequest(`${field} 不是有效的 JSON`);
  }
}

function parseImportKeys(value: string | undefined): string[] {
  const parsed = parseJsonField(value, "keys");
  if (parsed === undefined) return [];
  if (!Array.isArray(parsed)) throw badRequest("keys 必须是数组");
  return parsed.map((item) => String(item));
}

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

  /** 导出 `.sbot.zip` 压缩包（manifest.json + AGENTS.md + memory/ + skills/ 原始文件） */
  app.get<{ Params: BotParams; Querystring: { includeKey?: string; keys?: string } }>(
    "/api/bots/:botId/export",
    async (req, reply) => {
      const archive = await service.exportBot(req.params.botId, {
        includeKey: req.query.includeKey === undefined ? undefined : parseQueryFlag(req.query.includeKey),
        keys: parseKeys(req.query.keys),
      });
      const bot = service.getBot(req.params.botId);
      const fileName = `${bot.name || bot.id}.sbot.zip`;
      req.log.info({ botId: bot.id, bytes: archive.length }, "bot archive exported");
      return reply
        .header("Content-Type", "application/zip")
        .header("Content-Length", String(archive.length))
        .header(
          "Content-Disposition",
          `attachment; filename="${bot.id}.sbot.zip"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        )
        .send(archive);
    },
  );

  app.post<{ Params: BotParams }>("/api/bots/:botId/import", async (req) => {
    const { files, fields } = await readMultipartForm(req);
    const archive = files[0]?.data;
    if (!archive) throw badRequest("缺少压缩包文件（字段名应为 file）", "BAD_REQUEST");
    const keys = parseImportKeys(fields.keys);
    if (keys.length === 0) throw badRequest("未选择任何可导入内容", "nothing_selected");
    const applyModelRaw = parseJsonField(fields.applyModel, "applyModel");
    const applyModelBody = applyModelRaw && typeof applyModelRaw === "object" && !Array.isArray(applyModelRaw)
      ? (applyModelRaw as Record<string, unknown>)
      : null;
    const applyModel = applyModelBody
      ? {
          modelRef: typeof applyModelBody.modelRef === "string" ? applyModelBody.modelRef : "",
          thinking: (THINKING_LEVELS.includes(applyModelBody.thinking as ThinkingLevel) ? applyModelBody.thinking : "low") as ThinkingLevel,
        }
      : undefined;
    const options: ImportArchiveOptions = { keys, applyModel };
    const result = await service.importDefinition(req.params.botId, archive, options);
    req.log.info({ botId: req.params.botId, keys: result.imported, bytes: archive.length }, "bot archive imported");
    return result;
  });
}
