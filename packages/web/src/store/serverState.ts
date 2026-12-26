import type { Bot, BotSummary, Server } from "../types";
import type { ServerView } from "@sbot/protocol";
import { mergeSummary, newBot } from "./helpers";

/** 后端下发的服务器条目 → 客户端 Server。bots 由连接后加载，纯 UI 状态（active/collapsed）留在浏览器。 */
export function toServer(
  view: ServerView,
  previous: Server | undefined,
  ui: { active: Record<string, string> },
): Server {
  return {
    id: view.id,
    name: view.name,
    url: view.url,
    local: view.local,
    online: view.online,
    hostname: view.hostname,
    version: view.version,
    active: previous?.active || ui.active[view.id] || "",
    bots: previous?.bots || [],
    botsLoaded: previous?.botsLoaded,
  };
}

/** 用后端摘要列表更新服务器的 Bot 列表，并保持 `active` 指向已存在的 Bot */
export function mergeServerBots(server: Server, summaries: BotSummary[]): void {
  const existing = new Map(server.bots.map((bot) => [bot.id, bot]));
  server.bots = summaries.map((summary) => {
    const current = existing.get(summary.id);
    if (current) {
      mergeSummary(current, summary);
      return current;
    }
    return newBot(summary);
  });
  server.active = validActiveBot(server.bots, server.active);
}

/**
 * `active` 不变量：要么为空，要么指向已存在的 Bot。
 * 候选值失效时取第一个 Bot。
 */
export function validActiveBot(bots: Pick<Bot, "id" | "archivedAt">[], preferred: string): string {
  if (preferred && bots.some((bot) => bot.id === preferred && !bot.archivedAt)) return preferred;
  return bots.find((bot) => !bot.archivedAt)?.id || "";
}

/** 从服务器移除 Bot 并维护 active 不变量（本地删除与 watch 事件共用）；返回移除后的 active */
export function removeBotFromServer(server: Server, botId: string): string {
  const index = server.bots.findIndex((bot) => bot.id === botId);
  if (index < 0) return server.active;
  server.bots.splice(index, 1);
  if (server.active === botId) {
    server.active = validActiveBot(server.bots, "");
  }
  return server.active;
}

/** 启动时选中的 Bot：设置里的启动 Bot → 服务器上次激活 → 第一个 Bot */
export function pickStartupBot(
  server: Pick<Server, "bots" | "active">,
  startup: string,
): string {
  return (
    (startup && server.bots.find((bot) => bot.id === startup && !bot.archivedAt)?.id) ||
    (server.active && server.bots.some((bot) => bot.id === server.active && !bot.archivedAt) ? server.active : "") ||
    server.bots.find((bot) => !bot.archivedAt)?.id ||
    ""
  );
}
