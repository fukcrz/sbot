import type { ProviderPreset } from "../types";

export const apiProtocols: [string, string][] = [
  ["openai-completions", "OpenAI Chat Completions"],
  ["openai-responses", "OpenAI Responses"],
  ["anthropic-messages", "Anthropic Messages"],
  ["google-generative-ai", "Google Generative AI"],
];

export const providerPresets: ProviderPreset[] = [
  {
    id: "anthropic",
    name: "Anthropic",
    api: "anthropic-messages",
    baseUrl: "https://api.anthropic.com",
    auth: ["api_key", "oauth"],
    models: [
      {
        name: "Claude Sonnet 4.5",
        model: "claude-sonnet-4-5",
        contextWindow: 200000,
        inputModalities: ["text", "image"],
      },
      {
        name: "Claude Haiku 4.5",
        model: "claude-haiku-4-5",
        contextWindow: 200000,
        inputModalities: ["text", "image"],
      },
    ],
  },
  {
    id: "openai",
    name: "OpenAI",
    api: "openai-completions",
    baseUrl: "https://api.openai.com/v1",
    auth: ["api_key", "oauth"],
    models: [
      {
        name: "GPT-5",
        model: "gpt-5",
        contextWindow: 400000,
        inputModalities: ["text", "image"],
      },
      {
        name: "GPT-5 mini",
        model: "gpt-5-mini",
        contextWindow: 400000,
        inputModalities: ["text", "image"],
      },
    ],
  },
  {
    id: "google",
    name: "Google",
    api: "google-generative-ai",
    baseUrl: "https://generativelanguage.googleapis.com",
    auth: ["api_key", "oauth"],
    models: [
      {
        name: "Gemini 2.5 Pro",
        model: "gemini-2.5-pro",
        contextWindow: 1000000,
        inputModalities: ["text", "image"],
      },
      {
        name: "Gemini 2.5 Flash",
        model: "gemini-2.5-flash",
        contextWindow: 1000000,
        inputModalities: ["text", "image"],
      },
    ],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    api: "openai-completions",
    baseUrl: "https://openrouter.ai/api/v1",
    auth: ["api_key"],
    models: [
      {
        name: "Claude Sonnet 4.5",
        model: "anthropic/claude-sonnet-4.5",
        contextWindow: 200000,
        inputModalities: ["text", "image"],
      },
    ],
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    api: "openai-completions",
    baseUrl: "https://api.deepseek.com/v1",
    auth: ["api_key"],
    models: [
      {
        name: "DeepSeek Chat",
        model: "deepseek-chat",
        contextWindow: 128000,
        inputModalities: ["text"],
      },
    ],
  },
  {
    id: "ollama",
    name: "Ollama",
    api: "openai-completions",
    baseUrl: "http://127.0.0.1:11434/v1",
    auth: ["none"],
    models: [
      {
        name: "Qwen3 8B",
        model: "qwen3:8b",
        contextWindow: 32768,
        inputModalities: ["text"],
      },
      {
        name: "Llama 3.3",
        model: "llama3.3",
        contextWindow: 128000,
        inputModalities: ["text"],
      },
    ],
  },
];

export const customPreset: ProviderPreset = {
  id: "custom",
  name: "自定义供应商",
  api: "openai-completions",
  baseUrl: "",
  auth: ["api_key", "none"],
  models: [],
};

export const presetOf = (id: string): ProviderPreset =>
  providerPresets.find((p) => p.id === id) || customPreset;
