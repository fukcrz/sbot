/**
 * 主会话压缩的任务钩子（只装在 Bot 主会话的 sbot-bot 扩展里，Worker 会话不加载）：
 * - CompactionTask.beforeCompact：选取旧段后、摘要前，整理长期记忆候选（只记私有候选，不改 memory/，不阻塞压缩）。
 * - GenerationTask.beforeRequest：新摘要头首次实际生成时附一次短状态快照，承接事项/待答问题/活跃 Worker/待交付结果。
 * 两者失败都不影响内置压缩或正常生成。
 */
import {
  CompactionTask,
  GenerationTask,
  hook,
  type EntryRecord,
  type HookApi,
  type HookRegistration,
} from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import type { CoreHost } from "./host.ts";
import { logJson, errMessage } from "./util.ts";

/** pi-durable 1.10.0 内置 kind 字面量（与 runtime/src/kinds.ts 同源） */
const COMPACTION_ENTRY_KIND = "pi.compaction";
const ASSISTANT_ENTRY_KIND = "pi.assistant";
/** 摘要消息以该标记包在 user 角色消息里；按实际生效的头与 entry 判定是否已服务过 */
const SUMMARY_MARKER = "<summary>";
const SCAN_ENTRIES = 120;

function messageText(message: Message): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) => (block && typeof block === "object" && (block as { type?: string }).type === "text" ? [String((block as { text?: unknown }).text ?? "")] : []))
    .join("\n");
}

/** 该摘要头之后是否已有成功的模型响应（失败/中止的 assistant 不算，允许重建快照） */
function servedAfterHead(entries: readonly EntryRecord[], compactionId: number): boolean {
  for (const entry of entries) {
    if (entry.kind !== ASSISTANT_ENTRY_KIND || Number(entry.id) <= compactionId) continue;
    const first = Array.isArray(entry.model) && entry.model.length > 0 ? (entry.model[0] as { stopReason?: string }) : undefined;
    const reason = first?.stopReason ?? "stop";
    if (reason !== "error" && reason !== "aborted") return true;
  }
  return false;
}

function summaryMessageIndex(messages: readonly Message[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role !== "user") continue;
    if (messageText(message).includes(SUMMARY_MARKER)) return index;
  }
  return -1;
}

function appendCard(message: Message, card: string): Message {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return { ...message, content: `${content}\n\n${card}` } as Message;
  if (Array.isArray(content)) {
    return { ...message, content: [...content, { type: "text", text: `\n${card}` }] } as Message;
  }
  return message;
}

export function createCompactionHooks(host: CoreHost, botId: string): HookRegistration[] {
  const injectRecoveryCard = async (
    request: { readonly messages: readonly Message[] },
    api: HookApi,
    context: Context,
  ): Promise<{ readonly messages: readonly Message[] } | undefined> => {
    try {
      const page = await api.entries({ order: "descending" }, SCAN_ENTRIES, undefined, context);
      const items = page.items;
      const compaction = items.find((entry) => entry.kind === COMPACTION_ENTRY_KIND);
      if (!compaction) return undefined;
      if (servedAfterHead(items, Number(compaction.id))) return undefined;
      const index = summaryMessageIndex(request.messages);
      if (index < 0) return undefined;
      const card = await host.buildCompactionRecoveryCard(botId);
      if (!card) return undefined;
      const messages = [...request.messages];
      messages[index] = appendCard(messages[index], card);
      return { messages };
    } catch (error) {
      logJson("warn", "bot.compaction_recovery_card_failed", { botId, error: errMessage(error) });
      return undefined;
    }
  };

  return [
    hook(CompactionTask, {
      beforeCompact: async (compaction, api, context) => {
        try {
          const page = await api.entries({ order: "descending" }, SCAN_ENTRIES, undefined, context);
          await host.collectCompactionMemoryCandidates(botId, {
            reason: compaction.reason,
            entries: compaction.entries,
            recent: page.items,
          });
        } catch (error) {
          logJson("warn", "bot.compaction_candidates_hook_failed", { botId, error: errMessage(error) });
        }
        // 不提供 summary、不拒绝：摘要模板、模型选择与重试都沿用内置压缩任务
        return undefined;
      },
    }),
    hook(GenerationTask, {
      beforeRequest: (request, api, context) => injectRecoveryCard(request, api, context),
    }),
  ];
}
