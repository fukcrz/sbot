import type { Bot, ProviderView, Server } from "../types";
import type { StoreGet, StoreSet } from "./types";
import {
  applyProviderLogin,
  currentBot,
  findBot,
  locateBot,
  refreshBotSummary,
  toastError,
} from "./helpers";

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
      applyProviderLogin(
        bot,
        providerId,
        result.loginState,
        action === "start" ? { authUrl: result.authUrl, instructions: result.instructions } : undefined,
      );
    });
  };

  const refreshSummary = (serverId: string, botId: string) =>
    refreshBotSummary(get, set, serverId, botId);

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
