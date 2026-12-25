/** 上下文 token 紧凑格式：26K / 1M（只用于「已用 / 模型总上下文」展示，不显示阈值冒充总量） */
export function formatContextTokens(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n >= 1_000_000) {
    const m = Math.round(n / 100_000) / 10;
    return `${m}M`;
  }
  if (n >= 1000) return `${Math.round(n / 1000)}K`;
  return String(Math.round(n));
}

/** 「已用 / 总窗口」；总窗口未知时只给已用量，已用量也没有时显示 — */
export function formatContextPair(used?: number, total?: number): string {
  const usedText = used !== undefined && Number.isFinite(used) ? formatContextTokens(used) : "—";
  const totalText =
    total !== undefined && Number.isFinite(total) && total > 0 ? formatContextTokens(total) : undefined;
  return totalText ? `${usedText} / ${totalText}` : usedText;
}
