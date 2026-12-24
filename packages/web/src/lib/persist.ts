import type { ClientPrefs } from "@sbot/protocol";
import type { SettingsPrefs, ThemeMode } from "../types";

/**
 * 客户端持久化。
 *
 * 服务器列表、远程凭据与偏好都不存浏览器：后端 `/api/servers`、`/api/prefs` 是唯一来源，
 * 这里只保留纯前端的瞬时 UI 状态（当前展开的分组、当前选中的 Bot）。
 */

const UI_KEY = "sbot.ui.v1";

export const DEFAULT_THEME: ThemeMode = "dark";

export interface UiState {
  currentServerId: string;
  active: Record<string, string>;
  collapsed: string[];
}

function emptyUi(): UiState {
  return { currentServerId: "", active: {}, collapsed: [] };
}

export function loadUi(): UiState {
  try {
    const raw = localStorage.getItem(UI_KEY);
    if (!raw) return emptyUi();
    const parsed = JSON.parse(raw) as Partial<UiState>;
    return {
      currentServerId: typeof parsed.currentServerId === "string" ? parsed.currentServerId : "",
      active:
        parsed.active && typeof parsed.active === "object"
          ? (parsed.active as Record<string, string>)
          : {},
      collapsed: Array.isArray(parsed.collapsed)
        ? parsed.collapsed.filter((x): x is string => typeof x === "string")
        : [],
    };
  } catch (error) {
    console.warn("读取界面状态失败，使用默认值", error);
    return emptyUi();
  }
}

export function saveUi(state: UiState): void {
  try {
    localStorage.setItem(UI_KEY, JSON.stringify(state));
  } catch (error) {
    // 存储不可用时只提示：UI 状态丢失不影响会话
    console.warn("保存界面状态失败", error);
  }
}

/** 从 store 状态提取持久化的纯 UI 字段 */
export function uiStateOf(state: {
  currentServerId: string;
  servers: Array<{ id: string; active: string }>;
  collapsed: string[];
}): UiState {
  return {
    currentServerId: state.currentServerId,
    active: Object.fromEntries(state.servers.map((server) => [server.id, server.active])),
    collapsed: state.collapsed,
  };
}

export function prefsPayload(theme: ThemeMode, settings: SettingsPrefs): ClientPrefs {
  return { theme, settings: sanitizePrefs(settings) };
}

/** 已移除的设置项：旧 client-prefs.json 里残留的字段不再写回，也不进入前端状态 */
const REMOVED_PREF_KEYS = ["language", "top"];

export function sanitizePrefs<T extends object>(settings: T): Record<string, unknown> {
  const next = { ...(settings as Record<string, unknown>) };
  for (const key of REMOVED_PREF_KEYS) delete next[key];
  return next;
}
