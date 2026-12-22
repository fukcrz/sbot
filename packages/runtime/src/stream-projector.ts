/**
 * 会话视图 → 用户可见消息投影与实时事件（message.append / delta / done / answered）。
 * 持有 entry 去重、提问回答表、流式占位与失败提示去重状态。
 */
import type { ConversationView, EntryRecord, LiveState } from "@earendil-works/pi-durable";
import { ENTRY_KIND, LIVE_DOC_KEY } from "./kinds.ts";
import {
  AnswerEntry,
  ExpiredEntry,
  QuestionEntry,
  RunSourceTracker,
  UserMessageEntry,
  entryData,
  extractAssistantText,
  isUserReplyEntry,
  projectEntry,
} from "./entries.ts";
import { redact, type Logger } from "./log.ts";
import type { OpenBotRuntimeOptions, RuntimeEvent } from "./types.ts";

const iso = (ms?: number) => new Date(ms ?? Date.now()).toISOString();

function failureText(reason: string, detail?: string): string {
  const labels: Record<string, string> = {
    model_error: "模型请求失败",
    no_model: "没有可用的模型（未配置模型、模型不存在或凭据不可用）",
    interrupted: "模型请求被中断",
    restart_limit: "任务连续中断达到上限",
    faulted: "运行任务发生内部错误",
    orphaned: "运行任务无法恢复",
    reset: "上下文已重置",
    nothing_to_answer: "没有可回答的内容",
    turn_limit: "达到工具轮次上限",
  };
  const label = labels[reason] ?? reason;
  return `Bot 运行失败：${label}${detail ? `（${redact(String(detail))}）` : ""}`;
}

export interface StreamProjectorHost {
  botId: string;
  logger: Logger;
  emit(event: RuntimeEvent): void;
  /** 是否已进入 close：关闭后不再投影流式增量 */
  isClosing(): boolean;
  /** Bot 主会话 id；未打开时为 null */
  rootId(): string | null;
  /** handleView 处理完条目后同步实时 run 状态：更新 busy 并刷新 bot.status */
  onLiveState(runBusy: boolean): void;
  /** 一轮视图处理完毕（空闲时用于调度待删 Worker 清理） */
  onViewHandled(initial: boolean, busy: boolean): void;
  /** 当前 run 的输入是否全部来自其他 Bot（用于抑制流式占位） */
  runInputsPeerOnly(inputs: readonly string[]): boolean;
  /** 追加一条无 model 的系统状态消息（run 失败时） */
  appendSystemStatus(text: string): Promise<{ messageId: string }>;
  onRunFailure?: OpenBotRuntimeOptions["onRunFailure"];
}

export class StreamProjector {
  private knownEntries = new Set<string>();
  private answers = new Map<string, string>();
  private expired = new Set<string>();
  /** 尚未得到回答的提问 id（按出现顺序） */
  private pendingQuestions: string[] = [];
  private sources = new RunSourceTracker();
  private livePeerOnly = false;
  private streaming: { pendingId: string; text: string } | null = null;
  private lastRunFailureKey: string | null = null;
  private initialSyncDone = false;
  private serial: Promise<void> = Promise.resolve();

  constructor(private readonly host: StreamProjectorHost) {}

  /** 重新打开 Harness 后重置投影状态（answers 保留） */
  reset(): void {
    this.initialSyncDone = false;
    this.knownEntries.clear();
    this.pendingQuestions = [];
    this.expired.clear();
    this.sources.reset();
    this.livePeerOnly = false;
    this.streaming = null;
    this.lastRunFailureKey = null;
  }

  async handleCall(view: ConversationView): Promise<void> {
    const initial = !this.initialSyncDone;
    this.initialSyncDone = true;
    await this.handleView(view, initial);
  }

