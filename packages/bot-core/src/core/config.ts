/** Bot 配置文本、重载与 bot_config_update 补丁 */
import type { Attachment, CompactionThresholds, QuestionTimeout } from "@sbot/protocol";
import { THINKING_LEVELS, compactionOf, questionTimeoutOf, writeBotJson, type StoredBot, type StoredProvider } from "../botData.ts";
import type { Heartbeat } from "@sbot/protocol";
import type { ConfigUpdatePatch } from "../host.ts";
import { badRequest, logJson, newId, notFound } from "../util.ts";
import type { Core } from "./types.ts";
import { personHeartbeat, validateCompaction, validateHeartbeat, validateQuestionTimeout } from "./shared.ts";

export function createConfig(core: Core) {
/**
 * 新增或更新供应商（bot_config_update.provider）
 * @returns 给用户看的说明
 */
async function upsertProvider(botId: string, bot: StoredBot, input: NonNullable<ConfigUpdatePatch["provider"]>): Promise<string> {
  const preset = input.preset ?? "custom";
  const authMethod = input.authMethod ?? "api_key";
  core.validateProviderFields({ ...input, preset, authMethod });
  if (input.id) {
    const provider = bot.providers.find((item) => item.id === input.id);
    if (provider) {
      provider.name = input.name.trim();
      provider.api = input.api;
      provider.baseUrl = input.baseUrl.trim();
      if (input.headers) provider.headers = input.headers;
      if (input.authMethod && input.authMethod !== provider.authMethod) {
        await core.changeProviderAuth(botId, bot, provider, authMethod);
      }
      if (input.apiKey !== undefined) provider.apiKey = input.apiKey.trim();
      return `已更新供应商 ${provider.name}（${provider.id}）`;
    }
  }
  const provider: StoredProvider = {
    id: input.id ?? newId("prov_"),
    name: input.name.trim(),
    preset,
    api: input.api,
    baseUrl: input.baseUrl.trim(),
    headers: input.headers ?? [],
    authMethod,
    apiKey: (input.apiKey ?? "").trim(),
    models: [],
  };
  bot.providers.push(provider);
  return `已新增供应商 ${provider.name}（${provider.id}）`;
}

/** 新增或更新供应商下的模型（bot_config_update.providerModel） */
function upsertModel(bot: StoredBot, input: NonNullable<ConfigUpdatePatch["providerModel"]>): string {
  const provider = core.findProvider(bot, input.providerId);
  if (input.name.trim() === "" || input.model.trim() === "") throw badRequest("模型名称与 ID 不能为空");
  if (!Number.isInteger(input.contextWindow) || input.contextWindow <= 0) throw badRequest("上下文窗口必须是正整数");
  if (input.maxTokens !== undefined && (!Number.isInteger(input.maxTokens) || input.maxTokens <= 0)) throw badRequest("单次输出上限必须是正整数");
  const modalities = input.image ? (["text", "image"] as const) : (["text"] as const);
  const existing = input.id ? provider.models.find((item) => item.id === input.id) : undefined;
  if (existing) {
    existing.name = input.name.trim();
    existing.model = input.model.trim();
    existing.contextWindow = input.contextWindow;
    if (input.maxTokens !== undefined) existing.maxTokens = input.maxTokens;
    else delete existing.maxTokens;
    existing.inputModalities = [...modalities];
    return `已更新模型 ${existing.name}（model:${existing.id}）`;
  }
  const model = {
    id: input.id ?? newId("m_"),
    name: input.name.trim(),
    model: input.model.trim(),
    contextWindow: input.contextWindow,
    ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
    inputModalities: [...modalities],
  };
  provider.models.push(model);
  return `已新增模型 ${model.name}（model:${model.id}）`;
}

/** 删除供应商（与 deleteProvider 共用 core.removeProvider） */
function deleteProviderNote(bot: StoredBot, providerId: string): string {
  const provider = core.removeProvider(bot, providerId);
  return `已删除供应商 ${provider.name}`;
}

/** 删除供应商下的模型（与 deleteProviderModel 共用 core.removeModel） */
function deleteModelNote(bot: StoredBot, providerId: string, modelId: string): string {
  const removed = core.removeModel(bot, providerId, modelId);
  return `已删除模型 ${removed.name}`;
}

/** 设置心跳（与 saveHeartbeat 共用 validateHeartbeat） */
function setHeartbeatNote(bot: StoredBot, heartbeat: Heartbeat): string {
  validateHeartbeat(heartbeat);
  bot.heartbeat = { enabled: heartbeat.enabled, minutes: heartbeat.minutes };
  return `心跳：${personHeartbeat(bot.heartbeat)}`;
}

/** 设置主模型（解析「供应商/模型」并校验凭据） */
function setModelNote(bot: StoredBot, spec: string): string {
  bot.modelRef = core.resolveModelSpecInBot(bot, spec);
  return `主模型已设为 ${spec}`;
}

  return {
    async describeConfig(botId: string): Promise<string> {
      const bot = core.readBot(botId);
      const lines: string[] = [];
      const found = core.findModel(bot, bot.modelRef);
      lines.push(`标签：${bot.role || "（无）"}`);
      lines.push(`主模型：${found ? `${found.provider.name}/${found.model.name}（${found.model.model}）` : "未设置"}`);
      lines.push(`思考等级：${bot.thinking}`);
      lines.push(`心跳：${personHeartbeat(bot.heartbeat)}`);
      const compaction = compactionOf(bot);
      lines.push(`上下文压缩阈值：Bot ${compaction.botTokens} tokens，Worker ${compaction.workerTokens} tokens`);
      lines.push(`提问超时：${questionTimeoutOf(bot).minutes} 分钟`);
      lines.push("供应商：");
      if (bot.providers.length === 0) lines.push("- （无）");
      for (const provider of bot.providers) {
        const key = provider.apiKey ? "已配置" : "未配置";
        const login = core.loginStateOf(botId, provider.id);
        lines.push(
          `- ${provider.name}（${provider.id}）协议 ${provider.api}，地址 ${provider.baseUrl}，认证 ${provider.authMethod}，API Key ${key}，登录态 ${login}`,
        );
        for (const model of provider.models) {
          lines.push(`  - ${model.name}（${model.model}，modelRef=model:${model.id}，上下文 ${model.contextWindow}，输入 ${model.inputModalities.join("/")}）`);
        }
        if (provider.models.length === 0) lines.push("  - （无模型）");
      }
      return lines.join("\n");
    },

    async reloadBot(botId: string, scopes: string[] = ["all"]): Promise<string> {
      return core.withDefsLock(async () => {
        const bot = core.readBot(botId);
        const handle = core.handles.get(botId);
        if (!handle) throw notFound(`Bot 未运行：${botId}`, "bot_not_open");
        const selected = new Set(scopes.includes("all") || scopes.length === 0 ? ["all"] : scopes);
        const includes = (...names: string[]) => selected.has("all") || names.some((name) => selected.has(name));
        const refreshed: string[] = [];
        if (includes("identity", "memory", "skills")) {
          if (includes("identity")) core.emitDefinition(botId, "rules");
          if (includes("memory")) core.emitDefinition(botId, "memory");
          if (includes("skills")) core.emitDefinition(botId, "skills");
          refreshed.push("definitions");
        }
        if (includes("providers", "models", "config")) {
          await core.afterProvidersChangedUnlocked(botId);
          refreshed.push("providers/models");
        }
        if (includes("routines", "all")) {
          const routineIds = new Set([...Object.keys(bot.routineTasks), ...bot.routines.map((routine) => routine.id)]);
          for (const routineId of routineIds) await core.scheduleRoutineTaskUnlocked(botId, routineId, bot, true);
          core.emitDefinition(botId, "routines");
          refreshed.push("routines");
        }
        if (includes("heartbeat", "config")) {
          await core.scheduleHeartbeatTaskUnlocked(botId, bot, true);
          core.emitDefinition(botId, "heartbeat");
          refreshed.push("heartbeat");
        }
        // 任何范围的重载后都重算定义指纹：直接改文件/配置后调 bot_reload 也要通知子 Bot
        await core.notifyInheritChangeUnlocked(botId);
        core.emitBotUpdated(botId);
        logJson("info", "core.bot_reloaded", { botId, scopes: [...selected], refreshed });
        return `已重载 Bot ${bot.name}：${refreshed.join("、") || "无变更范围"}`;
      });
    },

    async applyConfigUpdate(botId: string, patch: ConfigUpdatePatch): Promise<string> {
      return core.withDefsLock(async () => {
        const bot = core.readBot(botId);
        const notes: string[] = [];
        const note = (text: string) => notes.push(text);
        if (patch.provider) note(await upsertProvider(botId, bot, patch.provider));
        if (patch.providerModel) note(upsertModel(bot, patch.providerModel));
        if (patch.deleteProviderModel) note(deleteModelNote(bot, patch.deleteProviderModel.providerId, patch.deleteProviderModel.modelId));
        if (patch.deleteProvider) note(deleteProviderNote(bot, patch.deleteProvider));
        if (patch.thinking !== undefined) {
          if (!THINKING_LEVELS.includes(patch.thinking)) throw badRequest(`不支持的思考等级：${String(patch.thinking)}`);
          bot.thinking = patch.thinking;
          note(`思考等级已设为 ${patch.thinking}`);
        }
        if (patch.role !== undefined) {
          bot.role = patch.role;
          note(`标签已更新：${patch.role || "（空）"}`);
        }
        if (patch.model !== undefined) note(setModelNote(bot, patch.model));
        if (patch.providerId && patch.modelId) note(setModelNote(bot, `${patch.providerId}/${patch.modelId}`));
        const heartbeatBefore = `${bot.heartbeat.enabled}:${bot.heartbeat.minutes}`;
        if (patch.heartbeat) note(setHeartbeatNote(bot, patch.heartbeat));
        const heartbeatChanged = `${bot.heartbeat.enabled}:${bot.heartbeat.minutes}` !== heartbeatBefore;
        const compactionBefore = JSON.stringify(compactionOf(bot));
        if (patch.compaction) {
          const compaction = validateCompaction(patch.compaction);
          bot.compaction = compaction;
          note(`上下文压缩阈值：Bot ${compaction.botTokens} tokens，Worker ${compaction.workerTokens} tokens`);
        }
        const compactionChanged = JSON.stringify(compactionOf(bot)) !== compactionBefore;
        const questionTimeoutBefore = JSON.stringify(questionTimeoutOf(bot));
        if (patch.questionTimeout) {
          const questionTimeout = validateQuestionTimeout(patch.questionTimeout);
          bot.questionTimeout = questionTimeout;
          note(`提问超时：${questionTimeout.minutes} 分钟`);
        }
        const questionTimeoutChanged = JSON.stringify(questionTimeoutOf(bot)) !== questionTimeoutBefore;
        writeBotJson(core.botDirOf(botId), bot);
        const providersTouched = !!(patch.provider || patch.providerModel || patch.deleteProviderModel || patch.deleteProvider);
        if (providersTouched) await core.afterProvidersChangedUnlocked(botId);
        else await core.applyRootConfig(botId);
        if (heartbeatChanged) {
          await core.scheduleHeartbeatTaskUnlocked(botId, bot, true);
          core.emitDefinition(botId, "heartbeat");
        }
        if (!providersTouched || heartbeatChanged || compactionChanged || questionTimeoutChanged) core.emitBotUpdated(botId);
        return notes.length > 0 ? notes.join("；") : "未做任何修改";
      });
    },

    async saveCompaction(botId: string, input: CompactionThresholds): Promise<CompactionThresholds> {
      return core.withDefsLock(async () => {
        const bot = core.readBot(botId);
        bot.compaction = validateCompaction(input);
        writeBotJson(core.botDirOf(botId), bot);
        await core.applyRootConfig(botId);
        core.emitBotUpdated(botId);
        return compactionOf(bot);
      });
    },

    async saveQuestionTimeout(botId: string, input: QuestionTimeout): Promise<QuestionTimeout> {
      return core.withDefsLock(async () => {
        const bot = core.readBot(botId);
        bot.questionTimeout = validateQuestionTimeout(input);
        writeBotJson(core.botDirOf(botId), bot);
        core.handles.get(botId)?.runtime.configureQuestionTimeout(bot.questionTimeout.minutes);
        core.emitBotUpdated(botId);
        return questionTimeoutOf(bot);
      });
    },

    listOtherBots(botId: string): Array<{ id: string; name: string; role: string; status: "running" | "idle"; workers: number }> {
      return core.allBotIds()
        .filter((id) => id !== botId)
        .map((id) => core.readBotOrNull(id))
        .filter((bot): bot is StoredBot => !!bot)
        .map((bot) => {
          let status: "running" | "idle" = "idle";
          let workers = 0;
          try {
            const value = core.handles.get(bot.id)?.runtime.getStatus();
            if (value) {
              status = value.status;
              workers = value.workers;
            }
          } catch (error) {
            logJson("warn", "core.other_bot_status_failed", { botId: bot.id, error: error instanceof Error ? error.message : String(error) });
          }
          return { id: bot.id, name: bot.name, role: bot.role ?? "", status, workers };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    },

    async sendBotMessage(fromBotId: string, toBotId: string, message: string, requestId?: string): Promise<void> {
      if (fromBotId === toBotId) throw badRequest("不能给自己发消息");
      const target = core.readBot(toBotId);
      const sender = core.readBot(fromBotId);
      const sourceKey = requestId?.trim() || `bot-msg:${fromBotId}:${toBotId}:${Date.now()}`;
      await core.runtimeOf(toBotId).submitInput({
        text: message,
        visible: true,
        from: "bot",
        wake: `来自 ${sender.name} 的消息`,
        // 其他 Bot 的消息在模型上下文里带来源标记；展示文本与投影仍为原始正文。
        internalLabel: `来自另一个 Bot 的消息 · 发送者 ${sender.name}（回复用 send_to_bot）`,
        peer: { botId: fromBotId, name: sender.name },
        requestId: sourceKey,
      });
      await core.runtimeOf(fromBotId).appendBotMessage({
        text: message,
        wake: `发给 ${target.name}`,
        peer: { botId: toBotId, name: target.name },
        requestId: `peer-out:${sourceKey}`,
      });
      logJson("info", "bot.message_sent", { fromBotId, toBotId });
    },

    async sendFilesToUser(botId: string, input: { paths: string[]; text?: string }): Promise<Attachment[]> {
      const bot = core.readBot(botId);
      const attachments: Attachment[] = [];
      for (const rel of input.paths) {
        attachments.push(await core.resolveAttachmentInput(bot, { type: "path", path: rel }));
      }
      if (attachments.length === 0) throw badRequest("没有要发送的文件", "empty_attachments");
      const text = input.text?.trim() ?? "";
      await core.runtimeOf(botId).appendBotMessage({ text, attachments });
      logJson("info", "bot.files_sent", { botId, files: attachments.map((item) => item.id) });
      return attachments;
    },
  };
}
