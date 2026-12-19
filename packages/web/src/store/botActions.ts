import type { StoreGet, StoreSet } from "./types";
import { createBotEnv } from "./botContext";
import { createBotProfileActions } from "./botProfileActions";
import { createProviderActions } from "./providerActions";
import { createLoaderActions } from "./loaderActions";
import { createTransferActions } from "./transferActions";

/**
 * Bot 域 action 的组合入口。
 * 各子模块只通过 BotEnv 共享 `set/get/fail/ctx` 等样板操作，彼此通过 `get()` 调用 store 上的公开 action。
 */
export function createBotActions(set: StoreSet, get: StoreGet) {
  const env = createBotEnv(set, get);
  return {
    ...createLoaderActions(env),
    ...createBotProfileActions(env),
    ...createProviderActions(env),
    ...createTransferActions(env),
  };
}
