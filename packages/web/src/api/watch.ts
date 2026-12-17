import { Routes } from "@sbot/protocol";
import type { WatchEvent } from "@sbot/protocol";
import { absoluteUrl, type ServerRef } from "./client";

export interface WatchHandlers {
  onEvent: (event: WatchEvent) => void;
  onResync: () => void;
  onOnline: (online: boolean) => void;
}

export interface WatchHandle {
  close(): void;
  /** 重新连接到同一服务器时替换回调（服务器地址/密钥可能被编辑） */
  update(handlers: WatchHandlers, server?: ServerRef): void;
  setSince(seq: number): void;
}

function watchUrl(server: ServerRef, since: number): string {
  const url = new URL(absoluteUrl(server, Routes.watch));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  if (server.secret) url.searchParams.set("secret", server.secret);
  if (since > 0) url.searchParams.set("since", String(since));
  return url.toString();
}

export function openWatch(
  server: ServerRef,
  initialSince: number,
  initialHandlers: WatchHandlers,
): WatchHandle {
  let currentServer: ServerRef = server;
  let handlers = initialHandlers;
  let since = initialSince;
  let socket: WebSocket | null = null;
  let closed = false;
  let attempt = 0;
  let opened = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const schedule = () => {
    if (closed) return;
    attempt += 1;
    if (attempt >= 3) handlers.onOnline(false);
    const delay = Math.min(500 * 2 ** Math.max(0, attempt - 1), 5000);
    retryTimer = setTimeout(connect, delay);
  };

  const connect = () => {
    if (closed) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(watchUrl(currentServer, since));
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
      const payload = data as Record<string, unknown>;
      if (payload.type === "ping") return;
      if (payload.type === "resync") {
        handlers.onResync();
        return;
      }
      if (typeof payload.seq !== "number") return;
      since = payload.seq;
      handlers.onEvent(payload as unknown as WatchEvent);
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
    update(nextHandlers, nextServer) {
      handlers = nextHandlers;
      if (nextServer) currentServer = nextServer;
    },
    setSince(seq) {
      since = seq;
    },
  };
}
