import type { FastifyInstance } from "fastify";
import type { SbotService } from "@sbot/bot-core";
import { registerBotRoutes } from "./routes/bots.ts";
import { registerFileRoutes } from "./routes/files.ts";
import { registerInheritanceRoutes } from "./routes/inheritance.ts";
import { registerMessageRoutes } from "./routes/messages.ts";
import { registerProviderRoutes } from "./routes/providers.ts";

export type { UploadFileInput } from "./routes/shared.ts";

/** 注册 /api/bots/* 路由：Bot 与定义、供应商与模型、继承与导入导出、对话与消息、附件、用量。 */
export function registerRoutes(app: FastifyInstance, service: SbotService): void {
  registerBotRoutes(app, service);
  registerProviderRoutes(app, service);
  registerInheritanceRoutes(app, service);
  registerMessageRoutes(app, service);
  registerFileRoutes(app, service);
}
