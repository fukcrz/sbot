import { MultiServerRoutes, Routes } from "@sbot/protocol";
import type {
  AddServerRequest,
  AnswerQuestionRequest,
  Attachment,
  ImportArchiveOptions,
  ImportDefinitionResult,
  BotSummary,
  CompactionOperationView,
  CompactionStatusView,
  CompactionThresholds,
  CreateBotRequest,
  CreateProviderRequest,
  FetchedProviderModel,
  FrpView,
  HealthResponse,
  ClientPrefs,
  InheritanceView,
  LoginAction,
  MemoryFileView,
  MatterState,
  MessagesPage,
  MessageView,
  ProviderAuthMethod,
  ProviderModelInput,
  ProviderView,
  QuestionTimeout,
  RoutineView,
  SendMessageRequest,
  SaveFrpRequest,
  SendMessageResponse,
  ServerView,
  SkillView,
  ThinkingLevel,
  UpdateBotProfileRequest,
  UpdateProviderRequest,
  UpdateServerRequest,
  UserTodoMarkRequest,
  UserTodosView,
  UsageRange,
  UsageSourceFilter,
  UsageSummary,
} from "@sbot/protocol";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

/**
 * 请求目标：客户端只与自己的直连后端通信。
 * `local` 表示目标就是直连后端本身（同源）；否则经 `/api/remote/:id` 代理。
 */
export interface ServerRef {
  id: string;
  local: boolean;
}


/** 后端返回的资源相对路径 → 本客户端可访问的绝对 URL（本地同源，远程走代理） */
export function absoluteUrl(server: ServerRef, path: string): string {
  if (!path) return "";
  if (/^(https?:|blob:|data:|file:)/i.test(path)) return path;
  const rel = path.startsWith("/") ? path : `/${path}`;
  const base = server.local ? rel : MultiServerRoutes.remote(server.id, rel);
  return `${window.location.origin}${base}`;
}

/** 本客户端与直连后端同机（Electron 壳提供本机路径桥）时，后端据此接受 local-path 附件 */
function clientKind(): string {
  return window.sbotDesktop?.getPathForFile ? "local" : "web";
}

type FetchInit = Omit<RequestInit, "body"> & {
  json?: unknown;
  form?: FormData;
  body?: BodyInit;
};

const REQUEST_TIMEOUT_MS = 30_000;

async function requestFetch(
  server: ServerRef,
  path: string,
  init: FetchInit = {},
): Promise<Response> {
  const { json, form, headers: rawHeaders, ...rest } = init;
  const headers = new Headers(rawHeaders);
  headers.set("X-Sbot-Client", clientKind());
  let body = rest.body;
  if (json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(json);
  }
  if (form) body = form;
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const signal = rest.signal ? AbortSignal.any([rest.signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetch(absoluteUrl(server, path), {
      ...rest,
      headers,
      body,
      signal,
    });
  } catch {
    if (timeout.aborted) throw new ApiError(0, "请求超时");
    throw new ApiError(0, "无法连接到服务器");
  }
  if (response.status === 401 && server.local) {
    window.dispatchEvent(new CustomEvent("sbot-auth-required"));
  }
  if (!response.ok) {
    let message = `请求失败（${response.status}）`;
    let code: string | undefined;
    try {
      const data = (await response.json()) as { error?: string; code?: string };
      if (data?.error) message = data.error;
      code = data?.code;
    } catch {
      // 非 JSON 错误体
    }
    throw new ApiError(response.status, message, code);
  }
  return response;
}

export async function apiFetch<T>(
  server: ServerRef,
  path: string,
  init: FetchInit = {},
): Promise<T> {
  const response = await requestFetch(server, path, init);
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError(response.status, "服务器响应格式错误");
  }
}

async function apiFetchBytes(
  server: ServerRef,
  path: string,
  init: FetchInit = {},
): Promise<ArrayBuffer> {
  const response = await requestFetch(server, path, init);
  return response.arrayBuffer();
}

