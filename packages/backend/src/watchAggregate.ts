import type { IncomingMessage } from "node:http";
import type { FastifyInstance } from "fastify";
import { WebSocketServer, WebSocket as WsClient, type WebSocket } from "ws";
import type { ServerView, WatchEvent } from "@sbot/protocol";
import type { ServerRecord } from "./serverRegistry.ts";
import type { AuthPrincipal, AuthService } from "./auth.ts";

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
  auth: AuthService;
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
  principal: AuthPrincipal;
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

/** 汇聚层的全部共享状态；下面的 helper 都围绕它读写状态。 */
interface AggregateState {
  options: WatchAggregateOptions;
  clients: Set<ClientConnection>;
  remotes: Map<string, RemoteConnection>;
  envelopeSeq: number;
  buffer: Envelope[];
  serversSignature: string;
}

export function attachAggregateWatch(
  app: FastifyInstance,
  source: LocalEventSource,
  options: WatchAggregateOptions,
): () => void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  const state: AggregateState = {
    options,
    clients: new Set(),
    remotes: new Map(),
    envelopeSeq: 0,
    buffer: [],
    serversSignature: "",
  };

  const onUpgrade = (req: IncomingMessage, socket: IncomingMessage["socket"], head: Buffer): void =>
    handleUpgrade(state, wss, req, socket, head);
  const unsubscribeLocal = source.subscribe((event) => pushEnvelope(state, options.serverId, event));
  const unsubscribeRegistry = options.onRegistryChange(() => void publishServers(state));
  const unsubscribeAuth = options.auth.onChange((event) => {
    if (event.type === "session-revoked") {
      for (const client of [...state.clients]) {
        if (client.principal.kind === "session" && client.principal.sessionHash === event.sessionHash) closeClient(client, 4401, "session_revoked");
      }
      return;
    }
    if (event.type === "revoked-all" || event.type === "state-changed") {
      for (const client of [...state.clients]) {
        if (client.principal.kind !== "desktop") {
          closeClient(client, 4401, "auth_changed");
        }
      }
    }
  });

  app.server.on("upgrade", onUpgrade);
  void publishServers(state);

  return () => {
    app.server.off("upgrade", onUpgrade);
    unsubscribeLocal();
    unsubscribeRegistry();
    unsubscribeAuth();
    teardownAggregate(state, wss);
  };
}

// ---------------- 广播与事件缓冲 ----------------

function sendIfOpen(ws: WebSocket, payload: string): void {
  if (ws.readyState !== ws.OPEN) return;
  try {
    ws.send(payload);
  } catch {
    // 单连接发送失败由 close 清理
  }
}

function broadcast(state: AggregateState, payload: string): void {
  for (const client of state.clients) sendIfOpen(client.ws, payload);
}

function pushEnvelope(state: AggregateState, serverId: string, event: WatchEvent): void {
  const envelope: Envelope = { seq: ++state.envelopeSeq, serverId, event };
  state.buffer.push(envelope);
  if (state.buffer.length > MAX_BUFFER) state.buffer.splice(0, state.buffer.length - MAX_BUFFER);
  broadcast(state, JSON.stringify(envelope));
}

/** 断线续传：返回 `since` 之后的事件；缓冲不足或序号无效时返回 null（客户端需 resync） */
function replayable(state: AggregateState, since: number): Envelope[] | null {
  if (!Number.isFinite(since) || since <= 0) return null;
  if (since > state.envelopeSeq) return null;
  if (since === state.envelopeSeq) return [];
  const oldest = state.buffer[0]?.seq;
  if (oldest === undefined || oldest > since + 1) return null;
  return state.buffer.filter((item) => item.seq > since);
}

// ---------------- 服务器列表快照 ----------------

async function publishServers(state: AggregateState): Promise<void> {
  let servers: ServerView[];
  try {
    servers = await state.options.listServers();
  } catch (error) {
    state.options.log.warn({ err: error }, "watch.servers_failed");
    return;
  }
  syncRemotes(state, servers);
  const signature = JSON.stringify(servers);
  if (signature === state.serversSignature) return;
  state.serversSignature = signature;
  broadcast(state, JSON.stringify({ type: "servers", servers }));
}

