import { Routes, MultiServerRoutes } from "@sbot/protocol";
import type { ServerView, WatchEvent } from "@sbot/protocol";

/**
 * 单连接 watch。
 *
 * 客户端只连自己直连后端的 /api/watch，所有后端的事件都从这条连接下发：
 * 业务事件带 `serverId`，服务器列表快照由同一连接推送，远程离线时收到 `server.status`。
 */

export interface WatchHandlers {
  onEvent: (serverId: string, event: WatchEvent) => void;
  onServers: (servers: ServerView[]) => void;
  onServerStatus: (serverId: string, online: boolean) => void;
  onResync: (serverId?: string) => void;
  onOnline: (online: boolean) => void;
}

export interface WatchHandle {
  close(): void;
  setSince(seq: number): void;
}

export function openWatch(initialSince: number, initialHandlers: WatchHandlers): WatchHandle {
  const handlers = initialHandlers;
  let since = initialSince;
  let socket: WebSocket | null = null;
  let closed = false;
  let attempt = 0;
  let opened = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const url = (): string => {
    const target = new URL(Routes.watch, window.location.origin);
    target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
    if (since > 0) target.searchParams.set("since", String(since));
    return target.toString();
  };

  const schedule = (): void => {
    if (closed) return;
    attempt += 1;
    if (attempt >= 3) handlers.onOnline(false);
    const delay = Math.min(500 * 2 ** Math.max(0, attempt - 1), 5000);
    retryTimer = setTimeout(connect, delay);
  };

  const connect = (): void => {
    if (closed) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url());
    } catch {
      schedule();
      return;
    }
    socket = ws;

    ws.onopen = () => {
      if (socket !== ws) return;
      attempt = 0;
      const reconnected = opened;
      opened = true;
      handlers.onOnline(true);
      if (reconnected) handlers.onResync();
    };

    ws.onmessage = (event) => {
      if (socket !== ws) return;
      let data: unknown;
      try {
        data = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (!data || typeof data !== "object") return;
      const frame = data as Record<string, unknown>;
      if (frame.type === "ping") return;
      if (frame.type === "servers") {
        if (Array.isArray(frame.servers)) handlers.onServers(frame.servers as ServerView[]);
        return;
      }
      if (frame.type === "server.status") {
        if (typeof frame.serverId === "string")
          handlers.onServerStatus(frame.serverId, !!frame.online);
        return;
      }
      if (frame.type === "resync") {
        handlers.onResync(typeof frame.serverId === "string" ? frame.serverId : undefined);
        return;
      }
      if (typeof frame.seq !== "number" || typeof frame.serverId !== "string") return;
      since = frame.seq;
      if (frame.event && typeof frame.event === "object")
        handlers.onEvent(frame.serverId, frame.event as WatchEvent);
    };

    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      schedule();
    };

    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        // 已关闭
      }
    };
  };

  connect();

  return {
    close() {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      const ws = socket;
      socket = null;
      try {
        ws?.close();
      } catch {
        // 已关闭
      }
    },
    setSince(seq) {
      since = seq;
    },
  };
}
