import type { FastifyInstance } from "fastify";
import type {
  CreateProviderRequest,
  LoginAction,
  ProviderAuthMethod,
  ProviderModelInput,
  UpdateProviderRequest,
} from "@sbot/protocol";
import type { SbotService } from "@sbot/bot-core";
import { badRequest, requireObject } from "../errors.ts";
import {
  AUTH_METHODS,
  LOGIN_ACTIONS,
  objectBody,
  requireString,
  type BotParams,
  type LoginParams,
  type ProviderModelParams,
  type ProviderParams,
} from "./shared.ts";

const CREATE_PROVIDER_BODY = objectBody({
  preset: { type: "string" },
  name: { type: "string" },
  api: { type: "string" },
  baseUrl: { type: "string" },
  headers: { type: "array" },
  authMethod: { type: "string" },
});

const UPDATE_PROVIDER_BODY = objectBody({
  name: { type: "string" },
  api: { type: "string" },
  baseUrl: { type: "string" },
  headers: { type: "array" },
});

const MODEL_BODY = objectBody({
  id: { type: "string" },
  name: { type: "string" },
  model: { type: "string" },
  contextWindow: { type: ["number", "string"] },
  maxTokens: { type: "number" },
  inputModalities: { type: "array" },
});

export function registerProviderRoutes(app: FastifyInstance, service: SbotService): void {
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

  app.post<{ Params: BotParams; Body: CreateProviderRequest }>(
    "/api/bots/:botId/providers",
    { schema: { body: CREATE_PROVIDER_BODY } },
    async (req) => {
      const body = req.body;
      requireString(body.name, "name");
      requireString(body.api, "api");
      if (!AUTH_METHODS.includes(body.authMethod)) throw badRequest("authMethod 无效");
      const input: CreateProviderRequest = { ...body, headers: Array.isArray(body.headers) ? body.headers : [] };
      return service.createProvider(req.params.botId, input);
    },
  );

  app.patch<{ Params: ProviderParams; Body: UpdateProviderRequest }>(
    "/api/bots/:botId/providers/:providerId",
    { schema: { body: UPDATE_PROVIDER_BODY } },
    async (req) => {
      const body = req.body;
      if (body.headers !== undefined && !Array.isArray(body.headers)) throw badRequest("headers 必须是数组");
      return service.updateProvider(req.params.botId, req.params.providerId, body);
    },
  );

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
    // finish/logout 可以不带请求体
    const body = req.body && typeof req.body === "object" ? (req.body as { code?: unknown }) : {};
    if (body.code !== undefined && typeof body.code !== "string") throw badRequest("code 必须是字符串");
    const view = await service.providerLogin(req.params.botId, req.params.providerId, action, body.code === undefined ? undefined : { code: body.code });
    req.log.info({ botId: req.params.botId, providerId: req.params.providerId, action }, "provider login action");
    return view;
  });

  app.post<{ Params: ProviderParams; Body: ProviderModelInput }>(
    "/api/bots/:botId/providers/:providerId/models",
    { schema: { body: MODEL_BODY } },
    async (req) => {
      const body = req.body;
      requireString(body.name, "name");
      requireString(body.model, "model");
      if (!Number.isFinite(Number(body.contextWindow))) throw badRequest("contextWindow 必须是数字");
      const input: ProviderModelInput = {
        ...body,
        inputModalities: Array.isArray(body.inputModalities) ? body.inputModalities : ["text"],
      };
      return service.addProviderModel(req.params.botId, req.params.providerId, input);
    },
  );

  app.patch<{ Params: ProviderModelParams; Body: ProviderModelInput }>(
    "/api/bots/:botId/providers/:providerId/models/:modelId",
    { schema: { body: MODEL_BODY } },
    async (req) => {
      const body = req.body;
      if (body.name !== undefined && typeof body.name !== "string") throw badRequest("name 无效");
      if (body.model !== undefined && typeof body.model !== "string") throw badRequest("model 无效");
      return service.updateProviderModel(req.params.botId, req.params.providerId, req.params.modelId, body);
    },
  );

  app.delete<{ Params: ProviderModelParams }>(
    "/api/bots/:botId/providers/:providerId/models/:modelId",
    async (req) => service.deleteProviderModel(req.params.botId, req.params.providerId, req.params.modelId),
  );
}
