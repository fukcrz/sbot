import type { IncomingMessage } from "node:http";
import type { FastifyInstance } from "fastify";
import { WebSocketServer, WebSocket as WsClient, type WebSocket } from "ws";
import type { ServerView, WatchEvent } from "@sbot/protocol";
import type { ServerRecord } from "./serverRegistry.ts";

const WATCH_PATH = "/api/watch";
const PING_INTERVAL_MS = 30_000;
const MAX_BUFFER = 2000;

/**
 * watch 汇聚。
 *
 * 客户端只连直连后端的一条 /api/watch，本机与各远程后端的事件都从这条连接下发，
 * 每条事件用 `serverId` 区分后端。控制帧与会话帧都走同一格式：
 *
 *   { seq, serverId, event }                     业务事件（seq 为汇聚层序号，用于断线续传）
 *   { type: "servers", servers }                 服务器列表快照
 *   { type: "server.status", serverId, online }  远程后端在线状态
 *   { type: "resync", serverId? }                该后端需要全量重取
 *   { type: "ping" }                             保活
 *
 * 自己连远程后端时同样收到上面的格式，只取 `serverId === 该远程自身 serverId` 的事件，
 * 因此多级后端之间不会把第三方的 Bot 串进列表。
 */

export interface LocalEventSource {
  subscribe(listener: (event: WatchEvent) => void): () => void;
}

export interface WatchAggregateOptions {
  secret?: string;
  serverId: string;
  listServers: () => Promise<ServerView[]>;
  resolveRemote: (serverId: string) => ServerRecord | undefined;
  onRegistryChange: (listener: () => void) => () => void;
  log: {
    info: (obj: unknown, msg?: string) => void;
    warn: (obj: unknown, msg?: string) => void;
    error: (obj: unknown, msg?: string) => void;
    debug: (obj: unknown, msg?: string) => void;
  };
}

interface Envelope {
  seq: number;
  serverId: string;
  event: WatchEvent;
}

interface ClientConnection {
  ws: WebSocket;
  timer: NodeJS.Timeout;
}

interface RemoteConnection {
  serverId: string;
  record: ServerRecord;
  socket: WsClient | null;
  since: number;
  attempt: number;
  retryTimer?: NodeJS.Timeout;
  closed: boolean;
  online: boolean;
}

