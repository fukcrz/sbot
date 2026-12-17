import type { ProviderPreset } from "../types";

export const providerPresets: ProviderPreset[] = [
  {
    id: "anthropic",
    name: "Anthropic",
    api: "anthropic-messages",
    baseUrl: "https://api.anthropic.com",
    auth: ["api_key", "oauth"],
    models: [
      { name: "Claude Sonnet 4.5", model: "claude-sonnet-4-5" },
      { name: "Claude Haiku 4.5", model: "claude-haiku-4-5" },
    ],
  },
  {
    id: "openai",
    name: "OpenAI",
    api: "openai-completions",
    baseUrl: "https://api.openai.com/v1",
    auth: ["api_key", "oauth"],
    models: [
      { name: "GPT-5", model: "gpt-5" },
      { name: "GPT-5 mini", model: "gpt-5-mini" },
    ],
  },
  {
    id: "google",
    name: "Google",
    api: "google-generative-ai",
    baseUrl: "https://generativelanguage.googleapis.com",
    auth: ["api_key", "oauth"],
    models: [
      { name: "Gemini 2.5 Pro", model: "gemini-2.5-pro" },
      { name: "Gemini 2.5 Flash", model: "gemini-2.5-flash" },
    ],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    api: "openai-completions",
    baseUrl: "https://openrouter.ai/api/v1",
    auth: ["api_key"],
    models: [{ name: "Claude Sonnet 4.5", model: "anthropic/claude-sonnet-4.5" }],
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    api: "openai-completions",
    baseUrl: "https://api.deepseek.com/v1",
    auth: ["api_key"],
    models: [{ name: "DeepSeek Chat", model: "deepseek-chat" }],
  },
];

export const customPreset: ProviderPreset = {
  id: "custom",
  name: "自定义供应商",
  api: "openai-completions",
  baseUrl: "",
  auth: ["api_key", "oauth"],
  models: [],
};

export const presetOf = (id: string): ProviderPreset =>
  providerPresets.find((p) => p.id === id) || customPreset;