  private async handleView(view: ConversationView, initial: boolean): Promise<void> {
    const newEntries = view.entries
      .filter((e) => !this.knownEntries.has(String(e.id)))
      .sort((a, b) => Number(a.id) - Number(b.id));
    for (const entry of newEntries) {
      this.knownEntries.add(String(entry.id));
      this.handleEntry(entry, initial);
    }

    const live = view.docs[LIVE_DOC_KEY] as LiveState | undefined;
    const busy = !!live?.run;
    this.livePeerOnly =
      busy && live?.run ? this.host.runInputsPeerOnly(live.run.inputs.map((id) => String(id))) : false;
    this.host.onLiveState(busy);

    if (!initial) this.updateStreamingFromLive(live);
    // 运行结束却没有对应 assistant entry 承接占位（例如失败/中止无最终文本）：清掉流式占位
    if (!initial && !live?.run && !live?.generation && this.streaming) {
      const stream = this.streaming;
      this.streaming = null;
      this.emitStreamCleared(stream.pendingId);
    }
    this.handleRunFailure(live, initial);
    this.host.onViewHandled(initial, busy);
  }

  /** 清除流式占位气泡：发一条空文本的 message.done，让客户端替换掉占位 */
  private emitStreamCleared(pendingId: string): void {
    this.host.emit({
      type: "message.done",
      botId: this.host.botId,
      messageId: pendingId,
      message: { id: pendingId, time: iso(), role: "bot", kind: "message", text: "", streaming: false },
    });
  }

  /** 模型流式文本增量（models.streamSimple 包装层透传）：只投影 Bot 主会话。 */
  private peerOnlyRun(): boolean {
    return this.livePeerOnly || this.sources.peerOnly();
  }

  handleModelTextDelta(conversationId: string, delta: string): void {
    if (this.host.isClosing() || !delta) return;
    const rootId = this.host.rootId();
    if (!rootId || conversationId !== rootId) return;
    // 仅由其他 Bot 消息（含其 Worker 汇报）触发的轮次不创建用户可见流式气泡
    if (this.peerOnlyRun()) return;
    if (!this.streaming) {
      const pendingId = `stream:${rootId}`;
      this.streaming = { pendingId, text: "" };
      this.host.emit({
        type: "message.append",
        botId: this.host.botId,
        message: { id: pendingId, time: iso(), role: "bot", kind: "message", text: "", streaming: true },
      });
    }
    this.streaming.text += delta;
    this.host.emit({ type: "message.delta", botId: this.host.botId, messageId: this.streaming.pendingId, delta });
  }

