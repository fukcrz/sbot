import { useSyncExternalStore } from "react";
import type { AuthLoginResponse, AuthStatus } from "@sbot/protocol";

export type AuthGateState =
  | { kind: "checking" }
  | { kind: "ready" }
  | { kind: "login"; status: AuthStatus }
  | { kind: "https"; status: AuthStatus }
  | { kind: "locked"; status: AuthStatus }
  | { kind: "error"; message: string };

let state: AuthGateState = { kind: "checking" };
const listeners = new Set<() => void>();

function setState(next: AuthGateState): void {
  state = next;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function gateFromStatus(status: AuthStatus): AuthGateState {
  if (!status.required || status.authenticated) return { kind: "ready" };
  if (status.mode === "locked") return { kind: "locked", status };
  if (!status.secure) return { kind: "https", status };
  return { kind: "login", status };
}

export async function fetchAuthStatus(): Promise<AuthStatus> {
  const response = await fetch("/api/auth/status", {
    credentials: "same-origin",
    cache: "no-store",
    headers: { "X-Sbot-Client": "web" },
  });
  if (!response.ok) throw new Error("无法读取登录状态");
  return (await response.json()) as AuthStatus;
}

export async function refreshAuthGate(): Promise<void> {
  try {
    const status = await fetchAuthStatus();
    setState(gateFromStatus(status));
  } catch {
    setState({ kind: "error", message: "无法连接到服务器" });
  }
}

/** API 或 watch 报 401/4401 时调用：先卸载业务界面，再查询最新登录状态。 */
export function notifyAuthRequired(): void {
  if (state.kind === "ready") setState({ kind: "checking" });
  void refreshAuthGate();
}

export async function loginWithPassword(password: string, remember: boolean): Promise<void> {
  const response = await fetch("/api/auth/login", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json", "X-Sbot-Client": "web" },
    body: JSON.stringify({ password, remember }),
  });
  if (!response.ok) {
    let message = "登录失败";
    let code = "";
    try {
      const body = (await response.json()) as { error?: string; code?: string };
      message = body?.error || message;
      code = body?.code || "";
    } catch {
      // 非 JSON 错误响应
    }
    if (response.status === 426 || code === "HTTPS_REQUIRED") {
      await refreshAuthGate();
    }
    throw new Error(message);
  }
  const data = (await response.json()) as AuthLoginResponse;
  setState(gateFromStatus(data.status));
}

export async function logoutCurrentSession(): Promise<void> {
  const response = await fetch("/api/auth/logout", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "X-Sbot-Client": "web" },
  });
  if (!response.ok) throw new Error("退出失败，请重试");
}

export function useAuthGate(): AuthGateState {
  return useSyncExternalStore(subscribe, () => state, () => state);
}
