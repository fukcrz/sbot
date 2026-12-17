import type { Server, SettingsPrefs, ThemeMode } from "../types";

export const PERSIST_KEY = "sbot.client.v1";

export function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return { ...fallback, ...(JSON.parse(raw) as T) };
  } catch {
    return fallback;
  }
}

export function saveJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 存储不可用时忽略：本地偏好丢失不影响会话
  }
}

export function persistClient(state: {
  servers: Server[];
  currentServerId: string;
  theme: ThemeMode;
  settings: SettingsPrefs;
}): void {
  saveJson(PERSIST_KEY, {
    servers: state.servers.map(({ id, name, url, secret }) => ({
      id,
      name,
      url,
      secret,
    })),
    currentServerId: state.currentServerId,
    theme: state.theme,
    settings: state.settings,
  });
}
