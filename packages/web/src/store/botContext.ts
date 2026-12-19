import type { Bot, ProviderView, Server } from "../types";
import type { StoreGet, StoreSet } from "./types";
import {
  currentBot,
  findBot,
  locateBot,
  mergeSummary,
  serverRef,
  toastError,
} from "./helpers";
import * as api from "../api/client";

/** 当前选中 Bot 及其所属服务器；找不到时返回 undefined */
export interface BotContext {
  serverId: string;
  server: Server;
  bot: Bot;
}

export interface LoginResult {
  loginState: ProviderView["loginState"];
  authUrl?: string;
  instructions?: string;
}

export type LoginAction = "start" | "finish" | "cancel" | "logout";

/** Bot 域 action 共用的上下文与样板操作 */
export interface BotEnv {
  set: StoreSet;
  get: StoreGet;
  fail: (error: unknown) => void;
  ctx: () => BotContext | undefined;
  itemKey: (serverId: string, botId: string) => string;
  replaceProvider: (serverId: string, botId: string, provider: ProviderView) => void;
  applyLoginResult: (
    serverId: string,
    botId: string,
    providerId: string,
    action: LoginAction,
    result: LoginResult,
  ) => void;
  /** 从后端取最新摘要写入 store；失败时保留现有数据 */
  refreshSummary: (serverId: string, botId: string) => Promise<void>;
}

export function createBotEnv(set: StoreSet, get: StoreGet): BotEnv {
  const fail = (error: unknown) =>
    toastError((message) => get().showToast(message), error);

  const ctx = (): BotContext | undefined => {
    const state = get();
    const bot = currentBot(state);
    if (!bot) return undefined;
    const located = locateBot(state, bot.id);
    if (!located) return undefined;
    return { serverId: located.serverId, server: located.server, bot };
  };

  const replaceProvider = (serverId: string, botId: string, provider: ProviderView) => {
    set((s) => {
      const bot = findBot(s, serverId, botId);
      if (!bot) return;
      const index = bot.providers.findIndex((p) => p.id === provider.id);
      if (index >= 0) bot.providers[index] = provider;
      else bot.providers.push(provider);
    });
  };

  const applyLoginResult: BotEnv["applyLoginResult"] = (
    serverId,
    botId,
    providerId,
    action,
    result,
  ) => {
    set((s) => {
      const bot = findBot(s, serverId, botId);
      if (!bot) return;
      const provider = bot.providers.find((p) => p.id === providerId);
      if (provider) provider.loginState = result.loginState;
      if (action === "start") {
        if (result.authUrl || result.instructions) {
          bot.loginHints ||= {};
          bot.loginHints[providerId] = {
            providerId,
            botId,
            authUrl: result.authUrl,
            instructions: result.instructions,
          };
        }
      } else if (action !== "finish" || result.loginState !== "waiting") {
        if (bot.loginHints) delete bot.loginHints[providerId];
      }
    });
  };

  const refreshSummary = async (serverId: string, botId: string) => {
    const located = locateBot(get(), botId);
    if (!located) return;
    try {
      const summary = await api.getBot(serverRef(located.server), botId);
      set((s) => {
        const bot = findBot(s, serverId, botId);
        if (bot) mergeSummary(bot, summary);
      });
    } catch {
      // 摘要刷新失败保留现有数据
    }
  };

  return {
    set,
    get,
    fail,
    ctx,
    itemKey: (serverId, botId) => `${serverId}:${botId}`,
    replaceProvider,
    applyLoginResult,
    refreshSummary,
  };
}
