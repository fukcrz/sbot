#!/usr/bin/env node
/**
 * 使用观察周报的只读统计脚本：按自然周统计各 Bot 的能力使用率、失败重试、无回复与 Worker 任务量。
 * 口径见 docs/观察指标口径.md。只读文件与只读打开 SQLite，只输出聚合计数；
 * 不输出消息正文、引用/批注原文、错误详情、matters 事件载荷与任何凭据，不读取 bot.json。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const TRUNCATED_PREFIX = "[系统事件 · 输出截断重试 ·";
const PLACEHOLDERS = new Set(["（本轮无输出）", "(本轮无输出)"]);
const MERMAID_FENCE = /(^|\n)[ \t]*```[ \t]*mermaid[ \t]*(?:\r?\n|$)/g;

// ---------- 参数 ----------
function parseArgs(argv) {
  const args = { bots: [], json: false, out: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--data-dir") args.dataDir = next();
    else if (a === "--bot" || a === "--bots") args.bots.push(...String(next()).split(",").map((s) => s.trim()).filter(Boolean));
    else if (a === "--since") args.since = next();
    else if (a === "--until") args.until = next();
    else if (a === "--last-week") args.lastWeek = true;
    else if (a === "--days") args.days = Number(next());
    else if (a === "--json") args.json = true;
    else if (a === "--out") args.out = next();
    else if (a === "--help" || a === "-h") args.help = true;
    else throw new Error(`未知参数：${a}`);
  }
  return args;
}

function usageText() {
  return `用法: node scripts/usage-observe.mjs [选项]
  --data-dir <目录>   数据目录（含 bots/；缺省 SBOT_DATA_DIR 或 %APPDATA%/Sbot/sbot-data）
  --bot <id[,id]>     只统计指定 Bot（缺省 bots/ 下全部含 runtime.sqlite 或 usage.jsonl 的 Bot）
  --last-week         统计上一个完整自然周（缺省）：本地时区周一 00:00 起 7 天
  --since <日> --until <日>  自定义 [since, until) 本地日期，格式 YYYY-MM-DD
  --days <N>          统计截至当前时刻的最近 N*24 小时
  --json              JSON 输出（缺省给人读摘要）
  --out <文件>        同时写入文件（JSON 或文本，取决于是否 --json）`;
}

function resolveDataDir(args) {
  if (args.dataDir) return path.resolve(args.dataDir);
  if (process.env.SBOT_DATA_DIR) return path.resolve(process.env.SBOT_DATA_DIR);
  const appData = process.platform === "win32" && process.env.APPDATA
    ? path.join(process.env.APPDATA, "Sbot", "sbot-data")
    : null;
  if (appData && fs.existsSync(path.join(appData, "bots"))) return appData;
  return path.resolve("sbot-data");
}

function localDate(y, m, d) {
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}
function parseLocalDate(text, label) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text || "");
  if (!m) throw new Error(`${label} 需为 YYYY-MM-DD`);
  const date = localDate(Number(m[1]), Number(m[2]), Number(m[3]));
  if (Number.isNaN(date.getTime())) throw new Error(`${label} 日期非法`);
  return date;
}

function resolveWindow(args, now = new Date()) {
  if (args.since || args.until) {
    if (!args.since || !args.until) throw new Error("--since 与 --until 需同时提供");
    const start = parseLocalDate(args.since, "--since");
    const end = parseLocalDate(args.until, "--until");
    if (end <= start) throw new Error("--until 必须晚于 --since");
    return { start, end, label: `${args.since} ~ ${args.until}` };
  }
  if (Number.isFinite(args.days) && args.days > 0) {
    const end = new Date(now.getTime());
    const start = new Date(now.getTime() - args.days * DAY);
    return { start, end, label: `最近 ${args.days} 天` };
  }
  // 默认：上一个完整自然周（本地时区周一起算）
  const mondayThisWeek = localDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
  const dow = (mondayThisWeek.getDay() + 6) % 7; // 周一=0
  mondayThisWeek.setDate(mondayThisWeek.getDate() - dow);
  const start = new Date(mondayThisWeek.getTime() - 7 * DAY);
  const end = new Date(mondayThisWeek.getTime());
  return { start, end, label: "上一个完整自然周" };
}

// ---------- 读取 ----------
function readJsonl(file) {
  const out = { lines: [], badLines: 0, missing: false };
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    out.missing = true;
    return out;
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === "object") out.lines.push(parsed);
      else out.badLines += 1;
    } catch {
      out.badLines += 1;
    }
  }
  return out;
}

/** 与 UsageStore.load 同口径：req 建记录，res 按 id 合并补丁 */
function loadUsage(file) {
  const raw = readJsonl(file);
  const records = new Map();
  for (const line of raw.lines) {
    if (typeof line.id !== "string") continue;
    if (line.t === "req") {
      const { t: _t, ...rest } = line;
      records.set(line.id, { ...rest });
    } else if (line.t === "res") {
      const cur = records.get(line.id);
      if (cur) {
        const { t: _t, id: _id, ...patch } = line;
        records.set(line.id, { ...cur, ...patch });
      }
    }
  }
  return { records: [...records.values()], badLines: raw.badLines, missing: raw.missing };
}

