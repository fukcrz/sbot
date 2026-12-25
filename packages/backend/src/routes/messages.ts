import type { FastifyInstance } from "fastify";
import type { SendMessageRequest } from "@sbot/protocol";
import type { SbotService } from "@sbot/bot-core";
import { badRequest, requireObject } from "../errors.ts";
import { objectBody, parseLimit, requireLocalClient, requireString, type BotParams, type MessageParams } from "./shared.ts";

const SEND_MESSAGE_BODY = objectBody({
  text: { type: "string" },
  attachments: { type: "array" },
  quoteMessageId: { type: "string" },
  quoteAttachmentPath: { type: "string" },
  docQuote: { type: "object" },
  messageNotes: { type: "array" },
  requestId: { type: "string" },
});

export function registerMessageRoutes(app: FastifyInstance, service: SbotService): void {
  app.get<{ Params: BotParams; Querystring: { before?: string; around?: string; after?: string; limit?: string } }>(
    "/api/bots/:botId/messages",
    async (req) => {
      return service.listMessages(req.params.botId, {
        before: req.query.before || undefined,
        around: req.query.around || undefined,
        after: req.query.after || undefined,
        limit: parseLimit(req.query.limit),
      });
    },
  );

  app.get<{ Params: BotParams; Querystring: { q?: string; limit?: string } }>(
    "/api/bots/:botId/messages/search",
    async (req) => {
      const items = await service.searchMessages(req.params.botId, {
        query: typeof req.query.q === "string" ? req.query.q : "",
        limit: parseLimit(req.query.limit),
      });
      req.log.info({ botId: req.params.botId, query: req.query.q ?? "", hits: items.length }, "messages searched");
      return { items };
    },
  );

  app.post<{ Params: BotParams; Body: SendMessageRequest }>(
    "/api/bots/:botId/messages",
    { schema: { body: SEND_MESSAGE_BODY } },
    async (req) => {
      const body = req.body;
      if (typeof body.text !== "string") throw badRequest("text 必须是字符串");
      if (body.attachments !== undefined && !Array.isArray(body.attachments)) throw badRequest("attachments 必须是数组");
      if (body.quoteMessageId !== undefined && typeof body.quoteMessageId !== "string") throw badRequest("quoteMessageId 必须是字符串");
      if (body.quoteAttachmentPath !== undefined && typeof body.quoteAttachmentPath !== "string") throw badRequest("quoteAttachmentPath 必须是字符串");
      if (body.docQuote !== undefined && (typeof body.docQuote !== "object" || body.docQuote === null || Array.isArray(body.docQuote))) throw badRequest("docQuote 必须是对象");
      if (body.messageNotes !== undefined && !Array.isArray(body.messageNotes)) throw badRequest("messageNotes 必须是数组");
      if (body.attachments?.some((item) => item?.type === "local-path" || item?.type === "local-dir")) requireLocalClient(req);
      const result = await service.sendMessage(req.params.botId, body);
      req.log.info({ botId: req.params.botId, messageId: result.messageId, attachments: body.attachments?.length ?? 0, quoteMessageId: body.quoteMessageId, quoteAttachmentPath: body.quoteAttachmentPath, docQuoteItems: body.docQuote?.items?.length ?? 0, messageNotes: body.messageNotes?.length ?? 0 }, "message accepted");
      return result;
    },
  );

  app.post<{ Params: MessageParams }>("/api/bots/:botId/messages/:messageId/answer", async (req) => {
    const body = requireObject(req.body, "请求体");
    const choice = requireString(body.choice, "choice");
    const requestId = typeof body.requestId === "string" && body.requestId.length > 0 ? body.requestId : undefined;
    return service.answerQuestion(req.params.botId, req.params.messageId, { choice, requestId });
  });

  app.post<{ Params: BotParams }>("/api/bots/:botId/abort", async (req) => service.abortBot(req.params.botId));
}
