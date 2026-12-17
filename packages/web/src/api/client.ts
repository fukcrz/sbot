import { Routes } from "@sbot/protocol";
import type {
  AnswerQuestionRequest,
  Attachment,
  BotDefinitionExport,
  BotSummary,
  CreateBotRequest,
  CreateProviderRequest,
  Heartbeat,
  InheritanceView,
  LoginStartResponse,
  MemoryFileView,
  MessagesPage,
  ProviderAuthMethod,
  ProviderModelInput,
  ProviderView,
  RoutineView,
  SendMessageRequest,
  SendMessageResponse,
  SkillView,
  ThinkingLevel,
  UpdateBotProfileRequest,
  UpdateProviderRequest,
  UsageRange,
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

export interface ServerRef {
  url: string;
  secret?: string;
}

export function serverBase(url: string): string {
  if (!url) return window.location.origin;
  return url.replace(/\/+$/, "");
}

export function normalizeServerUrl(input: string): string {
  const value = input.trim();
  if (!value) return "";
  const withScheme = /^https?:\/\//i.test(value) ? value : `http://${value}`;
  return withScheme.replace(/\/+$/, "");
}

export function absoluteUrl(server: ServerRef, path: string): string {
  if (!path) return "";
  if (/^(https?:|blob:|data:)/i.test(path)) return path;
  return `${serverBase(server.url)}${path.startsWith("/") ? path : `/${path}`}`;
}

function authHeaders(server: ServerRef): Record<string, string> {
  return server.secret ? { Authorization: `Bearer ${server.secret}` } : {};
}

type FetchInit = Omit<RequestInit, "body"> & {
  json?: unknown;
  form?: FormData;
  body?: BodyInit;
};

export async function apiFetch<T>(
  server: ServerRef,
  path: string,
  init: FetchInit = {},
): Promise<T> {
  const { json, form, headers: rawHeaders, ...rest } = init;
  const headers = new Headers(rawHeaders);
  for (const [key, value] of Object.entries(authHeaders(server)))
    headers.set(key, value);
  let body = rest.body;
  if (json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(json);
  }
  if (form) body = form;
  let response: Response;
  try {
    response = await fetch(`${serverBase(server.url)}${path}`, {
      ...rest,
      headers,
      body,
    });
  } catch {
    throw new ApiError(0, "无法连接到服务器");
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
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError(response.status, "服务器响应格式错误");
  }
}

export async function checkHealth(server: ServerRef): Promise<void> {
  await apiFetch(server, Routes.health);
}

export async function listBots(server: ServerRef): Promise<BotSummary[]> {
  return apiFetch<BotSummary[]>(server, Routes.bots);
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
  key: "soul" | "rules",
): Promise<{ key: "soul" | "rules"; content: string }> {
  return apiFetch(server, Routes.definition(botId, key));
}

export async function saveDefinition(
  server: ServerRef,
  botId: string,
  key: "soul" | "rules",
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

export async function getHeartbeat(
  server: ServerRef,
  botId: string,
): Promise<Heartbeat> {
  return apiFetch(server, Routes.heartbeat(botId));
}

export async function saveHeartbeat(
  server: ServerRef,
  botId: string,
  heartbeat: Heartbeat,
): Promise<Heartbeat> {
  return apiFetch(server, Routes.heartbeat(botId), {
    method: "PUT",
    json: heartbeat,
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
  action: "start" | "finish" | "cancel" | "logout",
  body?: { code?: string },
): Promise<LoginStartResponse> {
  return apiFetch(server, Routes.providerLogin(botId, providerId, action), {
    method: "POST",
    json: body ?? {},
  });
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

export async function resetInheritanceItem(
  server: ServerRef,
  botId: string,
  key: string,
): Promise<InheritanceView> {
  return apiFetch(server, Routes.inheritanceReset(botId), {
    method: "POST",
    json: { key },
  });
}

export async function exportBot(
  server: ServerRef,
  botId: string,
  options: { includeKey?: boolean; keys?: string[] },
): Promise<BotDefinitionExport> {
  const params = new URLSearchParams();
  if (options.includeKey) params.set("includeKey", "1");
  if (options.keys) params.set("keys", options.keys.join(","));
  const query = params.toString();
  return apiFetch(
    server,
    `${Routes.exportBot(botId)}${query ? `?${query}` : ""}`,
  );
}

export async function listMessages(
  server: ServerRef,
  botId: string,
  options: { before?: string; limit?: number } = {},
): Promise<MessagesPage> {
  const params = new URLSearchParams();
  if (options.before) params.set("before", options.before);
  if (options.limit) params.set("limit", String(options.limit));
  const query = params.toString();
  return apiFetch(
    server,
    `${Routes.messages(botId)}${query ? `?${query}` : ""}`,
  );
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

export async function abortBot(server: ServerRef, botId: string): Promise<void> {
  await apiFetch(server, Routes.abort(botId), { method: "POST", json: {} });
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

export async function registerFile(
  server: ServerRef,
  botId: string,
  input: { path: string; copy?: boolean; name?: string; size?: number; kind?: string },
): Promise<Attachment> {
  return apiFetch(server, Routes.fileRegister(botId), {
    method: "POST",
    json: input,
  });
}

export async function queryUsage(
  server: ServerRef,
  botId: string,
  range: UsageRange,
): Promise<UsageSummary> {
  return apiFetch(server, `${Routes.usage(botId)}?range=${range}`);
}