export async function listBots(server: ServerRef): Promise<BotSummary[]> {
  return apiFetch<BotSummary[]>(server, `${Routes.bots}?includeArchived=true`);
}

export async function archiveBot(server: ServerRef, botId: string): Promise<BotSummary> {
  return apiFetch<BotSummary>(server, `/api/bots/${botId}/archive`, { method: "POST" });
}

export async function restoreBot(server: ServerRef, botId: string): Promise<BotSummary> {
  return apiFetch<BotSummary>(server, `/api/bots/${botId}/restore`, { method: "POST" });
}

export async function getMatterState(server: ServerRef, botId: string): Promise<MatterState> {
  return apiFetch<MatterState>(server, `/api/bots/${botId}/matters`);
}

export async function createBot(
  server: ServerRef,
  request: CreateBotRequest,
): Promise<BotSummary> {
  return apiFetch<BotSummary>(server, Routes.bots, {
    method: "POST",
    json: request,
  });
}

export async function getBot(
  server: ServerRef,
  botId: string,
): Promise<BotSummary> {
  return apiFetch<BotSummary>(server, Routes.bot(botId));
}

export async function updateBotProfile(
  server: ServerRef,
  botId: string,
  request: UpdateBotProfileRequest,
): Promise<BotSummary> {
  return apiFetch<BotSummary>(server, Routes.bot(botId), {
    method: "PATCH",
    json: request,
  });
}

export async function deleteBot(
  server: ServerRef,
  botId: string,
): Promise<void> {
  await apiFetch(server, Routes.bot(botId), { method: "DELETE" });
}

export async function getDefinition(
  server: ServerRef,
  botId: string,
  key: "rules",
): Promise<{ key: "rules"; content: string }> {
  return apiFetch(server, Routes.definition(botId, key));
}

export async function saveDefinition(
  server: ServerRef,
  botId: string,
  key: "rules",
  content: string,
): Promise<void> {
  await apiFetch(server, Routes.definition(botId, key), {
    method: "PUT",
    json: { content },
  });
}

export async function listMemory(
  server: ServerRef,
  botId: string,
): Promise<MemoryFileView[]> {
  return apiFetch(server, Routes.memory(botId));
}

export async function saveMemory(
  server: ServerRef,
  botId: string,
  input: { name: string; content: string; oldName?: string },
): Promise<MemoryFileView[]> {
  return apiFetch(server, Routes.memory(botId), {
    method: "PUT",
    json: input,
  });
}

export async function deleteMemory(
  server: ServerRef,
  botId: string,
  name: string,
): Promise<MemoryFileView[]> {
  return apiFetch(
    server,
    `${Routes.memory(botId)}?name=${encodeURIComponent(name)}`,
    { method: "DELETE" },
  );
}

export async function listSkills(
  server: ServerRef,
  botId: string,
): Promise<SkillView[]> {
  return apiFetch(server, Routes.skills(botId));
}

export async function listRoutines(
  server: ServerRef,
  botId: string,
): Promise<RoutineView[]> {
  return apiFetch(server, Routes.routines(botId));
}

export async function saveQuestionTimeout(
  server: ServerRef,
  botId: string,
  questionTimeout: QuestionTimeout,
): Promise<QuestionTimeout> {
  return apiFetch(server, Routes.questionTimeout(botId), {
    method: "PUT",
    json: questionTimeout,
  });
}

export async function saveCompaction(
  server: ServerRef,
  botId: string,
  compaction: CompactionThresholds,
): Promise<CompactionThresholds> {
  return apiFetch(server, Routes.compaction(botId), {
    method: "PUT",
    json: compaction,
  });
}

export async function getCompactionStatus(
  server: ServerRef,
  botId: string,
): Promise<CompactionStatusView> {
  return apiFetch(server, Routes.compactionStatus(botId));
}

