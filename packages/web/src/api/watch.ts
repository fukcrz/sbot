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

/** 服务端 ping 周期（watchAggregate 每 30s 一帧）；超过 1.5 个周期没收到任何帧即判定订阅已失效 */
const PING_INTERVAL_MS = 30_000;
const STALE_MS = PING_INTERVAL_MS * 1.5;
/** 存活检查周期：只看内存里的时间戳，不产生请求 */
const CHECK_INTERVAL_MS = 5_000;

/** 当前 watch 的检查入口（单连接客户端只有一个），供界面在等待异常时做一次性校准 */
let activeCheck: (() => void) | null = null;

/**
 * 一次性校准：订阅已静默过久就回收重连（走既有 onclose→重连→onReconnect 重同步），
 * 否则请上层重取当前服务器/会话，核对消息与运行状态。不轮询，由调用方在异常时调用。
 */
export function requestWatchCheck(): void {
  activeCheck?.();
}

export function openWatch(initialSince: number, initialHandlers: WatchHandlers): WatchHandle {
  const handlers = initialHandlers;
  let since = initialSince;
  let socket: WebSocket | null = null;
  let closed = false;
  let attempt = 0;
  let opened = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let checkTimer: ReturnType<typeof setInterval> | undefined;
  /** 最近一次收到任意帧（含 ping）或发起连接的时刻 */
  let lastFrameAt = Date.now();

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
    lastFrameAt = Date.now();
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
      lastFrameAt = Date.now();
      attempt = 0;
      const reconnected = opened;
      opened = true;
      handlers.onOnline(true);
      if (reconnected) handlers.onReconnect();
    };

    ws.onmessage = (event) => {
      if (socket !== ws) return;
      lastFrameAt = Date.now();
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
          // ping 带的是服务端当前聚合序号：比本地已处理到的游标大，说明中间有业务帧没收到（
          // 连接活着、ping 也正常，但事件漏了）→ 把游标推到最新并请上层重取当前数据。
          if (typeof frame.seq === "number" && frame.seq > since) {
            const initial = since === 0;
            since = frame.seq;
            if (!initial) handlers.onResync(undefined);
          }
          return;
        case "servers":
          handlers.onServers(frame.servers);
          return;
        case "server-status":
          handlers.onServerStatus(frame.serverId, frame.online);
          return;
        case "resync":
          // 服务端无法按 since 续传：游标清零，下次重连按首次连接处理（不重放旧事件段，由 onResync 拉快照补齐）
          since = 0;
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

  /** 半开连接收不到 close：主动丢弃当前 socket 并立即重连，旧 socket 的后续事件因已解绑而被忽略 */
  const recycle = (): void => {
    if (closed) return;
    const ws = socket;
    socket = null;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = undefined;
    try {
      ws?.close();
    } catch {
      // 已关闭
    }
    attempt = 0;
    connect();
  };

  const checkStale = (): void => {
    if (closed || socket === null) return;
    if (Date.now() - lastFrameAt > STALE_MS) recycle();
  };

  const check = (): void => {
    if (closed || socket === null) return;
    if (Date.now() - lastFrameAt > STALE_MS) {
      recycle();
      return;
    }
    handlers.onResync(undefined);
  };

  const onForeground = (): void => {
    if (document.visibilityState === "hidden") return;
    checkStale();
  };

  checkTimer = setInterval(checkStale, CHECK_INTERVAL_MS);
  window.addEventListener("focus", onForeground);
  window.addEventListener("online", checkStale);
  document.addEventListener("visibilitychange", onForeground);
  activeCheck = check;

  connect();

  return {
    close() {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (checkTimer) clearInterval(checkTimer);
      window.removeEventListener("focus", onForeground);
      window.removeEventListener("online", checkStale);
      document.removeEventListener("visibilitychange", onForeground);
      if (activeCheck === check) activeCheck = null;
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
