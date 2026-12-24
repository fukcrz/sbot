/** 本地日期时间 + 秒 + IANA 时区 + UTC 偏移，如 `2026-12-23 10:32:05（Asia/Shanghai，UTC+8）`。模型可见的时间统一用此格式。 */
export function localTimeText(now: Date = new Date()): string {
  const text = new Intl.DateTimeFormat("sv-SE", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(now);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const offsetMinutes = -now.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  const offset = `UTC${sign}${hours}${minutes > 0 ? `:${String(minutes).padStart(2, "0")}` : ""}`;
  return `${text}（${zone}，${offset}）`;
}

/**
 * 可见新输入（用户消息 / 可见唤醒）开头的一次性时间行，如 `[消息时间 2026-12-23 10:32:05（Asia/Shanghai，UTC+8）]`。
 * 只随该条输入进模型内容一次，不进 system，也不改 entry.data 与用户可见文本。
 */
export function inputTimeLine(kind: "消息时间" | "唤醒时间", now: Date = new Date()): string {
  return `[${kind} ${localTimeText(now)}]`;
}