  private handleEntry(entry: EntryRecord, initial: boolean): void {
    const peerOnly = this.sources.observe(entry);
    if (entry.kind === AnswerEntry.kind) {
      const data = entryData<{ messageId?: string; choice?: string }>(entry);
      if (data?.messageId && typeof data.choice === "string") {
        this.answers.set(data.messageId, data.choice);
        this.pendingQuestions = this.pendingQuestions.filter((id) => id !== data.messageId);
        if (!initial) {
          this.host.emit({
            type: "message.answered",
            botId: this.host.botId,
            messageId: data.messageId,
            choice: data.choice,
          });
        }
      }
      return;
    }
    if (entry.kind === ExpiredEntry.kind) {
      const data = entryData<{ messageId?: string }>(entry);
      if (data?.messageId) {
        this.expired.add(data.messageId);
        this.pendingQuestions = this.pendingQuestions.filter((id) => id !== data.messageId);
        if (!initial) {
          this.host.emit({ type: "message.expired", botId: this.host.botId, messageId: data.messageId });
        }
      }
      return;
    }
    // 用户直接发出的文字消息视为对之前待回答提问的回复
    if (this.pendingQuestions.length > 0 && isUserReplyEntry(entry)) {
      const ids = this.pendingQuestions;
      this.pendingQuestions = [];
      for (const id of ids) {
        if (this.answers.has(id)) continue;
        this.answers.set(id, "");
        if (!initial) {
          this.host.emit({ type: "message.answered", botId: this.host.botId, messageId: id, choice: "" });
        }
      }
    }
    if (entry.kind === QuestionEntry.kind) {
      const id = String(entry.id);
      if (!this.answers.has(id) && !this.expired.has(id)) this.pendingQuestions.push(id);
    }

    if (entry.kind === ENTRY_KIND.assistant) {
      const projected = projectEntry(entry, this.answers, { suppressAssistant: peerOnly, expired: this.expired });
      const stream = this.streaming;
      this.streaming = null;
      if (projected) {
        if (stream) {
          if (!initial) {
            // 流式增量可能早于/少于最终 entry 文本：补齐剩余后缀，保证拼接 == 最终文本
            if (projected.text.startsWith(stream.text)) {
              const rest = projected.text.slice(stream.text.length);
              if (rest) {
                stream.text = projected.text;
                this.host.emit({
                  type: "message.delta",
                  botId: this.host.botId,
                  messageId: stream.pendingId,
                  delta: rest,
                });
              }
            }
            // 最终文本挂到真实 entry id 上；占位 id 在 messageId 里告知客户端替换掉
            // （占位 id 每个会话固定，若继续复用会在下一轮 append 时覆盖上一条回复）
            this.host.emit({
              type: "message.done",
              botId: this.host.botId,
              messageId: stream.pendingId,
              message: { ...projected, streaming: false },
            });
          }
        } else if (!initial) {
          this.host.emit({ type: "message.append", botId: this.host.botId, message: projected });
          this.host.emit({ type: "message.done", botId: this.host.botId, messageId: projected.id, message: projected });
        }
      } else if (stream && !initial) {
        // 流式片段最终不是用户可见消息（工具调用中间文本 / 失败 / 中止）：清掉流式气泡
        this.emitStreamCleared(stream.pendingId);
      }
      return;
    }

    const projected = projectEntry(entry, this.answers, { expired: this.expired });
    if (!projected) return;
    if (!initial) this.host.emit({ type: "message.append", botId: this.host.botId, message: projected });
  }

  private updateStreamingFromLive(live: LiveState | undefined): void {
    if (this.peerOnlyRun()) return;
    const partial = extractAssistantText(live?.generation?.message);
    if (!partial) return;
    if (!this.streaming) {
      const pendingId = `stream:${this.host.rootId() ?? ""}`;
      this.streaming = { pendingId, text: "" };
      this.host.emit({
        type: "message.append",
        botId: this.host.botId,
        message: { id: pendingId, time: iso(), role: "bot", kind: "message", text: "", streaming: true },
      });
    }
    if (partial === this.streaming.text) return;
    // 已由流式增量透传推进到更靠后的文本（或文本被重写）：不重复发送
    if (!partial.startsWith(this.streaming.text)) return;
    const delta = partial.slice(this.streaming.text.length);
    this.streaming.text = partial;
    if (delta) {
      this.host.emit({ type: "message.delta", botId: this.host.botId, messageId: this.streaming.pendingId, delta });
    }
  }

  private handleRunFailure(live: LiveState | undefined, initial: boolean): void {
    const failure = live?.runFailure;
    if (!failure) return;
    const key = `${String(failure.taskId)}|${failure.reason}|${failure.detail ?? ""}|${(failure.inputs ?? []).join(",")}`;
    if (key === this.lastRunFailureKey) return;
    this.lastRunFailureKey = key;
    if (initial) return;
    if (failure.reason === "aborted") return;
    const detail =
      typeof failure.detail === "string"
        ? failure.detail
        : failure.detail === undefined
          ? undefined
          : JSON.stringify(failure.detail);
    const text = failureText(failure.reason, detail);
    this.host.logger.warn("bot run failed", {
      conversationId: this.host.rootId() ?? "",
      taskId: String(failure.taskId),
      reason: failure.reason,
      detail: detail === undefined ? undefined : redact(detail),
    });
    try {
      this.host.onRunFailure?.({ reason: failure.reason, detail, conversationId: this.host.rootId() ?? "" });
    } catch (err) {
      this.host.logger.warn("onRunFailure callback failed", { error: err });
    }
    this.serial = this.serial
      .then(async () => {
        await this.host.appendSystemStatus(text);
      })
      .catch((err) => this.host.logger.error("append system status failed", { error: err }));
  }
}
