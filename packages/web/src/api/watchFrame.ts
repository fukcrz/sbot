import type {
  BotStatus,
  ProviderLoginState,
  ServerView,
  WatchEvent,
} from "@sbot/protocol";

/**
 * watch 连接的帧边界解析：把未知 JSON 收窄成判别联合，不合法返回 null。
 * 只在 watch.ts 的 onmessage 入口调用一次，之后的处理器拿到的都是已校验的帧。
 */
export type WatchFrame =
  | { kind: "ping" }
  | { kind: "servers"; servers: ServerView[] }
  | { kind: "server-status"; serverId: string; online: boolean }
  | { kind: "resync"; serverId?: string }
  | { kind: "event"; serverId: string; seq: number; event: WatchEvent };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === "string";

const BOT_STATUSES: readonly BotStatus[] = ["running", "idle"];
const LOGIN_STATES: readonly ProviderLoginState[] = [
  "idle",
  "waiting",
  "connected",
];

/** 每种事件的必填字段检查；未知事件类型一律拒绝 */
const EVENT_CHECKS: Record<WatchEvent["type"], (e: Record<string, unknown>) => boolean> = {
  "bot.created": (e) => isObject(e.bot) && isString(e.bot.id),
  "bot.updated": (e) => isObject(e.bot) && isString(e.bot.id),
  "bot.deleted": (e) => isString(e.botId),
  "bot.status": (e) =>
    isString(e.botId) &&
    BOT_STATUSES.includes(e.status as BotStatus) &&
    typeof e.workers === "number",
  "message.append": (e) => isString(e.botId) && isObject(e.message) && isString(e.message.id),
  "message.delta": (e) => isString(e.botId) && isString(e.messageId) && isString(e.delta),
  "message.done": (e) =>
    isString(e.botId) && isString(e.messageId) && isObject(e.message) && isString(e.message.id),
  "message.answered": (e) =>
    isString(e.botId) && isString(e.messageId) && isString(e.choice),
  "message.expired": (e) => isString(e.botId) && isString(e.messageId),
  "definition.changed": (e) => isString(e.botId) && isString(e.scope),
  "provider.login": (e) =>
    isString(e.botId) &&
    isString(e.providerId) &&
    LOGIN_STATES.includes(e.loginState as ProviderLoginState),
  "provider.updated": (e) =>
    isString(e.botId) && isObject(e.provider) && isString(e.provider.id),
  "provider.deleted": (e) => isString(e.botId) && isString(e.providerId),
  "routine.updated": (e) => isString(e.botId) && Array.isArray(e.routines),
  "frp.updated": (e) => isObject(e.frp) && isString(e.frp.state) && Array.isArray(e.frp.logs),
};

function parseEvent(raw: unknown): WatchEvent | null {
  if (!isObject(raw)) return null;
  if (typeof raw.seq !== "number" || !isString(raw.type)) return null;
  if (!Object.hasOwn(EVENT_CHECKS, raw.type)) return null;
  const check = EVENT_CHECKS[raw.type as WatchEvent["type"]];
  if (!check(raw)) return null;
  return raw as unknown as WatchEvent;
}

export function parseWatchFrame(raw: unknown): WatchFrame | null {
  if (!isObject(raw)) return null;
  switch (raw.type) {
    case "ping":
      return { kind: "ping" };
    case "servers":
      if (!Array.isArray(raw.servers)) return null;
      return { kind: "servers", servers: raw.servers as ServerView[] };
    case "server.status":
      if (!isString(raw.serverId) || typeof raw.online !== "boolean") return null;
      return { kind: "server-status", serverId: raw.serverId, online: raw.online };
    case "resync":
      return {
        kind: "resync",
        ...(isString(raw.serverId) ? { serverId: raw.serverId } : {}),
      };
    default: {
      if (!isString(raw.serverId)) return null;
      const event = parseEvent(raw.event);
      if (!event) return null;
      return { kind: "event", serverId: raw.serverId, seq: event.seq, event };
    }
  }
}