function loadTiming(file) {
  const raw = readJsonl(file);
  const turns = [];
  const dispatches = [];
  for (const line of raw.lines) {
    if (typeof line.id !== "string") continue;
    if (line.t === "turn" && Number.isFinite(line.startedAt)) {
      const status = line.status === "running" ? "unmeasured" : line.status;
      turns.push({ ...line, status });
    } else if (line.t === "dispatch" && Number.isFinite(line.createdAt) && typeof line.conversationId === "string") {
      dispatches.push({ id: line.id, conversationId: line.conversationId, createdAt: line.createdAt });
    }
  }
  return { turns, dispatches, badLines: raw.badLines, missing: raw.missing };
}

function openSqlite(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return new DatabaseSync(file, { readOnly: true });
  } catch {
    return null;
  }
}

function textOfContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  let out = "";
  for (const block of content) {
    if (block && typeof block === "object" && block.type === "text" && typeof block.text === "string") out += block.text;
  }
  return out;
}

function countMermaid(text) {
  if (typeof text !== "string" || !text.includes("mermaid")) return 0;
  MERMAID_FENCE.lastIndex = 0;
  let n = 0;
  while (MERMAID_FENCE.exec(text)) n += 1;
  return n;
}

function isPeerOrigin(rec) {
  if (rec.kind === "sbot.user_message") {
    const d = rec.data || {};
    return d.from === "bot" && !!d.peer && typeof d.peer === "object";
  }
  if (rec.kind === "sbot.internal_input") {
    const d = rec.data || {};
    return !!d.peerOrigin && typeof d.peerOrigin === "object";
  }
  return false;
}

const INPUT_KINDS = new Set(["sbot.user_message", "sbot.admitted_user_input", "sbot.internal_input", "pi.user"]);

/** 复刻 packages/runtime/src/entries.ts 的 RunSourceTracker，判断 assistant 是否来自纯 Bot 间来源轮次 */
class RunSourceTracker {
  constructor() {
    this.peer = 0;
    this.user = 0;
    this.truncatedPeer = false;
  }
  reset() {
    this.peer = 0;
    this.user = 0;
    this.truncatedPeer = false;
  }
  peerOnly() {
    return this.peer > 0 && this.user === 0;
  }
  observe(rec) {
    if (INPUT_KINDS.has(rec.kind)) {
      if (rec.kind === "sbot.user_message" && !(Array.isArray(rec.model) && rec.model.length) && !isPeerOrigin(rec)) return false;
      if (rec.kind === "pi.user") {
        const text = textOfContent(rec.model?.[0]?.content);
        if (text.startsWith(TRUNCATED_PREFIX)) {
          if (this.truncatedPeer) this.peer += 1;
          this.truncatedPeer = false;
          return false;
        }
      }
      this.truncatedPeer = false;
      if (isPeerOrigin(rec)) this.peer += 1;
      else this.user += 1;
      return false;
    }
    if (rec.kind === "sbot.system_status") {
      this.reset();
      return false;
    }
    if (rec.kind === "pi.assistant") {
      const peerOnly = this.peerOnly();
      const stopReason = rec.model?.[0]?.stopReason ?? "stop";
      if (stopReason !== "toolUse") {
        this.reset();
        this.truncatedPeer = peerOnly && stopReason === "length";
      }
      return peerOnly;
    }
    return false;
  }
}

