/**
 * Routine 的自然语言定时解析（本地时区）。
 * 支持：每天 HH:MM、每周X HH:MM、每小时、每 N 分钟、每 N 小时、每 N 天 HH:MM、
 * N 分钟后、YYYY-MM-DD HH:MM（一次性）、"一次：..." 前缀。
 */

export type ParsedSchedule =
  | { kind: "once"; at: number }
  | { kind: "hourly"; minute: number }
  | { kind: "everyMinutes"; minutes: number }
  | { kind: "everyHours"; hours: number; minute: number }
  | { kind: "daily"; hour: number; minute: number }
  | { kind: "weekly"; weekday: number; hour: number; minute: number }
  | { kind: "everyDays"; days: number; hour: number; minute: number };

const WEEKDAY_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  日: 0,
  天: 0,
  1: 1,
  2: 2,
  3: 3,
  4: 4,
  5: 5,
  6: 6,
  7: 0,
};

const SCHEDULE_HELP =
  "无法解析定时表达。可用写法：每天 HH:MM、每周X HH:MM、每小时、每 N 分钟、每 N 小时、N 分钟后、YYYY-MM-DD HH:MM。";

/** 统一全角冒号、空白与「一次」前缀 */
function normalizeScheduleText(text: string): string {
  return (text ?? "")
    .trim()
    .replace(/：/g, ":")
    .replace(/\s+/g, " ")
    .replace(/^一次\s*[:：]?\s*/, "")
    .replace(/^仅一次\s*[:：]?\s*/, "");
}

/** YYYY-MM-DD HH:MM(:SS)\n */
function parseOnceDateTime(text: string): ParsedSchedule | null {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (!m) return null;
  const at = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0)).getTime();
  if (Number.isNaN(at)) throw new Error(SCHEDULE_HELP);
  return { kind: "once", at };
}

/** N 分钟后：一次性，锚定在解析（创建/编辑）时刻 */
function parseAfterMinutes(text: string): ParsedSchedule | null {
  const m = /^(\d+)\s*分钟后$/.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  if (n <= 0) throw new Error(SCHEDULE_HELP);
  return { kind: "once", at: Date.now() + n * 60_000 };
}

/** 每 N 分钟 */
function parseEveryMinutes(text: string): ParsedSchedule | null {
  const m = /^每\s*(\d+)\s*分钟$/.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  if (n <= 0) throw new Error(SCHEDULE_HELP);
  return { kind: "everyMinutes", minutes: n };
}

/** 每 N 小时（可选第 M 分） */
function parseEveryHours(text: string): ParsedSchedule | null {
  const m = /^每\s*(\d+)\s*小时(?:\s*第?\s*(\d{1,2})\s*分?)?$/.exec(text);
  if (!m) return null;
  const hours = Number(m[1]);
  const minute = m[2] !== undefined ? Number(m[2]) : 0;
  if (hours <= 0 || minute < 0 || minute > 59) throw new Error(SCHEDULE_HELP);
  return { kind: "everyHours", hours, minute };
}

/** 每 N 天 HH:MM */
function parseEveryDays(text: string): ParsedSchedule | null {
  const m = /^每\s*(\d+)\s*天\s*(\d{1,2}):(\d{2})$/.exec(text);
  if (!m) return null;
  const days = Number(m[1]);
  const hour = Number(m[2]);
  const minute = Number(m[3]);
  assertTime(hour, minute);
  if (days <= 0) throw new Error(SCHEDULE_HELP);
  return { kind: "everyDays", days, hour, minute };
}

/** 每小时（可选第 M 分） */
function parseHourly(text: string): ParsedSchedule | null {
  const m = /^每小时(?:\s*第?\s*(\d{1,2})\s*分?)?$/.exec(text);
  if (!m) return null;
  const minute = m[1] !== undefined ? Number(m[1]) : 0;
  if (minute < 0 || minute > 59) throw new Error(SCHEDULE_HELP);
  return { kind: "hourly", minute };
}

/** 每周X HH:MM */
function parseWeekly(text: string): ParsedSchedule | null {
  const m = /^每(?:周|星期)\s*([一二三四五六日天1-7])\s*(\d{1,2}):(\d{2})$/.exec(text);
  if (!m) return null;
  const weekday = WEEKDAY_MAP[m[1]];
  const hour = Number(m[2]);
  const minute = Number(m[3]);
  assertTime(hour, minute);
  return { kind: "weekly", weekday, hour, minute };
}

/** 每天 HH:MM */
function parseDaily(text: string): ParsedSchedule | null {
  const m = /^每天\s*(\d{1,2}):(\d{2})$/.exec(text);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  assertTime(hour, minute);
  return { kind: "daily", hour, minute };
}

/** 按固定顺序尝试各写法；都不匹配时报 SCHEDULE_HELP */
export function parseSchedule(text: string): ParsedSchedule {
  const normalized = normalizeScheduleText(text);
  const parsers = [parseOnceDateTime, parseAfterMinutes, parseEveryMinutes, parseEveryHours, parseEveryDays, parseHourly, parseWeekly, parseDaily];
  for (const parse of parsers) {
    const parsed = parse(normalized);
    if (parsed) return parsed;
  }
  throw new Error(SCHEDULE_HELP);
}

function assertTime(hour: number, minute: number): void {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new Error(SCHEDULE_HELP);
  }
}

/** 给定 from 时刻之后（不含当前已过期时刻本身）的下一次触发时间 */
export function nextOccurrence(parsed: ParsedSchedule, from: number): number {
  switch (parsed.kind) {
    case "once":
      return parsed.at;
    case "everyMinutes":
      return from + parsed.minutes * 60_000;
    case "everyHours": {
      const base = new Date(from);
      const next = new Date(base);
      next.setHours(base.getHours() + parsed.hours, parsed.minute, 0, 0);
      if (next.getTime() <= from) next.setTime(next.getTime() + parsed.hours * 3_600_000);
      return next.getTime();
    }
    case "hourly": {
      const next = new Date(from);
      next.setMinutes(parsed.minute, 0, 0);
      if (next.getTime() <= from) next.setHours(next.getHours() + 1);
      return next.getTime();
    }
    case "daily": {
      const next = new Date(from);
      next.setHours(parsed.hour, parsed.minute, 0, 0);
      if (next.getTime() <= from) next.setDate(next.getDate() + 1);
      return next.getTime();
    }
    case "everyDays": {
      const next = new Date(from);
      next.setHours(parsed.hour, parsed.minute, 0, 0);
      while (next.getTime() <= from) next.setDate(next.getDate() + parsed.days);
      return next.getTime();
    }
    case "weekly": {
      const next = new Date(from);
      next.setHours(parsed.hour, parsed.minute, 0, 0);
      const delta = (parsed.weekday - next.getDay() + 7) % 7;
      next.setDate(next.getDate() + delta);
      if (next.getTime() <= from) next.setDate(next.getDate() + 7);
      return next.getTime();
    }
  }
}

export function computeNextRun(schedule: string, from: number): { at: number; kind: "once" | "recurring" } {
  const parsed = parseSchedule(schedule);
  return { at: nextOccurrence(parsed, from), kind: parsed.kind === "once" ? "once" : "recurring" };
}
