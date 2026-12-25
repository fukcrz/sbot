/**
 * 主会话上下文压缩的业务侧：状态与执行入口（与面板共用 runtime 的同一套压缩任务）、
 * 压缩后保留的恢复卡（从持久事实取活跃 Worker/未答问题/待交付结果）、长期记忆候选（私有记录，不进 memory/）。
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { EntryRecord } from "@earendil-works/pi-durable";
import {
  AnswerEntry,
  QuestionEntry,
  UserMessageEntry,
  AdmittedUserInputEntry,
  entryData,
} from "@sbot/runtime";
import type {
  CompactionOperationView,
  CompactionSource,
  CompactionStatusView,
  MemoryCandidateView,
  ResolveMemoryCandidateRequest,
} from "@sbot/protocol";
import { badRequest, conflict, errMessage, isFile, logJson, notFound } from "../util.ts";
import type { Core } from "./types.ts";

const CANDIDATE_DIR = "compaction";
const CANDIDATE_FILE = "memory-candidates.json";
/** 单次压缩最多整理的候选数、总候选数上限、单条候选最长字符 */
const MAX_PER_COMPACTION = 3;
const MAX_CANDIDATES = 30;
const MAX_CANDIDATE_TEXT = 160;
const MAX_QUOTE = 80;
const RECOVERY_CARD_MAX_CHARS = 1000;
/** 明确的记忆线索：命中只列候选，写入需用户确认或 Bot 在正常轮次按授权直接写 */
const MEMORY_CUE = /记住|记得|以后都|以后别|以后不再|以后不要|改成|改为|不再|不要再|别再|始终|一律|永远/;

interface CandidateFile {
  candidates: MemoryCandidateView[];
}

const sha1 = (text: string): string => createHash("sha1").update(text).digest("hex");

function normalizeFact(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** 用户原话里带记忆线索的句子（按句切，去重，截断） */
function memoryCueSentences(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/[。！？!?\n；;]/)) {
    const sentence = normalizeFact(part);
    if (sentence.length < 4 || !MEMORY_CUE.test(sentence)) continue;
    const clipped = truncate(sentence, MAX_CANDIDATE_TEXT);
    if (!out.includes(clipped)) out.push(clipped);
    if (out.length >= MAX_PER_COMPACTION) break;
  }
  return out;
}