function emptyCounters() {
  return {
    usage: {
      requests: 0,
      generationRequests: 0,
      compactionRequests: 0,
      completedRequests: 0,
      failedRequests: 0,
      abortedRequests: 0,
      pendingRequests: 0,
      unknownUsageRequests: 0,
      retryTurnsWithFailedRequest: 0,
      retryTurnsRetried: 0,
      retryTurnsRecovered: 0,
      failedRequestsWithFollowup: 0,
    },
    turns: {
      bot: { measured: 0, completed: 0, noReply: 0, failed: 0, aborted: 0, unmeasured: 0, failureReasons: {} },
      worker: { measured: 0, completed: 0, noReply: 0, failed: 0, aborted: 0, unmeasured: 0, failureReasons: {} },
    },
    messages: {
      userMessages: 0,
      userMessagesOtherSource: 0,
      userMessagesMissingTime: 0,
      botOutputMessages: 0,
      botInterimMessages: 0,
      botOutputMissingTime: 0,
      documentMessages: 0,
      botAttachmentMessages: 0,
      chartMessages: 0,
      chartBlocks: 0,
      docChartBlocks: 0,
      chatChartBlocks: 0,
      docQuoteMessages: 0,
      messageNoteMessages: 0,
      anyAnnotationMessages: 0,
      annotationItems: 0,
      singleQuoteMessages: 0,
      multiQuoteMessages: 0,
      singleViaQuotesMessages: 0,
      anyQuoteMessages: 0,
      questions: 0,
      answeredQuestions: 0,
    },
    workers: {
      activeConversations: 0,
      dispatches: 0,
      anchorTasks: 0,
      anchorCompleted: 0,
      anchorFailed: 0,
      anchorAborted: 0,
      anchorUnfinished: 0,
      anchorDurationMs: [],
    },
    matters: {
      created: 0,
      closed: 0,
      activeSnapshot: 0,
      deliveredSnapshot: 0,
      cancelledSnapshot: 0,
      deliverablesSnapshot: 0,
      eventsSnapshot: 0,
    },
  };
}

function addCounters(target, src) {
  const merge = (a, b) => {
    for (const [k, v] of Object.entries(b)) {
      if (typeof v === "number") a[k] = (a[k] || 0) + v;
      else if (v && typeof v === "object" && !Array.isArray(v)) {
        if (!a[k] || typeof a[k] !== "object") a[k] = {};
        merge(a[k], v);
      }
    }
  };
  merge(target, src);
}