function setRemoteStatus(state: AggregateState, remote: RemoteConnection, online: boolean): void {
  if (remote.online === online) return;
  remote.online = online;
  broadcast(state, JSON.stringify({ type: "server.status", serverId: remote.serverId, online }));
  void publishServers(state);
}

// ---------------- 远程后端连接 ----------------

function scheduleRemoteRetry(state: AggregateState, remote: RemoteConnection): void {
  if (remote.closed) return;
  remote.attempt += 1;
  if (remote.attempt >= 3) setRemoteStatus(state, remote, false);
  const delay = Math.min(500 * 2 ** Math.max(0, remote.attempt - 1), 5000);
  clearTimeout(remote.retryTimer);
  remote.retryTimer = setTimeout(() => connectRemote(state, remote), delay);
}

function remoteWatchUrl(remote: RemoteConnection): string {
  const base = remote.record.url.replace(/^http/i, "ws");
  const params = new URLSearchParams();
  if (remote.since > 0) params.set("since", String(remote.since));
  const query = params.toString();
  return `${base}${WATCH_PATH}${query ? `?${query}` : ""}`;
}

function connectRemote(state: AggregateState, remote: RemoteConnection): void {
  if (remote.closed) return;
  let socket: WsClient;
  try {
    // 凭据只放握手头，不再拼进 URL；旧远端仍兼容原有环境变量 Bearer 鉴权。
    const headers = remote.record.secret ? { Authorization: `Bearer ${remote.record.secret}` } : undefined;
    socket = new WsClient(remoteWatchUrl(remote), { handshakeTimeout: 5000, ...(headers ? { headers } : {}) });
  } catch {
    scheduleRemoteRetry(state, remote);
    return;
  }
  remote.socket = socket;
  socket.on("open", () => onRemoteOpen(state, remote, socket));
  socket.on("message", (data: Buffer) => onRemoteMessage(state, remote, socket, data));
  socket.on("close", (code) => onRemoteClose(state, remote, socket, code));
  socket.on("error", (error) => onRemoteError(state, remote, socket, error));
}

function onRemoteOpen(state: AggregateState, remote: RemoteConnection, socket: WsClient): void {
  if (remote.socket !== socket) return;
  remote.attempt = 0;
  state.options.log.info({ serverId: remote.serverId, url: remote.record.url }, "watch.remote_open");
  setRemoteStatus(state, remote, true);
}

/** 处理远程后端的一帧：只转发该远程自身的 Bot 事件，控制帧在这里消化。 */
function onRemoteMessage(state: AggregateState, remote: RemoteConnection, socket: WsClient, data: Buffer): void {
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
    const target = typeof frame.serverId === "string" ? frame.serverId : remote.record.remoteServerId;
    if (!target || target === remote.record.remoteServerId) {
      remote.since = 0;
      broadcast(state, JSON.stringify({ type: "resync", serverId: remote.serverId }));
    }
    return;
  }
  if (typeof frame.seq !== "number" || typeof frame.serverId !== "string") return;
  remote.since = Math.max(remote.since, frame.seq);
  // 不把该远程的下游服务器事件串进我们的列表
  if (remote.record.remoteServerId && frame.serverId !== remote.record.remoteServerId) return;
  if (!frame.event || typeof frame.event !== "object") return;
  pushEnvelope(state, remote.serverId, frame.event as WatchEvent);
}

function onRemoteClose(state: AggregateState, remote: RemoteConnection, socket: WsClient, code: number): void {
  if (remote.socket !== socket) return;
  remote.socket = null;
  state.options.log.warn({ serverId: remote.serverId, code }, "watch.remote_closed");
  setRemoteStatus(state, remote, false);
  scheduleRemoteRetry(state, remote);
}

function onRemoteError(state: AggregateState, remote: RemoteConnection, socket: WsClient, error: unknown): void {
  if (remote.socket !== socket) return;
  state.options.log.warn({ err: String(error), serverId: remote.serverId }, "watch.remote_error");
  try {
    socket.terminate();
  } catch {
    // 已断开
  }
}