/** 手动压缩主会话：与 compact_context 工具同一机制；不启动对话生成、不改阈值 */
export async function runCompaction(
  server: ServerRef,
  botId: string,
  requestId: string,
): Promise<{ operation: CompactionOperationView; merged: boolean; status: CompactionStatusView }> {
  return apiFetch(server, Routes.compactionRun(botId), {
    method: "POST",
    json: { requestId },
  });
}

export async function listProviders(
  server: ServerRef,
  botId: string,
): Promise<ProviderView[]> {
  return apiFetch(server, Routes.providers(botId));
}

export async function createProvider(
  server: ServerRef,
  botId: string,
  request: CreateProviderRequest,
): Promise<ProviderView> {
  return apiFetch(server, Routes.providers(botId), {
    method: "POST",
    json: request,
  });
}

export async function updateProvider(
  server: ServerRef,
  botId: string,
  providerId: string,
  request: UpdateProviderRequest,
): Promise<ProviderView> {
  return apiFetch(server, Routes.provider(botId, providerId), {
    method: "PATCH",
    json: request,
  });
}

export async function deleteProvider(
  server: ServerRef,
  botId: string,
  providerId: string,
): Promise<void> {
  await apiFetch(server, Routes.provider(botId, providerId), {
    method: "DELETE",
  });
}

export async function setProviderAuth(
  server: ServerRef,
  botId: string,
  providerId: string,
  authMethod: ProviderAuthMethod,
): Promise<ProviderView> {
  return apiFetch(server, Routes.providerAuth(botId, providerId), {
    method: "PUT",
    json: { authMethod },
  });
}

export async function setProviderApiKey(
  server: ServerRef,
  botId: string,
  providerId: string,
  apiKey: string,
): Promise<ProviderView> {
  return apiFetch(server, Routes.providerApiKey(botId, providerId), {
    method: "PUT",
    json: { apiKey },
  });
}

export async function providerLogin(
  server: ServerRef,
  botId: string,
  providerId: string,
  action: LoginAction,
  body?: { code?: string },
): Promise<ProviderView> {
  return apiFetch(server, Routes.providerLogin(botId, providerId, action), {
    method: "POST",
    json: body ?? {},
  });
}

export async function fetchProviderModels(
  server: ServerRef,
  botId: string,
  providerId: string,
): Promise<FetchedProviderModel[]> {
  const result = await apiFetch<{ models: FetchedProviderModel[] }>(
    server,
    Routes.fetchProviderModels(botId, providerId),
    { method: "POST", json: {} },
  );
  return result.models;
}

export async function addProviderModel(
  server: ServerRef,
  botId: string,
  providerId: string,
  input: ProviderModelInput,
): Promise<ProviderView> {
  return apiFetch(server, Routes.providerModels(botId, providerId), {
    method: "POST",
    json: input,
  });
}

export async function updateProviderModel(
  server: ServerRef,
  botId: string,
  providerId: string,
  modelId: string,
  input: ProviderModelInput,
): Promise<ProviderView> {
  return apiFetch(server, Routes.providerModel(botId, providerId, modelId), {
    method: "PATCH",
    json: input,
  });
}

export async function deleteProviderModel(
  server: ServerRef,
  botId: string,
  providerId: string,
  modelId: string,
): Promise<ProviderView> {
  return apiFetch(server, Routes.providerModel(botId, providerId, modelId), {
    method: "DELETE",
  });
}

export async function setBotModel(
  server: ServerRef,
  botId: string,
  input: { modelRef?: string; thinking?: ThinkingLevel },
): Promise<BotSummary> {
  return apiFetch(server, Routes.model(botId), {
    method: "PUT",
    json: input,
  });
}

export async function getInheritance(
  server: ServerRef,
  botId: string,
): Promise<InheritanceView> {
  return apiFetch(server, Routes.inheritance(botId));
}

export async function saveInheritance(
  server: ServerRef,
  botId: string,
  input: { parentId: string; links: string[] },
): Promise<InheritanceView> {
  return apiFetch(server, Routes.inheritance(botId), {
    method: "PUT",
    json: input,
  });
}