function observeBot(botDir, win) {
  const start = win.start.getTime();
  const end = win.end.getTime();
  const inWin = (t) => Number.isFinite(t) && t >= start && t < end;
  const c = emptyCounters();
  const quality = { usageBadLines: 0, timingBadLines: 0, sqlite: false, mattersFile: false };

  // ---- usage + timing ----
  const usage = loadUsage(path.join(botDir, "usage.jsonl"));
  const timing = loadTiming(path.join(botDir, "timing.jsonl"));
  quality.usageBadLines = usage.badLines;
  quality.timingBadLines = timing.badLines;

  const reqsInWin = [];
  for (const rec of usage.records) {
    const sentAt = Date.parse(rec.sentAt);
    if (!inWin(sentAt)) continue;
    reqsInWin.push({ rec, sentAt });
    c.usage.requests += 1;
    if (rec.kind === "compaction") c.usage.compactionRequests += 1;
    else c.usage.generationRequests += 1;
    if (rec.unknown) c.usage.unknownUsageRequests += 1;
    if (rec.status === "error") c.usage.failedRequests += 1;
    else if (rec.status === "aborted") c.usage.abortedRequests += 1;
    else if (rec.status === "pending") c.usage.pendingRequests += 1;
    else c.usage.completedRequests += 1;
  }

  // 轮次（与 UsageStore/TimingStore 同口径：turn.startedAt 落窗）
  const requestsByConv = new Map();
  for (const item of reqsInWin) {
    const cid = item.rec.conversationId;
    if (!cid) continue;
    const list = requestsByConv.get(cid) ?? [];
    list.push(item);
    requestsByConv.set(cid, list);
  }

  for (const turn of timing.turns) {
    if (!inWin(turn.startedAt)) continue;
    const bucket = c.turns[turn.source === "worker" ? "worker" : "bot"];
    if (turn.status === "completed") {
      bucket.measured += 1;
      bucket.completed += 1;
    } else if (turn.status === "no_reply") {
      bucket.measured += 1;
      bucket.noReply += 1;
    } else if (turn.status === "failed") {
      bucket.measured += 1;
      bucket.failed += 1;
    } else if (turn.status === "aborted") {
      bucket.measured += 1;
      bucket.aborted += 1;
    } else {
      bucket.unmeasured += 1;
    }
    if (turn.failureReason) bucket.failureReasons[turn.failureReason] = (bucket.failureReasons[turn.failureReason] || 0) + 1;

    const list = requestsByConv.get(turn.conversationId) ?? [];
    const to = turn.endedAt ?? Number.POSITIVE_INFINITY;
    const related = list.filter((it) => it.sentAt >= turn.startedAt && it.sentAt <= to);
    const gens = related.filter((it) => it.rec.kind !== "compaction").sort((a, b) => a.sentAt - b.sentAt);
    const failed = gens.filter((it) => it.rec.status === "error" || it.rec.status === "aborted");
    if (failed.length === 0) continue;
    c.usage.retryTurnsWithFailedRequest += 1;
    let retried = false;
    let followups = 0;
    for (const f of failed) {
      if (gens.some((g) => g.sentAt > f.sentAt)) {
        followups += 1;
        retried = true;
      }
    }
    c.usage.failedRequestsWithFollowup += followups;
    if (retried) {
      c.usage.retryTurnsRetried += 1;
      if (turn.status === "completed") c.usage.retryTurnsRecovered += 1;
    }
  }

  for (const d of timing.dispatches) {
    if (inWin(d.createdAt)) c.workers.dispatches += 1;
  }

  // ---- SQLite：消息、任务、Worker ----
  const db = openSqlite(path.join(botDir, "runtime.sqlite"));
  if (db) {
    quality.sqlite = true;
    try {
      const rootIds = new Set();
      for (const row of db.prepare("SELECT id FROM conversations WHERE owner_conversation_id IS NULL").all()) {
        rootIds.add(String(row.id));
      }
      const workerConvs = new Set();
      const answerIds = new Set();
      const questionIdsInWin = new Set();

      const stmt = db.prepare("SELECT id, conversation_id, record FROM entries ORDER BY conversation_id, id");
      let currentConv = null;
      let tracker = null;
      for (const row of stmt.iterate()) {
        const conv = String(row.conversation_id);
        if (conv !== currentConv) {
          currentConv = conv;
          tracker = new RunSourceTracker();
        }
        let rec;
        try {
          rec = JSON.parse(row.record);
        } catch {
          continue;
        }
        if (!rec || typeof rec !== "object") continue;
        const kind = rec.kind;
        const data = rec.data && typeof rec.data === "object" ? rec.data : {};
        const isRoot = rootIds.has(conv);

        if (kind === "sbot.answer" && typeof data.messageId === "string") answerIds.add(data.messageId);

        if (isRoot && kind === "sbot.user_message") {
          const from = data.from ?? "user";
          const time = data.time;
          if (from !== "user") {
            // 其他 Bot 来源与 wake 标记不计入用户消息
            if (inWin(time)) c.messages.userMessagesOtherSource += 1;
          } else if (typeof time !== "number") {
            c.messages.userMessagesMissingTime += 1;
          } else if (inWin(time)) {
            c.messages.userMessages += 1;
            const docQuote = data.docQuote && typeof data.docQuote === "object" ? data.docQuote : null;
            const notes = Array.isArray(data.messageNotes) ? data.messageNotes : null;
            const hasDocQuote = !!docQuote;
            const hasNotes = !!(notes && notes.length > 0);
            if (hasDocQuote) {
              c.messages.docQuoteMessages += 1;
              c.messages.annotationItems += Array.isArray(docQuote.items) ? docQuote.items.length : 0;
            }
            if (hasNotes) {
              c.messages.messageNoteMessages += 1;
              c.messages.annotationItems += notes.length;
            }
            if (hasDocQuote || hasNotes) c.messages.anyAnnotationMessages += 1;
            const single = data.quote && !Array.isArray(data.quote);
            const quotesLen = Array.isArray(data.quotes) ? data.quotes.length : 0;
            if (single) c.messages.singleQuoteMessages += 1;
            if (quotesLen >= 2) c.messages.multiQuoteMessages += 1;
            else if (quotesLen === 1) c.messages.singleViaQuotesMessages += 1;
            if (single || quotesLen > 0) c.messages.anyQuoteMessages += 1;
          }
        }

        if (isRoot && kind === "sbot.question") {
          const time = data.time;
          if (inWin(time)) {
            c.messages.questions += 1;
            if (typeof rec.id !== "undefined") questionIdsInWin.add(String(rec.id));
          }
        }

        if (isRoot && kind === "sbot.bot_message") {
          const hasPeer = !!data.peer && typeof data.peer === "object";
          const hasWake = typeof data.wake === "string" && data.wake !== "";
          if (hasPeer || hasWake) continue; // Bot 间记录，不面向用户
          const time = data.time;
          if (typeof time !== "number") {
            c.messages.botOutputMissingTime += 1;
            continue;
          }
          if (!inWin(time)) continue;
          c.messages.botOutputMessages += 1;
          if (Array.isArray(data.attachments) && data.attachments.length > 0) c.messages.botAttachmentMessages += 1;
          const document = data.document && typeof data.document === "object" && typeof data.document.markdown === "string" ? data.document : null;
          let blocks = 0;
          if (document) {
            c.messages.documentMessages += 1;
            blocks = countMermaid(document.markdown);
            c.messages.docChartBlocks += blocks;
          } else {
            blocks = countMermaid(typeof data.text === "string" ? data.text : "");
            c.messages.chatChartBlocks += blocks;
          }
          c.messages.chartBlocks += blocks;
          if (blocks > 0) c.messages.chartMessages += 1;
          continue;
        }

        if (!isRoot) continue;

        // 对话内 assistant：按 RunSourceTracker 判定是否纯 Bot 间轮次
        const peerOnly = tracker.observe(rec);
        if (kind !== "pi.assistant") continue;
        if (peerOnly) continue;
        const msg = Array.isArray(rec.model) && rec.model.length > 0 ? rec.model[0] : null;
        if (!msg) continue;
        const stopReason = msg.stopReason ?? "stop";
        if (stopReason === "error" || stopReason === "aborted") continue;
        const text = textOfContent(msg.content);
        const trimmed = text.trim();
        if (trimmed === "" || PLACEHOLDERS.has(trimmed)) continue;
        const time = typeof msg.timestamp === "number" ? msg.timestamp : undefined;
        if (time === undefined) {
          c.messages.botOutputMissingTime += 1;
          continue;
        }
        if (!inWin(time)) continue;
        if (stopReason === "toolUse") {
          c.messages.botInterimMessages += 1;
          continue;
        }
        c.messages.botOutputMessages += 1;
        const blocks = countMermaid(text);
        c.messages.chatChartBlocks += blocks;
        c.messages.chartBlocks += blocks;
        if (blocks > 0) c.messages.chartMessages += 1;
      }

      c.messages.answeredQuestions = [...questionIdsInWin].filter((id) => answerIds.has(id)).length;

      // Worker anchor 任务
      const taskStmt = db.prepare("SELECT conversation_id, record FROM tasks WHERE kind = 'sbot.worker.anchor'");
      for (const row of taskStmt.iterate()) {
        let rec;
        try {
          rec = JSON.parse(row.record);
        } catch {
          continue;
        }
        const startedAt = rec?.startedAt;
        const endedAt = rec?.endedAt;
        if (!inWin(startedAt)) continue;
        c.workers.anchorTasks += 1;
        workerConvs.add(String(row.conversation_id));
        const outcome = rec?.state?.outcome?.status;
        if (outcome === "completed") c.workers.anchorCompleted += 1;
        else if (outcome === "failed") c.workers.anchorFailed += 1;
        else if (outcome === "aborted") c.workers.anchorAborted += 1;
        else c.workers.anchorUnfinished += 1;
        if (Number.isFinite(startedAt) && Number.isFinite(endedAt) && endedAt >= startedAt) {
          c.workers.anchorDurationMs.push(endedAt - startedAt);
        }
      }

      // 周期内有模型请求的 Worker 会话（conversations 有 owner）也计入活跃 Worker
      const ownerRows = db.prepare("SELECT id FROM conversations WHERE owner_conversation_id IS NOT NULL").all();
      const ownedIds = new Set(ownerRows.map((r) => String(r.id)));
      for (const cid of requestsByConv.keys()) {
        if (ownedIds.has(String(cid))) workerConvs.add(String(cid));
      }
      c.workers.activeConversations = workerConvs.size;
    } finally {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }
  }

  // ---- matters.json：仅事项/交付物计数，不碰 events.source 载荷 ----
  const mattersFile = path.join(botDir, "matters.json");
  if (fs.existsSync(mattersFile)) {
    try {
      const state = JSON.parse(fs.readFileSync(mattersFile, "utf8"));
      quality.mattersFile = true;
      const matters = Array.isArray(state.matters) ? state.matters : [];
      for (const m of matters) {
        const created = Date.parse(m.createdAt);
        const updated = Date.parse(m.updatedAt);
        if (inWin(created)) c.matters.created += 1;
        if (m.status !== "active" && inWin(updated)) c.matters.closed += 1;
        if (m.status === "active") c.matters.activeSnapshot += 1;
        else if (m.status === "delivered") c.matters.deliveredSnapshot += 1;
        else if (m.status === "cancelled") c.matters.cancelledSnapshot += 1;
      }
      c.matters.deliverablesSnapshot = Array.isArray(state.deliverables) ? state.deliverables.length : 0;
      c.matters.eventsSnapshot = Array.isArray(state.events) ? state.events.length : 0;
    } catch {
      quality.mattersFile = false;
    }
  }

  return { counters: c, quality };
}

