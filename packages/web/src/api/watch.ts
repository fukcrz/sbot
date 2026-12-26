import { Routes, MultiServerRoutes } from "@sbot/protocol";
import { parseWatchFrame } from "./watchFrame";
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
  /** 服务端要求全量重取（缓冲不足或序号无效） */
  onResync: (serverId?: string) => void;
  /** 断线后重新连上；续传游标由服务端按 URL 中的 since 补齐 */
  onReconnect: () => void;
  onOnline: (online: boolean) => void;
  /** 会话撤销或过期（服务端 4401）：停止重连，交由访问门禁重新判断 */
  onUnauthorized?: () => void;
}

export interface WatchHandle {
  close(): void;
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
      if (reconnected) handlers.onReconnect();
    };

    ws.onmessage = (event) => {
      if (socket !== ws) return;
      let data: unknown;
      try {
        data = JSON.parse(String(event.data));
      } catch {
        console.warn("忽略无法解析的 watch 消息");
        return;
      }
      const frame = parseWatchFrame(data);
      if (!frame) {
        console.warn("忽略格式不符的 watch 帧");
        return;
      }
      switch (frame.kind) {
        case "ping":
          return;
        case "servers":
          handlers.onServers(frame.servers);
          return;
        case "server-status":
          handlers.onServerStatus(frame.serverId, frame.online);
          return;
        case "resync":
          handlers.onResync(frame.serverId);
          return;
        case "event":
          since = frame.seq;
          handlers.onEvent(frame.serverId, frame.event);
          return;
      }
    };

    ws.onclose = (event) => {
      if (socket !== ws) return;
      socket = null;
      if (event.code === 4401) {
        closed = true;
        if (retryTimer) clearTimeout(retryTimer);
        handlers.onUnauthorized?.();
        return;
      }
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
  };
}