function closeRemote(remote: RemoteConnection): void {
  remote.closed = true;
  clearTimeout(remote.retryTimer);
  const socket = remote.socket;
  remote.socket = null;
  try {
    socket?.close();
  } catch {
    // 已断开
  }
}

/** 让远程连接集合与服务器列表对齐：新增的建连，消失的关闭，地址或密钥变化的重连。 */
function syncRemotes(state: AggregateState, servers: ServerView[]): void {
  // 离线只是当前探测结果，连接仍要建：退避重连会在远程恢复后自动上线，
  // 若按 online 过滤，远程一旦探测失败就再也不会重连。
  const wanted = new Map<string, ServerView>();
  for (const server of servers) if (!server.local) wanted.set(server.id, server);
  for (const [serverId, remote] of state.remotes) {
    if (wanted.has(serverId)) continue;
    closeRemote(remote);
    state.remotes.delete(serverId);
  }
  for (const serverId of wanted.keys()) {
    const record = state.options.resolveRemote(serverId);
    if (!record?.url) continue;
    const existing = state.remotes.get(serverId);
    if (existing) {
      if (existing.record.url === record.url && existing.record.secret === record.secret) continue;
      closeRemote(existing);
      state.remotes.delete(serverId);
    }
    const remote: RemoteConnection = {
      serverId,
      record,
      socket: null,
      since: 0,
      attempt: 0,
      closed: false,
      online: false,
    };
    state.remotes.set(serverId, remote);
    connectRemote(state, remote);
  }
}

// ---------------- 客户端连接 ----------------

function closeClient(client: ClientConnection, code: number, reason: string): void {
  clearInterval(client.timer);
  try {
    client.ws.close(code, reason);
  } catch {
    // 已断开
  }
}

function acceptClient(state: AggregateState, ws: WebSocket, url: URL, principal: AuthPrincipal): void {
  const timer = setInterval(() => {
    if (principal.kind === "session" && principal.expiresAt <= Date.now()) {
      closeClient(client, 4401, "session_expired");
      return;
    }
    sendIfOpen(ws, JSON.stringify({ type: "ping" }));
  }, PING_INTERVAL_MS);
  const client: ClientConnection = { ws, timer, principal };
  state.clients.add(client);

  const cleanup = (): void => {
    clearInterval(timer);
    state.clients.delete(client);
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

  // 先给服务器列表快照（客户端据此渲染侧栏，不需要额外请求）
  state.options
    .listServers()
    .then((servers) => sendIfOpen(ws, JSON.stringify({ type: "servers", servers })))
    .catch((error: unknown) => state.options.log.warn({ err: error }, "watch.servers_failed"));

  const sinceRaw = url.searchParams.get("since");
  if (sinceRaw === null || sinceRaw === "") return;
  const missed = replayable(state, Number(sinceRaw));
  if (missed === null) sendIfOpen(ws, JSON.stringify({ type: "resync" }));
  else for (const envelope of missed) sendIfOpen(ws, JSON.stringify(envelope));
}

function handleUpgrade(
  state: AggregateState,
  wss: WebSocketServer,
  req: IncomingMessage,
  socket: IncomingMessage["socket"],
  head: Buffer,
): void {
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
  const principal = state.options.auth.authenticate(
    { headers: req.headers, socket: req.socket },
    url.searchParams.get("secret"),
  );
  if (!principal) {
    rejectUpgrade(socket, 401, "Unauthorized");
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => acceptClient(state, ws, url, principal));
}

// ---------------- 清理 ----------------

function teardownAggregate(state: AggregateState, wss: WebSocketServer): void {
  for (const remote of state.remotes.values()) closeRemote(remote);
  state.remotes.clear();
  for (const client of state.clients) {
    clearInterval(client.timer);
    try {
      client.ws.close(1001, "server_closing");
    } catch {
      // 已断开
    }
  }
  state.clients.clear();
  try {
    wss.close();
  } catch {
    // 已关闭
  }
}

function rejectUpgrade(socket: IncomingMessage["socket"], status: number, text: string): void {
  try {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`);
  } catch {
    // 忽略
  }
  socket.destroy();
}