// ---------- 派生比率 ----------
const pct = (num, den) => (den > 0 ? +(num / den).toFixed(4) : null);
function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return Math.round(s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2);
}

function summarize(raw) {
  const { usage: u, turns: t, messages: m, workers: w, matters: mt } = raw;
  const settled = u.completedRequests + u.failedRequests + u.abortedRequests;
  const botMeasured = t.bot.measured;
  const workerMeasured = t.worker.measured;
  const allMeasured = botMeasured + workerMeasured;
  const allCompleted = t.bot.completed + t.worker.completed;
  const allNoReply = t.bot.noReply + t.worker.noReply;
  const allFailed = t.bot.failed + t.worker.failed + t.bot.aborted + t.worker.aborted;
  return {
    usage: {
      requests: u.requests,
      generationRequests: u.generationRequests,
      compactionRequests: u.compactionRequests,
      completedRequests: u.completedRequests,
      failedRequests: u.failedRequests,
      abortedRequests: u.abortedRequests,
      pendingRequests: u.pendingRequests,
      unknownUsageRequests: u.unknownUsageRequests,
      failedRequestRate: pct(u.failedRequests + u.abortedRequests, settled),
      retry: {
        turnsWithFailedRequest: u.retryTurnsWithFailedRequest,
        retriedTurns: u.retryTurnsRetried,
        recoveredTurns: u.retryTurnsRecovered,
        retryRate: pct(u.retryTurnsRetried, u.retryTurnsWithFailedRequest),
        recoveryRate: pct(u.retryTurnsRecovered, u.retryTurnsRetried),
        failedRequestsWithFollowup: u.failedRequestsWithFollowup,
      },
    },
    turns: {
      bot: {
        measured: botMeasured,
        completed: t.bot.completed,
        noReply: t.bot.noReply,
        noReplyRate: pct(t.bot.noReply, botMeasured),
        failed: t.bot.failed,
        aborted: t.bot.aborted,
        failedRate: pct(t.bot.failed + t.bot.aborted, botMeasured),
        unmeasured: t.bot.unmeasured,
        failureReasons: t.bot.failureReasons,
      },
      worker: {
        measured: workerMeasured,
        completed: t.worker.completed,
        noReply: t.worker.noReply,
        noReplyRate: pct(t.worker.noReply, workerMeasured),
        failed: t.worker.failed,
        aborted: t.worker.aborted,
        failedRate: pct(t.worker.failed + t.worker.aborted, workerMeasured),
        unmeasured: t.worker.unmeasured,
        failureReasons: t.worker.failureReasons,
      },
      overall: {
        measured: allMeasured,
        completed: allCompleted,
        noReply: allNoReply,
        noReplyRate: pct(allNoReply, allMeasured),
        failed: allFailed,
        failedRate: pct(allFailed, allMeasured),
      },
    },
    messages: {
      userMessages: m.userMessages,
      userMessagesOtherSource: m.userMessagesOtherSource,
      userMessagesMissingTime: m.userMessagesMissingTime,
      botOutputMessages: m.botOutputMessages,
      botInterimMessages: m.botInterimMessages,
      botOutputMissingTime: m.botOutputMissingTime,
      botAttachmentMessages: m.botAttachmentMessages,
      documentMessages: m.documentMessages,
      documentRate: pct(m.documentMessages, m.botOutputMessages),
      chart: {
        messagesWithChart: m.chartMessages,
        chartBlocks: m.chartBlocks,
        docChartBlocks: m.docChartBlocks,
        chatChartBlocks: m.chatChartBlocks,
        rate: pct(m.chartMessages, m.botOutputMessages),
      },
      annotations: {
        docQuoteMessages: m.docQuoteMessages,
        messageNoteMessages: m.messageNoteMessages,
        anyMessages: m.anyAnnotationMessages,
        items: m.annotationItems,
        rate: pct(m.anyAnnotationMessages, m.userMessages),
        docQuoteRate: pct(m.docQuoteMessages, m.userMessages),
        messageNoteRate: pct(m.messageNoteMessages, m.userMessages),
      },
      quotes: {
        singleQuoteMessages: m.singleQuoteMessages,
        singleViaQuotesMessages: m.singleViaQuotesMessages,
        multiQuoteMessages: m.multiQuoteMessages,
        anyQuoteMessages: m.anyQuoteMessages,
        multiQuoteRate: pct(m.multiQuoteMessages, m.userMessages),
        anyQuoteRate: pct(m.anyQuoteMessages, m.userMessages),
        multiShareOfQuotes: pct(m.multiQuoteMessages, m.anyQuoteMessages),
      },
      questions: {
        asked: m.questions,
        answered: m.answeredQuestions,
        answerRate: pct(m.answeredQuestions, m.questions),
      },
    },
    workers: {
      activeConversations: w.activeConversations,
      dispatches: w.dispatches,
      anchorTasks: w.anchorTasks,
      anchorCompleted: w.anchorCompleted,
      anchorFailed: w.anchorFailed,
      anchorAborted: w.anchorAborted,
      anchorUnfinished: w.anchorUnfinished,
      anchorFailureRate: pct(w.anchorFailed + w.anchorAborted, w.anchorTasks),
      anchorMedianMs: median(w.anchorDurationMs),
    },
    matters: {
      created: mt.created,
      closed: mt.closed,
      activeSnapshot: mt.activeSnapshot,
      deliveredSnapshot: mt.deliveredSnapshot,
      cancelledSnapshot: mt.cancelledSnapshot,
      deliverablesSnapshot: mt.deliverablesSnapshot,
      eventsSnapshot: mt.eventsSnapshot,
    },
  };
}