export async function syncInheritance(
  server: ServerRef,
  botId: string,
  keys?: string[],
): Promise<InheritanceView> {
  return apiFetch(server, Routes.inheritanceSync(botId), {
    method: "POST",
    json: keys && keys.length > 0 ? { keys } : {},
  });
}

/** 导出 Bot 压缩包 `.sbot.zip` 字节 */
export async function exportBotArchive(
  server: ServerRef,
  botId: string,
  options: { includeKey?: boolean; keys?: string[] },
): Promise<ArrayBuffer> {
  const params = new URLSearchParams();
  params.set("includeKey", options.includeKey === false ? "0" : "1");
  if (options.keys) params.set("keys", options.keys.join(","));
  const query = params.toString();
  return apiFetchBytes(
    server,
    `${Routes.exportBot(botId)}${query ? `?${query}` : ""}`,
  );
}

/** 从压缩包创建新 Bot（multipart：file=压缩包，name/role/color/shape，keys） */
export async function createBotFromArchive(
  server: ServerRef,
  input: {
    name: string;
    role: string;
    color: string;
    shape: string;
    archive: Blob;
    keys: string[];
  },
): Promise<BotSummary> {
  const form = new FormData();
  form.append("file", input.archive, "bot.sbot.zip");
  form.append("name", input.name);
  form.append("role", input.role);
  form.append("color", input.color);
  form.append("shape", input.shape);
  form.append("keys", JSON.stringify(input.keys));
  return apiFetch(server, `${Routes.bots}/import`, { method: "POST", form });
}

/** 把压缩包内选中的定义项并入当前 Bot；同名供应商 / Skill 以来源内容替换，记忆逐文件合并 */
export async function importArchive(
  server: ServerRef,
  botId: string,
  input: { archive: Blob; options: ImportArchiveOptions },
): Promise<ImportDefinitionResult> {
  const form = new FormData();
  form.append("file", input.archive, "bot.sbot.zip");
  form.append("keys", JSON.stringify(input.options.keys));
  if (input.options.applyModel) form.append("applyModel", JSON.stringify(input.options.applyModel));
  return apiFetch(server, Routes.importDefinition(botId), { method: "POST", form });
}

export async function listMessages(
  server: ServerRef,
  botId: string,
  options: { before?: string; around?: string; after?: string; limit?: number } = {},
): Promise<MessagesPage> {
  const params = new URLSearchParams();
  if (options.before) params.set("before", options.before);
  if (options.around) params.set("around", options.around);
  if (options.after) params.set("after", options.after);
  if (options.limit) params.set("limit", String(options.limit));
  const query = params.toString();
  return apiFetch(
    server,
    `${Routes.messages(botId)}${query ? `?${query}` : ""}`,
  );
}

export async function searchMessages(
  server: ServerRef,
  botId: string,
  query: string,
): Promise<MessageView[]> {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  const result = await apiFetch<{ items: MessageView[] }>(
    server,
    `${Routes.searchMessages(botId)}${query ? `?${params}` : ""}`,
  );
  return result.items;
}

export async function sendMessage(
  server: ServerRef,
  botId: string,
  request: SendMessageRequest,
): Promise<SendMessageResponse> {
  return apiFetch(server, Routes.messages(botId), {
    method: "POST",
    json: request,
  });
}

export async function answerQuestion(
  server: ServerRef,
  botId: string,
  messageId: string,
  request: AnswerQuestionRequest,
): Promise<void> {
  await apiFetch(server, Routes.answer(botId, messageId), {
    method: "POST",
    json: request,
  });
}

export async function uploadFiles(
  server: ServerRef,
  botId: string,
  files: File[],
): Promise<Attachment[]> {
  const form = new FormData();
  for (const file of files) form.append("file", file, file.name);
  return apiFetch<Attachment[]>(server, Routes.files(botId), {
    method: "POST",
    form,
  });
}

