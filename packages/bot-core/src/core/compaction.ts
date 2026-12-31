/**
 * 主会话上下文压缩的业务侧：状态与执行入口（与面板共用 runtime 的同一套压缩任务），
 * 以及压缩后首个请求附带的恢复卡（从持久事实取事项/待决定/未答问题/活跃 Worker）。
 * 压缩不再挑选、存储或展示长期记忆候选；长期记忆只由 Bot 用 memory 工具或用户明确要求时写入。
 */
import {
  AnswerEntry,
  QuestionEntry,
  entryData,
} from "@sbot/runtime";
import type {
  CompactionOperationView,
  CompactionSource,
  CompactionStatusView,
} from "@sbot/protocol";
import { errMessage, logJson } from "../util.ts";
import type { Core } from "./types.ts";

/** 恢复卡总长上限：短快照，不是摘要替代品 */
const RECOVERY_CARD_MAX_CHARS = 1000;
/** 快照里最多列出的未答提问数（最近 5 个） */
const MAX_OPEN_QUESTIONS = 5;
/** 原始记录分页大小（runtime 单页上限 100） */
const ENTRY_PAGE = 100;

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * 按节分配字数预算：整条放得下的节按原长占用，剩下的字数在放不下的节之间均分后截断。
 * 超预算时每一类都保留（不静默丢掉靠后的类别，也不让靠前的类别吃掉全部预算）。
 */
function fitSections(sections: readonly string[], budget: number): string[] {
  if (sections.length === 0) return [];
  const limits: number[] = new Array(sections.length).fill(-1);
  let remaining = budget;
  let pending = sections.length;
  let changed = true;
  while (changed && pending > 0) {
    changed = false;
    const share = Math.max(0, Math.floor(remaining / pending));
    for (let index = 0; index < sections.length; index += 1) {
      if (limits[index] >= 0 || sections[index].length > share) continue;
      limits[index] = sections[index].length;
      remaining -= sections[index].length;
      pending -= 1;
      changed = true;
    }
  }
  if (pending > 0) {
    const share = Math.max(0, Math.floor(remaining / pending));
    for (let index = 0; index < sections.length; index += 1) {
      if (limits[index] < 0) limits[index] = share;
    }
  }
  return sections.map((line, index) =>
    line.length <= limits[index] ? line : truncate(line, Math.max(0, limits[index] - 1)),
  );
}

export function createCompaction(core: Core) {
  /**
   * 未回答且未超时提醒的结构化提问（只读原始记录）。
   * 自新到旧分页扫描：倒序下回答总在其提问之后写入、阅读时先出现，遇到提问时它是否已有答复已可判定，
   * 因此凑够最近 5 个即可停；不受「前 5 页 = 500 条原始记录」上限影响，也不会常态读完整个历史，
   * 只有确实不足 5 个未答提问时才继续往更早的记录扫。
   */
  const openQuestions = async (botId: string): Promise<Array<{ id: string; question: string }>> => {
    const runtime = core.runtimeOf(botId);
    const rootId = runtime.rootConversationId;
    const answered = new Set<string>();
    const open: Array<{ id: string; question: string }> = [];
    let cursor: string | undefined;
    do {
      const result = await runtime.readSessionEntries(rootId, {
        limit: ENTRY_PAGE,
        order: "descending",
        kinds: [QuestionEntry.kind, AnswerEntry.kind],
        ...(cursor ? { cursor } : {}),
      });
      for (const entry of result.items) {
        if (entry.kind === AnswerEntry.kind) {
          const id = entryData<{ messageId?: string }>(entry)?.messageId;
          if (id) answered.add(id);
          continue;
        }
        const id = String(entry.id);
        const question = entryData<{ question?: string }>(entry)?.question;
        if (!question || answered.has(id)) continue;
        open.push({ id, question });
        // 倒序下先见到的就是最近的；够 5 个即停，后面的提问只会更旧
        if (open.length >= MAX_OPEN_QUESTIONS) return open.reverse();
      }
      cursor = result.next;
    } while (cursor);
    return open.reverse();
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

    /**
     * 压缩后首个模型请求附带的短状态快照：从持久记录取事项、待决定、未答问题与活跃 Worker。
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
      sections.push(...evidence);

      const questions = await openQuestions(botId);
      if (questions.length > 0) {
        sections.push(`未答问题：${questions.map((item) => `${item.id}「${truncate(item.question, 40)}」`).join("；")}`);
      }
      try {
        const workers = (await core.runtimeOf(botId).listWorkers()).filter((item) => item.status === "running" || item.status === "sleeping" || item.status === "waiting_reply");
        if (workers.length > 0) {
          const text = workers
            .map((item) => `${item.conversationId}「${truncate(item.title, 24)}」${item.status === "sleeping" || item.status === "waiting_reply" ? "等你答复" : "运行中"}`)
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
      // 每条前的「- 」占 2 字，预算按节分配；超预算时逐节截断而不是从尾部整段切，避免未答问题等靠后类别被无声吞掉
      const budget = RECOVERY_CARD_MAX_CHARS - header.length - 1 - sections.length * 2;
      const fitted = fitSections(sections, Math.max(0, budget));
      const body = `${header}\n${fitted.map((line) => `- ${line}`).join("\n")}`;
      return body.length > RECOVERY_CARD_MAX_CHARS ? `${body.slice(0, RECOVERY_CARD_MAX_CHARS - 1)}…` : body;
    },
  };
}