// ---------- 输出 ----------
function fmtPct(v) {
  return v === null || v === undefined ? "—" : `${(v * 100).toFixed(1)}%`;
}

function renderText(result) {
  const lines = [];
  lines.push(`使用观察统计  ${new Date(result.generatedAt).toLocaleString()}`);
  lines.push(`窗口: ${result.window.label}  [${new Date(result.window.start).toLocaleString()} ~ ${new Date(result.window.end).toLocaleString()})`);
  lines.push("");
  const rows = [...result.bots, { botId: "合计", ...result.totals }];
  const metrics = [
    ["模型请求数", (b) => b.usage.requests],
    ["请求失败率(含中止)", (b) => `${fmtPct(b.usage.failedRequestRate)} (${b.usage.failedRequests + b.usage.abortedRequests}/${b.usage.completedRequests + b.usage.failedRequests + b.usage.abortedRequests})`],
    ["失败重试率(轮次)", (b) => `${fmtPct(b.usage.retry.retryRate)} (${b.usage.retry.retriedTurns}/${b.usage.retry.turnsWithFailedRequest})`],
    ["Bot 轮次 无回复率", (b) => `${fmtPct(b.turns.bot.noReplyRate)} (${b.turns.bot.noReply}/${b.turns.bot.measured})`],
    ["Worker 轮次 无回复率", (b) => `${fmtPct(b.turns.worker.noReplyRate)} (${b.turns.worker.noReply}/${b.turns.worker.measured})`],
    ["轮次失败率(整体)", (b) => `${fmtPct(b.turns.overall.failedRate)} (${b.turns.overall.failed}/${b.turns.overall.measured})`],
    ["用户消息数", (b) => b.messages.userMessages],
    ["Bot 面向用户消息数", (b) => b.messages.botOutputMessages],
    ["文档消息率", (b) => `${fmtPct(b.messages.documentRate)} (${b.messages.documentMessages}/${b.messages.botOutputMessages})`],
    ["图表使用率", (b) => `${fmtPct(b.messages.chart.rate)} (${b.messages.chart.messagesWithChart} 条 / ${b.messages.chart.chartBlocks} 块)`],
    ["批注使用率", (b) => `${fmtPct(b.messages.annotations.rate)} (文档批注 ${b.messages.annotations.docQuoteMessages} / 消息批注 ${b.messages.annotations.messageNoteMessages})`],
    ["多引用使用率", (b) => `${fmtPct(b.messages.quotes.multiQuoteRate)} (${b.messages.quotes.multiQuoteMessages}/${b.messages.userMessages})`],
    ["引用消息占比", (b) => `${fmtPct(b.messages.quotes.anyQuoteRate)} (${b.messages.quotes.anyQuoteMessages})`],
    ["Worker 活跃会话", (b) => b.workers.activeConversations],
    ["Worker 派工(dispatch)", (b) => b.workers.dispatches],
    ["Worker anchor 任务", (b) => `${b.workers.anchorTasks} (完成 ${b.workers.anchorCompleted} / 失败+中止 ${b.workers.anchorFailed + b.workers.anchorAborted} / 未结算 ${b.workers.anchorUnfinished})`],
    ["事项 新建/关闭", (b) => `${b.matters.created}/${b.matters.closed}`],
  ];
  for (const [name, fn] of metrics) {
    const parts = [];
    for (const b of rows) {
      const label = b.botId === "合计" ? "合计" : b.botId.replace(/^bot_/, "");
      parts.push(`${label}=${fn(b)}`);
    }
    lines.push(`- ${name}: ${parts.join(" | ")}`);
  }
  lines.push("");
  lines.push(`数据质量: ${JSON.stringify(result.quality)}`);
  lines.push("口径与限制见 docs/观察指标口径.md");
  return lines.join("\n");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usageText());
    return;
  }
  const dataDir = resolveDataDir(args);
  const botsRoot = path.join(dataDir, "bots");
  if (!fs.existsSync(botsRoot)) throw new Error(`找不到 Bot 数据目录：${botsRoot}`);
  let botIds = args.bots;
  if (botIds.length === 0) {
    botIds = fs.readdirSync(botsRoot).filter((name) => {
      const dir = path.join(botsRoot, name);
      return fs.statSync(dir).isDirectory() && (fs.existsSync(path.join(dir, "runtime.sqlite")) || fs.existsSync(path.join(dir, "usage.jsonl")));
    });
  }
  const win = resolveWindow(args);
  const totalsRaw = emptyCounters();
  const bots = [];
  const quality = {};
  for (const botId of botIds.sort()) {
    const dir = path.join(botsRoot, botId);
    if (!fs.existsSync(dir)) {
      quality[botId] = { missing: true };
      continue;
    }
    const { counters, quality: q } = observeBot(dir, win);
    addCounters(totalsRaw, counters);
    quality[botId] = q;
    bots.push({ botId, ...summarize(counters) });
  }
  const result = {
    generatedAt: new Date().toISOString(),
    window: { label: win.label, start: win.start.toISOString(), end: win.end.toISOString() },
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    bots,
    totals: summarize(totalsRaw),
    quality,
  };
  const output = args.json ? JSON.stringify(result, null, 2) : renderText(result);
  if (args.out) {
    fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
    fs.writeFileSync(args.out, output, "utf8");
  }
  console.log(output);
}

main();