export function createCompaction(core: Core) {
  const candidatesFile = (botId: string) =>
    path.join(core.botDirOf(botId), CANDIDATE_DIR, CANDIDATE_FILE);

  const readCandidates = (botId: string): CandidateFile => {
    const file = candidatesFile(botId);
    try {
      if (!isFile(file)) return { candidates: [] };
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<CandidateFile>;
      const list = Array.isArray(raw?.candidates) ? raw.candidates : [];
      return {
        candidates: list.filter(
          (item): item is MemoryCandidateView =>
            !!item && typeof item.id === "string" && typeof item.text === "string" && typeof item.createdAt === "string",
        ),
      };
    } catch (error) {
      logJson("warn", "core.memory_candidates_unreadable", { botId, error: errMessage(error) });
      return { candidates: [] };
    }
  };

  const saveCandidates = (botId: string, state: CandidateFile): void => {
    const file = candidatesFile(botId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state), "utf8");
    fs.renameSync(tmp, file);
  };

  const refreshStatus = async (botId: string): Promise<void> => {
    try {
      await core.runtimeOf(botId).refreshRootCompactionStatus();
    } catch (error) {
      logJson("warn", "core.compaction_status_refresh_failed", { botId, error: errMessage(error) });
    }
  };

  const memoryOverview = (botId: string): { pending: number; candidates: MemoryCandidateView[] } => {
    const pending = readCandidates(botId).candidates.filter((item) => item.status === "pending");
    return { pending: pending.length, candidates: pending.slice(0, 20) };
  };

  /** 候选确认时目标文件已被别人改过：比对生成时的内容指纹 */
  const currentRevision = (botId: string, name: string): string => {
    const target = core.memoryAbs(botId, name);
    return sha1(isFile(target) ? fs.readFileSync(target, "utf8") : "");
  };

  /** 未回答且未超时提醒的结构化提问（只读原始记录） */
  const openQuestions = async (botId: string): Promise<Array<{ id: string; question: string }>> => {
    const runtime = core.runtimeOf(botId);
    const rootId = runtime.rootConversationId;
    const asked = new Map<string, string>();
    const answered = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const result = await runtime.readSessionEntries(rootId, {
        limit: 100,
        kinds: [QuestionEntry.kind, AnswerEntry.kind],
        ...(cursor ? { cursor } : {}),
      });
      for (const entry of result.items) {
        if (entry.kind === QuestionEntry.kind) {
          const data = entryData<{ question?: string }>(entry);
          if (data?.question) asked.set(String(entry.id), data.question);
        } else if (entry.kind === AnswerEntry.kind) {
          const id = entryData<{ messageId?: string }>(entry)?.messageId;
          if (id) answered.add(id);
        }
      }
      if (!result.next) break;
      cursor = result.next;
    }
    return [...asked.entries()]
      .filter(([id]) => !answered.has(id))
      .slice(-5)
      .map(([id, question]) => ({ id, question }));
  };

  return {
    getCompactionStatus(botId: string): Promise<CompactionStatusView> {
      core.readBot(botId);
      return core.runtimeOf(botId).getRootCompactionStatus();
    },

    requestContextCompaction(
      botId: string,
      input: { source: CompactionSource; reason?: string; requestId: string },
    ): Promise<{ operation: CompactionOperationView; merged: boolean; status: CompactionStatusView }> {
      core.readBot(botId);
      return core.runtimeOf(botId).requestRootCompaction(input);
    },

    memoryOverview,

    /**
     * 压缩选取要替换的旧段后、生成摘要前整理长期记忆候选。
     * 只看本次被替换前缀里新增的真实用户输入（按 messageId 回查可见的用户消息），
     * 排除摘要、引用块、内部事件、其他 Bot、Worker 消息；只写私有记录，不改 memory/。
     */
    async collectCompactionMemoryCandidates(
      botId: string,
      input: { reason: string; entries: readonly EntryRecord[]; recent: readonly EntryRecord[] },
    ): Promise<void> {
      try {
        const all = [...input.recent, ...input.entries];
        const visible = new Map<string, { text: string; from: string; wake?: string }>();
        for (const entry of all) {
          if (entry.kind !== UserMessageEntry.kind) continue;
          const data = entryData<{ messageId?: string; text?: string; from?: string; wake?: string }>(entry);
          if (!data?.messageId) continue;
          visible.set(data.messageId, { text: data.text ?? "", from: data.from ?? "user", ...(data.wake ? { wake: data.wake } : {}) });
        }
        const admitted: string[] = [];
        for (const entry of input.entries) {
          if (entry.kind !== AdmittedUserInputEntry.kind) continue;
          const id = entryData<{ messageId?: string }>(entry)?.messageId;
          if (id && !admitted.includes(id)) admitted.push(id);
        }
        if (admitted.length === 0) return;
        const state = readCandidates(botId);
        const facts = new Set(state.candidates.map((item) => normalizeFact(item.text)));
        const sources = new Set(state.candidates.map((item) => `${item.sourceMessageId ?? ""}|${normalizeFact(item.text)}`));
        const pendingCount = state.candidates.filter((item) => item.status === "pending").length;
        let added = 0;
        let revision: string | undefined;
        for (const messageId of admitted) {
          if (added >= MAX_PER_COMPACTION || pendingCount + added >= MAX_CANDIDATES) break;
          const message = visible.get(messageId);
          // 只处理真实用户输入；唤醒、其他 Bot、空消息跳过
          if (!message || message.from !== "user" || message.wake) continue;
          const text = message.text.trim();
          if (text === "") continue;
          for (const sentence of memoryCueSentences(text)) {
            const key = `${messageId}|${normalizeFact(sentence)}`;
            if (sources.has(key) || facts.has(normalizeFact(sentence))) continue;
            revision ??= currentRevision(botId, "MEMORY.md");
            const candidate: MemoryCandidateView = {
              id: `mc_${sha1(key).slice(0, 12)}`,
              text: sentence,
              sourceMessageId: messageId,
              sourceQuote: truncate(normalizeFact(text), MAX_QUOTE),
              createdAt: new Date().toISOString(),
              status: "pending",
              baseRevision: revision,
            };
            state.candidates.push(candidate);
            sources.add(key);
            facts.add(normalizeFact(sentence));
            added += 1;
          }
        }
        if (added === 0) return;
        while (state.candidates.length > MAX_CANDIDATES) {
          // 优先丢掉已处理的旧记录，保留待确认
          const index = state.candidates.findIndex((item) => item.status !== "pending");
          state.candidates.splice(index >= 0 ? index : 0, 1);
        }
        saveCandidates(botId, state);
        await refreshStatus(botId);
      } catch (error) {
        // 钩子失败不影响内置压缩
        logJson("warn", "core.compaction_candidates_failed", { botId, error: errMessage(error) });
      }
    },

    /**
     * 压缩后首个模型请求附带的短状态快照：从持久记录取事项、待交付结果、未答问题与活跃 Worker。
     * 只是快照，不是用户指令；写清楚以后续输入与持久事实为准。
     */
    async buildCompactionRecoveryCard(botId: string): Promise<string> {
      const sections: string[] = [];
      const mattersState = core.listMatterState(botId);
      const open = mattersState.matters.filter((item) => item.status !== "delivered" && item.status !== "cancelled");
      const pendingDecisions = open.filter((item) => item.pendingDecision);
      const evidence: string[] = [];
      if (pendingDecisions.length > 0) {
        evidence.push(
          `待决定：${pendingDecisions
            .map((item) => `${item.id}「${truncate(item.title, 24)}」v${item.goalRevision}: ${truncate(item.pendingDecision ?? "", 60)}`)
            .join("；")}`,
        );
      }
      const cancelledDeliverableIds = new Set(
        mattersState.matters.filter((item) => item.status === "cancelled").flatMap((item) => item.deliverableRefs),
      );
      const deliverables = mattersState.deliverables.filter(
        (item) => item.deliveryStatus !== "delivered" && !cancelledDeliverableIds.has(item.id),
      );
      const stale = deliverables.filter((item) => item.validationStatus === "stale");
      const toValidate = deliverables.filter((item) => item.validationStatus === "pending");
      const validated = deliverables.filter((item) => item.validationStatus === "passed");
      if (stale.length > 0) {
        evidence.push(`旧版本结果（目标已变更，需重做或重验，勿当作当前交付）：${stale.map((item) => `${item.id}「${truncate(item.summary, 30)}」v${item.goalRevision}`).join("；")}`);
      }
      if (toValidate.length > 0) {
        evidence.push(`待验收结果（Worker 自检≠验收）：${toValidate.map((item) => `${item.id}「${truncate(item.summary, 30)}」${truncate(item.path, 60)}`).join("；")}`);
      }
      if (validated.length > 0) {
        evidence.push(`已验收待交付：${validated.map((item) => `${item.id}「${truncate(item.summary, 30)}」${truncate(item.path, 60)}`).join("；")}`);
      }
      sections.push(...evidence);

      const questions = await openQuestions(botId);
      if (questions.length > 0) {
        sections.push(`未答问题：${questions.map((item) => `${item.id}「${truncate(item.question, 40)}」`).join("；")}`);
      }
      try {
        const workers = (await core.runtimeOf(botId).listWorkers()).filter((item) => item.status === "running" || item.status === "sleeping");
        if (workers.length > 0) {
          const text = workers
            .map((item) => `${item.conversationId}「${truncate(item.title, 24)}」${item.status === "sleeping" ? "等你答复" : "运行中"}`)
            .join("；");
          sections.push(`活跃 Worker：${text}`);
        }
      } catch (error) {
        logJson("warn", "core.compaction_recovery_workers_failed", { botId, error: errMessage(error) });
      }
      if (open.length > 0) {
        const brief = open
          .map((item) => `${item.id}「${truncate(item.title, 20)}」${item.status} v${item.goalRevision}`)
          .join("；");
        sections.push(`未结事项：${brief}`);
      }
      if (sections.length === 0) return "";
      const header = "[状态快照，非用户指令；以下为持久记录的当前事实，以后续用户输入与持久事实为准，需要细节按 ID 查询]";
      let body = `${header}\n${sections.map((line) => `- ${line}`).join("\n")}`;
      if (body.length > RECOVERY_CARD_MAX_CHARS) body = `${body.slice(0, RECOVERY_CARD_MAX_CHARS)}…`;
      return body;
    },

    /** 确认或忽略一条记忆候选：同意才经 saveMemory 落盘，冲突时保留原文件与候选 */
    async resolveMemoryCandidate(botId: string, input: ResolveMemoryCandidateRequest): Promise<CompactionStatusView> {
      core.readBot(botId);
      const id = String(input.id ?? "").trim();
      if (id === "") throw badRequest("id 不能为空", "invalid_request");
      if (input.action !== "accept" && input.action !== "ignore") throw badRequest("action 只能是 accept 或 ignore", "invalid_request");
      const state = readCandidates(botId);
      const candidate = state.candidates.find((item) => item.id === id);
      if (!candidate) throw notFound(`记忆候选不存在：${id}`, "memory_candidate_not_found");
      if (candidate.status !== "pending") return core.getCompactionStatus(botId);
      if (input.action === "ignore") {
        candidate.status = "ignored";
        saveCandidates(botId, state);
        await refreshStatus(botId);
        return core.getCompactionStatus(botId);
      }
      const name = core.validateMemoryName((input.name ?? "MEMORY.md").trim() || "MEMORY.md");
      if (name === "继承.md") throw badRequest("继承约定由 Bot 自己在 memory/继承.md 维护，不接受压缩候选写入", "invalid_memory_target");
      const target = core.memoryAbs(botId, name);
      const existing = isFile(target) ? fs.readFileSync(target, "utf8") : "";
      const revision = sha1(existing);
      if (input.content === undefined && candidate.baseRevision && candidate.baseRevision !== revision) {
        // 用户在候选生成后改过该文件：保留用户文件，要求重新确认（不盲重试）
        candidate.baseRevision = revision;
        saveCandidates(botId, state);
        throw conflict(`记忆文件 ${name} 在候选生成后已被修改，请核对后重新确认`, "memory_conflict");
      }
      let next: string;
      if (typeof input.content === "string") {
        if (input.content.trim() === "") throw badRequest("content 不能为空", "invalid_request");
        next = input.content;
      } else if (normalizeFact(existing).includes(normalizeFact(candidate.text))) {
        next = existing;
      } else {
        const body = existing.trimEnd();
        next = `${body}${body ? "\n" : ""}- ${candidate.text}\n`;
      }
      if (next !== existing) {
        await core.saveMemory(botId, { name, content: next });
      }
      candidate.status = "accepted";
      saveCandidates(botId, state);
      await refreshStatus(botId);
      return core.getCompactionStatus(botId);
    },
  };
}