export function attachAggregateWatch(
  app: FastifyInstance,
  source: LocalEventSource,
  options: WatchAggregateOptions,
): () => void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  const clients = new Set<ClientConnection>();
  const remotes = new Map<string, RemoteConnection>();

  let envelopeSeq = 0;
  const buffer: Envelope[] = [];
  let serversSignature = "";

  const broadcast = (payload: string): void => {
    for (const client of clients) {
      if (client.ws.readyState !== client.ws.OPEN) continue;
      try {
        client.ws.send(payload);
      } catch {
        // 单连接发送失败由 close 清理
      }
    }
  };

  const pushEnvelope = (serverId: string, event: WatchEvent): void => {
    const envelope: Envelope = { seq: ++envelopeSeq, serverId, event };
    buffer.push(envelope);
    if (buffer.length > MAX_BUFFER) buffer.splice(0, buffer.length - MAX_BUFFER);
    broadcast(JSON.stringify(envelope));
  };

  const replayable = (since: number): Envelope[] | null => {
    if (!Number.isFinite(since) || since <= 0) return null;
    if (since > envelopeSeq) return null;
    if (since === envelopeSeq) return [];
    const oldest = buffer[0]?.seq;
    if (oldest === undefined || oldest > since + 1) return null;
    return buffer.filter((item) => item.seq > since);
  };

  const publishServers = async (): Promise<void> => {
    let servers: ServerView[];
    try {
      servers = await options.listServers();
    } catch (error) {
      options.log.warn({ err: error }, "watch.servers_failed");
      return;
    }
    syncRemotes(servers);
    const signature = JSON.stringify(servers);
    if (signature === serversSignature) return;
    serversSignature = signature;
    broadcast(JSON.stringify({ type: "servers", servers }));
  };

  const setRemoteStatus = (remote: RemoteConnection, online: boolean): void => {
    if (remote.online === online) return;
    remote.online = online;
    broadcast(JSON.stringify({ type: "server.status", serverId: remote.serverId, online }));
    void publishServers();
  };

  const scheduleRemoteRetry = (remote: RemoteConnection): void => {
    if (remote.closed) return;
    remote.attempt += 1;
    if (remote.attempt >= 3) setRemoteStatus(remote, false);
    const delay = Math.min(500 * 2 ** Math.max(0, remote.attempt - 1), 5000);
    clearTimeout(remote.retryTimer);
    remote.retryTimer = setTimeout(() => connectRemote(remote), delay);
  };

  const connectRemote = (remote: RemoteConnection): void => {
    if (remote.closed) return;
    const { record } = remote;
    const base = record.url.replace(/^http/i, "ws");
    const params = new URLSearchParams();
    if (record.secret) params.set("secret", record.secret);
    if (remote.since > 0) params.set("since", String(remote.since));
    const query = params.toString();

    let socket: WsClient;
    try {
      socket = new WsClient(`${base}${WATCH_PATH}${query ? `?${query}` : ""}`, { handshakeTimeout: 5000 });
    } catch {
      scheduleRemoteRetry(remote);
      return;
    }
    remote.socket = socket;

    socket.on("open", () => {
      if (remote.socket !== socket) return;
      remote.attempt = 0;
      options.log.info({ serverId: remote.serverId, url: record.url }, "watch.remote_open");
      setRemoteStatus(remote, true);
    });

    socket.on("message", (data: Buffer) => {
      if (remote.socket !== socket) return;
      let payload: unknown;
      try {
        payload = JSON.parse(String(data));
      } catch {
        return;
      }
      if (!payload || typeof payload !== "object") return;
      const frame = payload as Record<string, unknown>;
      if (frame.type === "ping" || frame.type === "servers" || frame.type === "server.status") return;
      if (frame.type === "resync") {
        // 该远程自己的缓冲不足：让客户端重新拉取这一个后端的 Bot 列表
        const target = typeof frame.serverId === "string" ? frame.serverId : record.remoteServerId;
        if (!target || target === record.remoteServerId) {
          remote.since = 0;
          broadcast(JSON.stringify({ type: "resync", serverId: remote.serverId }));
        }
        return;
      }
      if (typeof frame.seq !== "number" || typeof frame.serverId !== "string") return;
      remote.since = Math.max(remote.since, frame.seq);
      // 只转发该远程自身的 Bot 事件，不把它的下游服务器串进我们的列表
      if (record.remoteServerId && frame.serverId !== record.remoteServerId) return;
      if (!frame.event || typeof frame.event !== "object") return;
      pushEnvelope(remote.serverId, frame.event as WatchEvent);
    });

    socket.on("close", (code) => {
      if (remote.socket !== socket) return;
      remote.socket = null;
      options.log.warn({ serverId: remote.serverId, code }, "watch.remote_closed");
      setRemoteStatus(remote, false);
      scheduleRemoteRetry(remote);
    });

    socket.on("error", (error) => {
      options.log.warn({ err: String(error), serverId: remote.serverId }, "watch.remote_error");
      try {
        socket.terminate();
      } catch {
        // 已断开
      }
    });
  };

  const closeRemote = (remote: RemoteConnection): void => {
    remote.closed = true;
    clearTimeout(remote.retryTimer);
    const socket = remote.socket;
    remote.socket = null;
    try {
      socket?.close();
    } catch {
      // 已断开
    }
  };

  const syncRemotes = (servers: ServerView[]): void => {
    // 离线只是当前探测结果，连接仍要建：退避重连会在远程恢复后自动上线，
    // 若按 online 过滤，远程一旦探测失败就再也不会重连。
    const wanted = new Map<string, ServerView>();
    for (const server of servers) if (!server.local) wanted.set(server.id, server);
    for (const [serverId, remote] of remotes) {
      if (wanted.has(serverId)) continue;
      closeRemote(remote);
      remotes.delete(serverId);
    }
    for (const serverId of wanted.keys()) {
      if (remotes.has(serverId)) continue;
      const record = options.resolveRemote(serverId);
      if (!record?.url) continue;
      const remote: RemoteConnection = {
        serverId,
        record,
        socket: null,
        since: 0,
        attempt: 0,
        closed: false,
        online: false,
      };
      remotes.set(serverId, remote);
      connectRemote(remote);
    }
  };

  const handleConnection = (ws: WebSocket, url: URL): void => {
    const timer = setInterval(() => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "ping" }));
    }, PING_INTERVAL_MS);
    const client: ClientConnection = { ws, timer };
    clients.add(client);

    const cleanup = (): void => {
      clearInterval(timer);
      clients.delete(client);
    };
    ws.on("close", cleanup);
    ws.on("error", () => {
      cleanup();
      try {
        ws.terminate();
      } catch {
        // 已断开
      }
    });

    const send = (payload: string): void => {
      if (ws.readyState !== ws.OPEN) return;
      try {
        ws.send(payload);
      } catch {
        // 忽略
      }
    };

    // 先给服务器列表快照（客户端据此渲染侧栏，不需要额外请求）
    options
      .listServers()
      .then((servers) => send(JSON.stringify({ type: "servers", servers })))
      .catch((error: unknown) => options.log.warn({ err: error }, "watch.servers_failed"));

    const sinceRaw = url.searchParams.get("since");
    if (sinceRaw !== null && sinceRaw !== "") {
      const since = Number(sinceRaw);
      const missed = replayable(since);
      if (missed === null) send(JSON.stringify({ type: "resync" }));
      else for (const envelope of missed) send(JSON.stringify(envelope));
    }
  };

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
    wss.handleUpgrade(req, socket, head, (ws) => handleConnection(ws, url));
  };

  const unsubscribeLocal = source.subscribe((event) => pushEnvelope(options.serverId, event));
  const unsubscribeRegistry = options.onRegistryChange(() => void publishServers());

  app.server.on("upgrade", onUpgrade);
  void publishServers();

  return () => {
    app.server.off("upgrade", onUpgrade);
    unsubscribeLocal();
    unsubscribeRegistry();
    for (const remote of remotes.values()) closeRemote(remote);
    remotes.clear();
    for (const client of clients) {
      clearInterval(client.timer);
      try {
        client.ws.close(1001, "server_closing");
      } catch {
        // 已断开
      }
    }
    clients.clear();
    try {
      wss.close();
    } catch {
      // 已关闭
    }
  };
}

function rejectUpgrade(socket: IncomingMessage["socket"], status: number, text: string): void {
  try {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`);
  } catch {
    // 忽略
  }
  socket.destroy();
}
