import type {
  Bot,
  BotStatus,
  ProviderConfig,
  ProviderModel,
  TaskKind,
} from "../types";

export function uid(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  return crypto.getRandomValues(new Uint32Array(4)).join("-") + Date.now();
}

export const BOT_STATUS_LABEL: Record<BotStatus, string> = {
  running: "运行中",
  idle: "空闲",
};

export const TASK_LABEL: Record<TaskKind, string> = {
  chat: "对话",
  research: "研究",
  code: "编码",
  write: "写作",
  plan: "规划",
};

export const clock = () =>
  new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export const modelLabel = (
  m: Pick<ProviderModel, "name" | "model">,
  provider?: string,
) => `${provider || "未指定供应商"}/${m.name || m.model || "未命名模型"}`;

export const allModels = (bot: Bot) =>
  bot.defs.providers.flatMap((provider) =>
    provider.models.map((model) => ({ provider, model })),
  );

export const providerReady = (provider: ProviderConfig) =>
  provider.authMethod === "none"
    ? true
    : provider.authMethod === "api_key"
      ? !!provider.apiKey
      : provider.loginState === "connected";

export const usableModels = (bot: Bot) =>
  allModels(bot).filter(({ provider }) => providerReady(provider));

export const findModel = (bot: Bot, id: string) =>
  allModels(bot).find((item) => item.model.id === id);

export function fileKind(f: File): string | null {
  if (f.type.startsWith("image/")) return "image";
  if (f.type.startsWith("video/")) return "video";
  if (f.type.startsWith("audio/")) return "audio";
  if (f.type === "application/pdf" || /\.pdf$/i.test(f.name)) return "pdf";
  return null;
}

const urls = new WeakMap<File, string>();
export function fileURL(f: File): string {
  let url = urls.get(f);
  if (!url) {
    url = URL.createObjectURL(f);
    urls.set(f, url);
  }
  return url;
}
