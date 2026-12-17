import type { IncomingMessage } from "node:http";
import type { FastifyInstance } from "fastify";
import { WebSocketServer, type WebSocket } from "ws";
import type { SbotService } from "@sbot/bot-core";

const WATCH_PATH = "/api/watch";
const PING_INTERVAL_MS = 30_000;

function rejectUpgrade(socket: IncomingMessage["socket"], status: number, text: string): void {
  try {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`);
  } catch {
    // ignore
  }
  socket.destroy();
}

export interface WatchOptions {
  secret?: string;
}

/**
 * 在 Fastify 的 HTTP server 上挂载 GET /api/watch（WebSocket）。
 * 返回清理函数（Fastify onClose 时调用）。
 */
export function attachWatch(app: FastifyInstance, service: SbotService, options: WatchOptions = {}): () => void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  const clients = new Set<WebSocket>();
  const timers = new Set<NodeJS.Timeout>();

  const onUpgrade = (req: IncomingMessage, socket: IncomingMessage["socket"], head: Buffer): void => {
    let url: URL;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }
    if (url.pathname !== WATCH_PATH) {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    if (options.secret) {
      const querySecret = url.searchParams.get("secret");
      const header = req.headers.authorization || "";
      const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
      if (querySecret !== options.secret && bearer !== options.secret) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      handleConnection(ws, url);
    });
  };

  const handleConnection = (ws: WebSocket, url: URL): void => {
    clients.add(ws);
    const safeSend = (payload: string): void => {
      try {
        if (ws.readyState === ws.OPEN) ws.send(payload);
      } catch {
        // send errors are handled by close/error cleanup
      }
    };

    // 断线续传：补发 since 之后的缓存事件；缓冲不足时通知客户端全量重取。
    const sinceRaw = url.searchParams.get("since");
    if (sinceRaw !== null && sinceRaw !== "") {
      const since = Number(sinceRaw);
      if (Number.isFinite(since) && since >= 0) {
        try {
          const missed = service.eventsSince(since);
          if (missed === null) {
            safeSend(JSON.stringify({ type: "resync" }));
          } else {
            for (const event of missed) safeSend(JSON.stringify(event));
          }
        } catch (err) {
          app.log.warn({ err }, "watch replay failed");
          safeSend(JSON.stringify({ type: "resync" }));
        }
      } else {
        safeSend(JSON.stringify({ type: "resync" }));
      }
    }

    let unsubscribe: (() => void) | null = null;
    try {
      unsubscribe = service.subscribe((event) => {
        safeSend(JSON.stringify(event));
      });
    } catch (err) {
      app.log.error({ err }, "watch subscribe failed");
      ws.close(1011, "subscribe_failed");
      return;
    }

    const ping = setInterval(() => {
      safeSend(JSON.stringify({ type: "ping" }));
    }, PING_INTERVAL_MS);
    timers.add(ping);

    const cleanup = (): void => {
      clearInterval(ping);
      timers.delete(ping);
      if (unsubscribe) {
        try {
          unsubscribe();
        } catch {
          // ignore
        }
        unsubscribe = null;
      }
      clients.delete(ws);
    };

    ws.on("close", cleanup);
    ws.on("error", (err) => {
      app.log.debug({ err }, "watch socket error");
      cleanup();
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    });
  };

  app.server.on("upgrade", onUpgrade);

  return () => {
    app.server.off("upgrade", onUpgrade);
    for (const timer of timers) clearInterval(timer);
    timers.clear();
    for (const ws of clients) {
      try {
        ws.close(1001, "server_closing");
      } catch {
        // ignore
      }
    }
    clients.clear();
    try {
      wss.close();
    } catch {
      // ignore
    }
  };
}
