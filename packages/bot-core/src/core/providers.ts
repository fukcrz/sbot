/** 供应商与模型管理、账号登录 */
import type { BotSummary, CreateProviderRequest, LoginAction, LoginStartResponse, ProviderAuthMethod, ProviderModelInput, ProviderView, ThinkingLevel, UpdateProviderRequest } from "@sbot/protocol";
import { THINKING_LEVELS, writeBotJson, type StoredBot, type StoredProvider } from "../botData.ts";
import { providerKey } from "../inherit.ts";
import { badRequest, conflict, errMessage, logJson, newId, notFound } from "../util.ts";
import type { Core } from "./types.ts";
import { PROTOCOLS, AUTH_METHODS } from "./shared.ts";

export function createProviders(core: Core) {
  return {
    findProvider(bot: StoredBot, providerId: string): StoredProvider {
      const provider = bot.providers.find((item) => item.id === providerId);
      if (!provider) throw notFound(`供应商不存在：${providerId}`, "provider_not_found");
      return provider;
    },

    /** 删除供应商并清掉主模型、继承链接与覆盖标记（删除 API、bot_config_update 共用） */
    removeProvider(bot: StoredBot, providerId: string): StoredProvider {
      const provider = core.findProvider(bot, providerId);
      const modelRefs = new Set(provider.models.map((model) => `model:${model.id}`));
      bot.providers = bot.providers.filter((item) => item.id !== providerId);
      if (modelRefs.has(bot.modelRef)) bot.modelRef = "";
      bot.links = bot.links.filter((key) => key !== providerKey(providerId));
      bot.overrides = bot.overrides.filter((key) => key !== providerKey(providerId));
      return provider;
    },

    /** 删除供应商下的一个模型，并在它是主模型时清空 modelRef（删除 API、bot_config_update 共用） */
    removeModel(bot: StoredBot, providerId: string, modelId: string): StoredProvider["models"][number] {
      const provider = core.findProvider(bot, providerId);
      const index = provider.models.findIndex((item) => item.id === modelId);
      if (index < 0) throw notFound(`模型不存在：${modelId}`, "model_not_found");
      const [removed] = provider.models.splice(index, 1);
      if (bot.modelRef === `model:${removed.id}`) bot.modelRef = "";
      return removed;
    },

    validateProviderFields(input: {
      name?: string;
      api?: string;
      baseUrl?: string;
      headers?: Array<{ name: string; value: string }>;
      authMethod?: ProviderAuthMethod;
      preset?: string;
    }): void {
      if (input.name !== undefined && input.name.trim() === "") throw badRequest("供应商名称不能为空");
      if (input.api !== undefined && !PROTOCOLS.includes(input.api)) throw badRequest(`不支持的协议：${input.api}`);
      if (input.baseUrl !== undefined && input.baseUrl.trim() === "") throw badRequest("API 地址不能为空");
      if (input.headers !== undefined) {
        if (!Array.isArray(input.headers)) throw badRequest("headers 必须是数组");
        for (const header of input.headers) {
          if (typeof header?.name !== "string" || typeof header?.value !== "string") throw badRequest("请求头必须是 { name, value } 字符串");
        }
      }
      if (input.authMethod !== undefined && !AUTH_METHODS.includes(input.authMethod)) throw badRequest(`不支持的认证方式：${input.authMethod}`);
      if ((input.preset === "custom" || input.preset === "") && input.authMethod === "oauth") {
        throw badRequest("自定义供应商不支持账号登录", "oauth_unsupported");
      }
    },

    validateModelInput(input: ProviderModelInput): void {
      if (typeof input.name !== "string" || input.name.trim() === "") throw badRequest("模型名称不能为空");
      if (typeof input.model !== "string" || input.model.trim() === "") throw badRequest("模型 ID 不能为空");
      if (!Number.isInteger(input.contextWindow) || input.contextWindow <= 0) throw badRequest("上下文窗口必须是正整数");
      if (input.maxTokens !== undefined && (!Number.isInteger(input.maxTokens) || input.maxTokens <= 0)) throw badRequest("单次输出上限必须是正整数");
      if (!Array.isArray(input.inputModalities) || input.inputModalities.length === 0) throw badRequest("inputModalities 不能为空");
      for (const modality of input.inputModalities) {
        if (modality !== "text" && modality !== "image") throw badRequest(`不支持的输入模态：${modality}`);
      }
    },

    async afterProvidersChangedUnlocked(botId: string): Promise<void> {
      await core.applyRuntimeAfterDefinitionChange(botId, new Set(["providers"]));
      core.emitDefinition(botId, "providers");
      core.emitDefinition(botId, "models");
      core.emitBotUpdated(botId);
      await core.syncDescendantsUnlocked(botId);
    },

    async afterProvidersChanged(botId: string): Promise<void> {
      await core.withDefsLock(async () => {
        await core.afterProvidersChangedUnlocked(botId);
      });
    },

    async listProviders(botId: string): Promise<ProviderView[]> {
      return core.providerViews(botId);
    },

    async fetchProviderModels(botId: string, providerId: string): Promise<Array<{ id: string; name?: string }>> {
      const bot = core.readBot(botId);
      core.findProvider(bot, providerId);
      return core.runtimeOf(botId).fetchProviderModels(providerId);
    },

    async createProvider(botId: string, req: CreateProviderRequest): Promise<ProviderView> {
      return core.withDefsLock(async () => {
        const bot = core.readBot(botId);
        if (typeof req.name !== "string" || req.name.trim() === "") throw badRequest("供应商名称不能为空");
        const preset = req.preset ?? "custom";
        core.validateProviderFields({ ...req, preset });
        if (!req.api) throw badRequest("缺少协议");
        if (!req.baseUrl) throw badRequest("缺少 API 地址");
        if (!req.authMethod) throw badRequest("缺少认证方式");
        const provider: StoredProvider = {
          id: newId("prov_"),
          name: req.name.trim(),
          preset,
          api: req.api,
          baseUrl: req.baseUrl.trim(),
          headers: req.headers ?? [],
          authMethod: req.authMethod,
          apiKey: "",
          models: [],
        };
        bot.providers.push(provider);
        writeBotJson(core.botDirOf(botId), bot);
        await core.afterProvidersChangedUnlocked(botId);
        core.bus.emit({ type: "provider.updated", botId, provider: core.providerView(bot, provider) });
        return core.providerView(bot, provider);
      });
    },

    async updateProvider(botId: string, providerId: string, req: UpdateProviderRequest): Promise<ProviderView> {
      return core.withDefsLock(async () => {
        const bot = core.readBot(botId);
        const provider = core.findProvider(bot, providerId);
        core.validateProviderFields({ ...req, preset: provider.preset });
        if (req.name !== undefined) provider.name = req.name.trim();
        if (req.api !== undefined) provider.api = req.api;
        if (req.baseUrl !== undefined) provider.baseUrl = req.baseUrl.trim();
        if (req.headers !== undefined) provider.headers = req.headers;
        core.markOverride(bot, providerKey(provider.id));
        writeBotJson(core.botDirOf(botId), bot);
        await core.afterProvidersChangedUnlocked(botId);
        core.bus.emit({ type: "provider.updated", botId, provider: core.providerView(bot, provider) });
        return core.providerView(bot, provider);
      });
    },

    async deleteProvider(botId: string, providerId: string): Promise<void> {
      await core.withDefsLock(async () => {
        const bot = core.readBot(botId);
        core.removeProvider(bot, providerId);
        writeBotJson(core.botDirOf(botId), bot);
        await core.afterProvidersChangedUnlocked(botId);
        core.bus.emit({ type: "provider.deleted", botId, providerId });
        core.emitDefinition(botId, "inheritance");
      });
    },

    async changeProviderAuth(botId: string, bot: StoredBot, provider: StoredProvider, authMethod: ProviderAuthMethod): Promise<void> {
      if ((provider.preset === "custom" || provider.preset === "") && authMethod === "oauth") {
        throw badRequest("自定义供应商不支持账号登录", "oauth_unsupported");
      }
      const previous = provider.authMethod;
      provider.authMethod = authMethod;
      if (previous === "api_key" && authMethod !== "api_key") provider.apiKey = "";
      if (previous === "oauth" && authMethod !== "oauth") {
        const handle = core.handles.get(botId);
        if (handle) {
          try {
            await handle.runtime.cancelProviderLogin(provider.id);
            await handle.runtime.logoutProvider(provider.id);
          } catch (error) {
            logJson("warn", "core.logout_on_auth_change_failed", { botId, providerId: provider.id, error: errMessage(error) });
          }
        }
      }
      core.markOverride(bot, providerKey(provider.id));
    },

    async setProviderAuth(botId: string, providerId: string, authMethod: ProviderAuthMethod): Promise<ProviderView> {
      return core.withDefsLock(async () => {
        if (!AUTH_METHODS.includes(authMethod)) throw badRequest(`不支持的认证方式：${authMethod}`);
        const bot = core.readBot(botId);
        const provider = core.findProvider(bot, providerId);
        await core.changeProviderAuth(botId, bot, provider, authMethod);
        writeBotJson(core.botDirOf(botId), bot);
        await core.afterProvidersChangedUnlocked(botId);
        const view = core.providerView(bot, provider);
        core.bus.emit({ type: "provider.updated", botId, provider: view });
        core.bus.emit({ type: "provider.login", botId, providerId, loginState: view.loginState });
        return view;
      });
    },

    async setProviderApiKey(botId: string, providerId: string, apiKey: string): Promise<ProviderView> {
      return core.withDefsLock(async () => {
        if (typeof apiKey !== "string") throw badRequest("apiKey 必须是字符串");
        const bot = core.readBot(botId);
        const provider = core.findProvider(bot, providerId);
        provider.apiKey = apiKey.trim();
        core.markOverride(bot, providerKey(providerId));
        writeBotJson(core.botDirOf(botId), bot);
        await core.afterProvidersChangedUnlocked(botId);
        const view = core.providerView(bot, provider);
        core.bus.emit({ type: "provider.updated", botId, provider: view });
        return view;
      });
    },

    async providerLogin(botId: string, providerId: string, action: LoginAction, body?: { code?: string }): Promise<LoginStartResponse> {
      return core.withDefsLock(async () => {
        core.readBot(botId);
        const runtime = core.runtimeOf(botId);
        let result: LoginStartResponse;
        if (action === "start") {
          result = await runtime.startProviderLogin(providerId);
        } else if (action === "finish") {
          result = await runtime.finishProviderLogin(providerId, body?.code);
        } else if (action === "cancel") {
          await runtime.cancelProviderLogin(providerId);
          result = { loginState: "idle" };
        } else if (action === "logout") {
          await runtime.logoutProvider(providerId);
          result = { loginState: "idle" };
        } else {
          throw badRequest(`未知登录动作：${String(action)}`);
        }
        core.bus.emit({ type: "provider.login", botId, providerId, loginState: result.loginState, ...(result.authUrl ? { authUrl: result.authUrl } : {}), ...(result.instructions ? { instructions: result.instructions } : {}) });
        const updated = core.readBot(botId);
        const provider = updated.providers.find((item) => item.id === providerId);
        if (provider) core.bus.emit({ type: "provider.updated", botId, provider: core.providerView(updated, provider) });
        return result;
      });
    },

    async addProviderModel(botId: string, providerId: string, input: ProviderModelInput): Promise<ProviderView> {
      return core.withDefsLock(async () => {
        core.validateModelInput(input);
        const bot = core.readBot(botId);
        const provider = core.findProvider(bot, providerId);
        const model = {
          id: input.id ?? newId("m_"),
          name: input.name.trim(),
          model: input.model.trim(),
          contextWindow: input.contextWindow,
          ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
          inputModalities: [...input.inputModalities],
        };
        if (provider.models.some((item) => item.id === model.id)) throw conflict(`模型已存在：${model.id}`);
        provider.models.push(model);
        core.markOverride(bot, providerKey(providerId));
        writeBotJson(core.botDirOf(botId), bot);
        await core.afterProvidersChangedUnlocked(botId);
        const view = core.providerView(core.readBot(botId), provider);
        core.bus.emit({ type: "provider.updated", botId, provider: view });
        return view;
      });
    },

    async updateProviderModel(botId: string, providerId: string, modelId: string, input: ProviderModelInput): Promise<ProviderView> {
      return core.withDefsLock(async () => {
        core.validateModelInput(input);
        const bot = core.readBot(botId);
        const provider = core.findProvider(bot, providerId);
        const model = provider.models.find((item) => item.id === modelId);
        if (!model) throw notFound(`模型不存在：${modelId}`, "model_not_found");
        model.name = input.name.trim();
        model.model = input.model.trim();
        model.contextWindow = input.contextWindow;
        if (input.maxTokens !== undefined) model.maxTokens = input.maxTokens;
        else delete model.maxTokens;
        model.inputModalities = [...input.inputModalities];
        core.markOverride(bot, providerKey(providerId));
        writeBotJson(core.botDirOf(botId), bot);
        await core.afterProvidersChangedUnlocked(botId);
        const view = core.providerView(core.readBot(botId), provider);
        core.bus.emit({ type: "provider.updated", botId, provider: view });
        return view;
      });
    },

    async deleteProviderModel(botId: string, providerId: string, modelId: string): Promise<ProviderView> {
      return core.withDefsLock(async () => {
        const bot = core.readBot(botId);
        const provider = core.findProvider(bot, providerId);
        core.removeModel(bot, providerId, modelId);
        core.markOverride(bot, providerKey(providerId));
        writeBotJson(core.botDirOf(botId), bot);
        await core.afterProvidersChangedUnlocked(botId);
        const view = core.providerView(core.readBot(botId), provider);
        core.bus.emit({ type: "provider.updated", botId, provider: view });
        return view;
      });
    },

    async setBotModel(botId: string, input: { modelRef?: string; thinking?: ThinkingLevel }): Promise<BotSummary> {
      return core.withDefsLock(async () => {
        const bot = core.readBot(botId);
        if (input.thinking !== undefined) {
          if (!THINKING_LEVELS.includes(input.thinking)) throw badRequest(`不支持的思考等级：${String(input.thinking)}`, "invalid_thinking");
          bot.thinking = input.thinking;
        }
        if (input.modelRef !== undefined) {
          bot.modelRef = input.modelRef === "" ? "" : core.resolveModelSpecInBot(bot, input.modelRef);
        }
        writeBotJson(core.botDirOf(botId), bot);
        await core.applyRootConfig(botId);
        core.emitBotUpdated(botId);
        return core.summaryOf(core.readBot(botId));
      });
    },
  };
}
