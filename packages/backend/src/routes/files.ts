import type { FastifyInstance } from "fastify";
import type { SbotService } from "@sbot/bot-core";
import { requireObject } from "../errors.ts";
import { sendFileStream } from "../mime.ts";
import { parseQueryFlag, readMultipart, requireLocalClient, requireString, type BotParams, type FileParams } from "./shared.ts";

export function registerFileRoutes(app: FastifyInstance, service: SbotService): void {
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
    requireLocalClient(req);
    const size = typeof body.size === "number" ? body.size : typeof body.size === "string" && body.size.trim() !== "" ? Number(body.size) : NaN;
    const input = {
      path,
      copy: body.copy === true,
      name: typeof body.name === "string" ? body.name : undefined,
      size: Number.isFinite(size) ? size : undefined,
      kind: typeof body.kind === "string" ? body.kind : undefined,
    };
    return service.registerFile(req.params.botId, input);
  });

  app.get<{ Params: FileParams; Querystring: { download?: string; secret?: string } }>(
    "/api/bots/:botId/files/:fileId",
    async (req, reply) => {
      const resolved = await service.resolveFile(req.params.botId, req.params.fileId);
      if (!resolved) return reply.code(404).send({ error: "file_not_found", code: "NOT_FOUND" });
      return sendFileStream(req, reply, {
        path: resolved.path,
        name: resolved.name,
        kind: resolved.kind,
        download: parseQueryFlag(req.query.download),
      });
    },
  );
}