export async function queryUsage(
  server: ServerRef,
  botId: string,
  range: UsageRange,
  source: UsageSourceFilter = "all",
  provider = "",
): Promise<UsageSummary> {
  const params = `range=${encodeURIComponent(range)}&source=${encodeURIComponent(source)}${provider ? `&provider=${encodeURIComponent(provider)}` : ""}`;
  return apiFetch(server, `${Routes.usage(botId)}?${params}`);
}

// ---------------------------------------------------------------------------
// 多后端：服务器登记与客户端偏好都由直连后端持有，客户端不做持久化
// ---------------------------------------------------------------------------

/** 直连后端自身的引用（同源） */
const local: ServerRef = { id: "self", local: true };

/** 直连后端的健康检查：版本号等运行时信息（免鉴权） */
export async function getHealth(): Promise<HealthResponse> {
  return apiFetch<HealthResponse>(local, Routes.health);
}

/** 指定后端（本机或远程经代理）的健康检查与能力标识查询 */
export async function getServerHealth(server: ServerRef): Promise<HealthResponse> {
  return apiFetch<HealthResponse>(server, Routes.health);
}

export async function listServers(): Promise<ServerView[]> {
  return apiFetch<ServerView[]>(local, MultiServerRoutes.servers);
}

export async function addServer(input: AddServerRequest): Promise<ServerView> {
  return apiFetch<ServerView>(local, MultiServerRoutes.servers, { method: "POST", json: input });
}

export async function updateServer(serverId: string, input: UpdateServerRequest): Promise<ServerView> {
  return apiFetch<ServerView>(local, MultiServerRoutes.server(serverId), { method: "PATCH", json: input });
}

export async function deleteServer(serverId: string): Promise<void> {
  await apiFetch<undefined>(local, MultiServerRoutes.server(serverId), { method: "DELETE" });
}

export async function moveServer(serverId: string, direction: -1 | 1): Promise<ServerView[]> {
  return apiFetch<ServerView[]>(local, MultiServerRoutes.serverMove(serverId), {
    method: "POST",
    json: { direction },
  });
}

export async function loadPrefs(): Promise<ClientPrefs> {
  return apiFetch<ClientPrefs>(local, MultiServerRoutes.prefs);
}

export async function savePrefs(prefs: ClientPrefs): Promise<ClientPrefs> {
  return apiFetch<ClientPrefs>(local, MultiServerRoutes.prefs, { method: "PUT", json: prefs });
}

/** 个人待办：只落在直连后端的用户数据文件，与服务器偏好一样不跟随具体服务器 */
export async function loadTodos(): Promise<UserTodosView> {
  return apiFetch<UserTodosView>(local, MultiServerRoutes.userTodos);
}

export async function markTodo(request: UserTodoMarkRequest): Promise<UserTodosView> {
  return apiFetch<UserTodosView>(local, MultiServerRoutes.userTodos, {
    method: "POST",
    json: request,
  });
}

export async function removeTodo(todoId: string): Promise<UserTodosView> {
  return apiFetch<UserTodosView>(local, MultiServerRoutes.userTodo(todoId), {
    method: "DELETE",
  });
}


// ---------------------------------------------------------------------------
// 内网穿透（frp）：直连后端配置与进程控制
// ---------------------------------------------------------------------------

export async function getFrp(): Promise<FrpView> {
  return apiFetch<FrpView>(local, Routes.frp);
}

export async function saveFrp(input: SaveFrpRequest): Promise<FrpView> {
  return apiFetch<FrpView>(local, Routes.frp, { method: "PUT", json: input });
}

export async function startFrp(): Promise<FrpView> {
  return apiFetch<FrpView>(local, Routes.frpStart, { method: "POST", json: {} });
}

export async function stopFrp(): Promise<FrpView> {
  return apiFetch<FrpView>(local, Routes.frpStop, { method: "POST", json: {} });
}
