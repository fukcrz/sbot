/**
 * 主会话上下文压缩的业务侧：状态与执行入口（与面板共用 runtime 的同一套压缩任务），
 * 以及压缩后首个请求附带的恢复卡（从持久事实取活跃 Worker/未答问题/待交付结果）。
 * 压缩不再挑选、存储或展示长期记忆候选；长期记忆只由 Bot 用 memory_* 工具或用户明确要求时写入。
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

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function createCompaction(core: Core) {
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
  };
}
