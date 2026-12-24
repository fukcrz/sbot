/** 模型解析：modelRef 解析、凭据可用性、主模型配置 */
import { type StoredBot, type StoredProvider, compactionOf } from "../botData.ts";
import { badRequest } from "../util.ts";
import { inputModalitiesOf } from "./providerFields.ts";
import type { Core } from "./types.ts";
import type { SchedulableModelView } from "../host.ts";

type FoundModel = { provider: StoredProvider; model: StoredProvider["models"][number] };

function modelMatches(model: StoredProvider["models"][number], wanted: string): boolean {
  return model.name === wanted || model.model === wanted || model.id === wanted || `model:${model.id}` === wanted;
}

function collectModelMatches(bot: StoredBot, wanted: string): FoundModel[] {
  const matches: FoundModel[] = [];
  for (const provider of bot.providers) {
    for (const model of provider.models) {
      if (modelMatches(model, wanted)) matches.push({ provider, model });
    }
  }
  return matches;
}

export function createModels(core: Core) {
  const assertProviderUsable = (bot: StoredBot, provider: StoredProvider): void => {
    if (!core.credentialUsable(bot, provider)) {
      throw badRequest(`供应商「${provider.name}」尚未配置有效凭据`, "credential_missing");
    }
  };

  /** 「供应商/模型」写法：先定位供应商，再在其模型里按 modelMatches 查找 */
  const findScopedModel = (bot: StoredBot, providerPart: string, modelPart: string): FoundModel => {
    const provider = bot.providers.find((item) => item.name === providerPart || item.id === providerPart);
    if (!provider) throw badRequest(`找不到供应商：${providerPart}`, "provider_not_found");
    const model = provider.models.find((item) => modelMatches(item, modelPart));
    if (!model) throw badRequest(`供应商「${provider.name}」下找不到模型：${modelPart}`, "model_not_found");
    return { provider, model };
  };

  /** 裸模型名：必须唯一命中，否则要求用「供应商/模型」写法 */
  const findUniqueModel = (bot: StoredBot, wanted: string): FoundModel => {
    const matches = collectModelMatches(bot, wanted);
    if (matches.length === 0) throw badRequest(`找不到模型：${wanted}`, "model_not_found");
    if (matches.length > 1) throw badRequest(`模型名「${wanted}」不唯一，请用『供应商/模型』指定`, "ambiguous_model");
    return matches[0];
  };

  return {
    findModel(bot: StoredBot, modelRef: string): FoundModel | null {
      if (!modelRef.startsWith("model:")) return null;
      const modelId = modelRef.slice("model:".length);
      for (const provider of bot.providers) {
        const model = provider.models.find((item) => item.id === modelId);
        if (model) return { provider, model };
      }
      return null;
    },

    credentialUsable(bot: StoredBot, provider: StoredProvider): boolean {
      if (provider.authMethod === "none") return true;
      if (provider.authMethod === "api_key") return provider.apiKey.trim().length > 0;
      return core.providerLoginOf(bot.id, provider.id).loginState === "connected";
    },

    hasUsableModel(bot: StoredBot): boolean {
      const found = core.findModel(bot, bot.modelRef);
      return !!found && core.credentialUsable(bot, found.provider);
    },

    availableModels(botId: string): SchedulableModelView[] {
      const bot = core.readBot(botId);
      const models: SchedulableModelView[] = [];
      for (const provider of bot.providers) {
        if (!core.credentialUsable(bot, provider)) continue;
        for (const model of provider.models) {
          models.push({
            providerId: provider.id,
            providerName: provider.name,
            modelId: model.id,
            model: model.model,
            contextWindow: model.contextWindow,
            ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
            inputModalities: inputModalitiesOf(model),
          });
        }
      }
      return models;
    },

    /** 把用户/工具的「供应商/模型」「model:…」或裸名称解析为 model:<modelId>；"" 保持未设置 */
    resolveModelSpecInBot(bot: StoredBot, spec: string): string {
      const wanted = spec.trim();
      if (wanted === "") return "";
      if (wanted.startsWith("model:")) {
        const found = core.findModel(bot, wanted);
        if (!found) throw badRequest(`找不到模型：${wanted}`, "model_not_found");
        assertProviderUsable(bot, found.provider);
        return wanted;
      }
      const slash = wanted.indexOf("/");
      const found =
        slash > 0
          ? findScopedModel(bot, wanted.slice(0, slash).trim(), wanted.slice(slash + 1).trim())
          : findUniqueModel(bot, wanted);
      assertProviderUsable(bot, found.provider);
      return `model:${found.model.id}`;
    },

    resolveWorkerModel(botId: string, spec?: string): string {
      const bot = core.readBot(botId);
      const wanted = (spec ?? "").trim();
      if (wanted === "") {
        if (!core.hasUsableModel(bot)) {
          throw badRequest("尚未设置可用的主模型：请配置供应商凭据并设置主模型，或用 model 参数指定『供应商/模型』", "model_missing");
        }
        return bot.modelRef;
      }
      return core.resolveModelSpecInBot(bot, wanted);
    },

    async applyRootConfig(botId: string): Promise<void> {
      const handle = core.handles.get(botId);
      if (!handle) return;
      const bot = core.readBot(botId);
      await handle.runtime.configureRoot({ modelRef: bot.modelRef, thinking: bot.thinking });
      await handle.runtime.configureCompaction(compactionOf(bot));
    },
  };
}
