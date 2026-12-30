/** BotCoreService：对 backend 的 SbotService 门面，实现细节按域位于 ./core/ */
import type { BotRuntime } from "@sbot/runtime";
import { randomUUID } from "node:crypto";
import type {
  AnswerQuestionRequest,
  Attachment,
  BotSummary,
  CompactionOperationView,
  CompactionStatusView,
  CompactionThresholds,
  QuestionTimeout,
  CreateBotRequest,
  CreateProviderRequest,
  ImportArchiveOptions,
  ImportDefinitionResult,
  InheritanceView,
  LoginAction,
  MemoryFileView,
  MessagesPage,
  MessageView,
  ProviderAuthMethod,
  ProviderModelInput,
  ProviderView,
  RoutineView,
  RunCompactionRequest,
  SaveInheritanceRequest,
  MultiQuoteSendRequest,
  SendMessageRequest,
  SendMessageResponse,
  SkillView,
  ThinkingLevel,
  UpdateBotProfileRequest,
  UpdateProviderRequest,
  UsageRange,
  UsageSourceFilter,
  UsageSummary,
  WatchEvent, Matter, MatterCreateInput, MatterPatch, MatterEvent, MatterEventInput, MatterState,
} from "@sbot/protocol";
import type { Core } from "./core/types.ts";
import { createCore } from "./core/core.ts";
import type { StoredBot } from "./botData.ts";
import type { ConfigUpdatePatch, CoreHost, DefinitionScope } from "./host.ts";
import type { RegisterDirectoryRequest, RegisterFileRequest, SbotService, SbotServiceOptions, UploadFileInput } from "./service.ts";
import type { RoutineProgressPatch, TaskHost } from "./tasks.ts";
import { decodeSchedulerPayload } from "./core/messages.ts";

export class BotCoreService implements SbotService, CoreHost, TaskHost {
  private readonly core: Core;
  private readonly powerGeneration = randomUUID();

  constructor(options: SbotServiceOptions) {
    this.core = createCore(options);
  }

  start(): Promise<void> {
    return this.core.start();
  }

  stop(): Promise<void> {
    return this.core.stop();
  }

  initIdentity(): void {
    this.core.initIdentity();
  }

  getServerId(): string {
    return this.core.getServerId();
  }

  availableModels(botId: string) {
    return (this.core as typeof this.core & { availableModels: (id: string) => import("./host.ts").SchedulableModelView[] }).availableModels(botId);
  }

  async getDesktopActivity() {
    const bots: Array<{
      botId: string;
      rootBusy: boolean;
      runningWorkers: number;
      compactionActive: boolean;
      schedulerPending: number;
      error?: string;
    }> = [];
    for (const botId of this.core.allBotIds()) {
      try {
        // 归档 Bot 不参与空闲判定（归档字段由归档特性提供，未合入时视为不存在）
        const archivedAt = (this.core.readBotOrNull(botId) as unknown as { archivedAt?: string | null } | null)?.archivedAt;
        if (archivedAt) {
          bots.push({ botId, rootBusy: false, runningWorkers: 0, compactionActive: false, schedulerPending: 0 });
          continue;
        }
        if (!this.core.handles.has(botId)) throw new Error("bot_not_open");
        const activity = await this.core.runtimeOf(botId).getDesktopActivity();
        const schedulerPending = this.core
          .listMatterEvents(botId)
          .filter((event) => event?.handledStatus === "pending" && typeof event.source === "string" && decodeSchedulerPayload(event.source)).length;
        bots.push({ botId, ...activity, schedulerPending });
      } catch (error) {
        bots.push({
          botId,
          rootBusy: true,
          runningWorkers: -1,
          compactionActive: true,
          schedulerPending: -1,
          error: String(error instanceof Error ? error.message : error),
        });
      }
    }
    const idle = bots.every(
      (bot) => !bot.rootBusy && bot.runningWorkers === 0 && !bot.compactionActive && bot.schedulerPending === 0,
    );
    return { idle, bots };
  }

  async getPowerActivity() {
    const now = Date.now();
    const bots: Array<{
      botId: string;
      rootBusy: boolean;
      queuedSubmissions: number;
      runningWorkers: number;
      activeTasks: number;
      compactionActive: boolean;
      schedulerPending: number;
      routineDue: number;
      error?: string;
    }> = [];
    for (const botId of this.core.allBotIds()) {
      try {
        const stored = this.core.readBotOrNull(botId) as unknown as {
          archivedAt?: string | null;
          routines?: Array<{ enabled?: boolean; nextRun?: string }>;
        } | null;
        if (stored?.archivedAt) {
          bots.push({
            botId,
            rootBusy: false,
            queuedSubmissions: 0,
            runningWorkers: 0,
            activeTasks: 0,
            compactionActive: false,
            schedulerPending: 0,
            routineDue: 0,
          });
          continue;
        }
        if (!this.core.handles.has(botId)) throw new Error("bot_not_open");
        const activity = await Promise.race([
          this.core.runtimeOf(botId).getPowerActivity(),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("power_activity_timeout")), 3000)),
        ]);
        const schedulerPending = this.core
          .listMatterEvents(botId)
          .filter((event) => event?.handledStatus === "pending" && typeof event.source === "string" && decodeSchedulerPayload(event.source)).length;
        const routineDue = (stored?.routines ?? []).filter((routine) => {
          if (routine.enabled !== true || typeof routine.nextRun !== "string") return false;
          const at = Date.parse(routine.nextRun);
          return Number.isFinite(at) && at <= now;
        }).length;
        bots.push({ botId, ...activity, schedulerPending, routineDue });
      } catch (error) {
        bots.push({
          botId,
          rootBusy: true,
          queuedSubmissions: -1,
          runningWorkers: -1,
          activeTasks: -1,
          compactionActive: true,
          schedulerPending: -1,
          routineDue: -1,
          error: String(error instanceof Error ? error.message : error),
        });
      }
    }
    const idle = bots.every(
      (bot) =>
        !bot.error &&
        !bot.rootBusy &&
        bot.queuedSubmissions === 0 &&
        bot.runningWorkers === 0 &&
        bot.activeTasks === 0 &&
        !bot.compactionActive &&
        bot.schedulerPending === 0 &&
        bot.routineDue === 0,
    );
    return { idle, generation: this.powerGeneration, activitySeq: this.core.bus.currentSeq(), bots };
  }

  listBots(includeArchived = false): BotSummary[] {
    return this.core.listBots(includeArchived);
  }

  moveBot(botId: string, beforeId: string | null): Promise<BotSummary[]> {
    return this.core.moveBot(botId, beforeId);
  }

  archiveBot(botId: string): Promise<BotSummary> {
    return this.core.archiveBot(botId);
  }

  restoreBot(botId: string): Promise<BotSummary> {
    return this.core.restoreBot(botId);
  }

  getBot(botId: string): BotSummary {
    return this.core.getBot(botId);
  }

  createBot(req: CreateBotRequest): Promise<BotSummary> {
    return this.core.createBot(req);
  }

  createBotFromArchive(req: {
    name: string;
    role: string;
    color: string;
    shape: string;
    archive: Buffer;
    keys: string[];
  }): Promise<BotSummary> {
    return this.core.createBotFromArchive(req);
  }

  updateBotProfile(botId: string, req: UpdateBotProfileRequest): Promise<BotSummary> {
    return this.core.updateBotProfile(botId, req);
  }

  deleteBot(botId: string): Promise<void> {
    return this.core.deleteBot(botId);
  }

  getDefinition(botId: string, key: "rules"): Promise<{ key: "rules"; content: string }> {
    return this.core.getDefinition(botId, key);
  }

  saveDefinition(botId: string, key: "rules", content: string): Promise<void> {
    return this.core.saveDefinition(botId, key, content);
  }

  listMemory(botId: string): Promise<MemoryFileView[]> {
    return this.core.listMemory(botId);
  }

  saveMemory(botId: string, input: { name: string; content: string; oldName?: string }): Promise<MemoryFileView[]> {
    return this.core.saveMemory(botId, input);
  }

  deleteMemory(botId: string, name: string): Promise<MemoryFileView[]> {
    return this.core.deleteMemory(botId, name);
  }

  listSkills(botId: string): Promise<SkillView[]> {
    return this.core.listSkills(botId);
  }

  listRoutines(botId: string): Promise<RoutineView[]> {
    return this.core.listRoutines(botId);
  }

  saveCompaction(botId: string, input: CompactionThresholds): Promise<CompactionThresholds> {
    return this.core.saveCompaction(botId, input);
  }

  getCompactionStatus(botId: string): Promise<CompactionStatusView> {
    return this.core.getCompactionStatus(botId);
  }

  runCompaction(
    botId: string,
    input: RunCompactionRequest,
  ): Promise<{ operation: CompactionOperationView; merged: boolean; status: CompactionStatusView }> {
    return this.core.requestContextCompaction(botId, { source: "panel", requestId: input.requestId });
  }

  saveQuestionTimeout(botId: string, input: QuestionTimeout): Promise<QuestionTimeout> {
    return this.core.saveQuestionTimeout(botId, input);
  }

  listProviders(botId: string): Promise<ProviderView[]> {
    return this.core.listProviders(botId);
  }

  fetchProviderModels(botId: string, providerId: string): Promise<Array<{ id: string; name?: string }>> {
    return this.core.fetchProviderModels(botId, providerId);
  }

  createProvider(botId: string, req: CreateProviderRequest): Promise<ProviderView> {
    return this.core.createProvider(botId, req);
  }

  updateProvider(botId: string, providerId: string, req: UpdateProviderRequest): Promise<ProviderView> {
    return this.core.updateProvider(botId, providerId, req);
  }

  deleteProvider(botId: string, providerId: string): Promise<void> {
    return this.core.deleteProvider(botId, providerId);
  }

  setProviderAuth(botId: string, providerId: string, authMethod: ProviderAuthMethod): Promise<ProviderView> {
    return this.core.setProviderAuth(botId, providerId, authMethod);
  }

  setProviderApiKey(botId: string, providerId: string, apiKey: string): Promise<ProviderView> {
    return this.core.setProviderApiKey(botId, providerId, apiKey);
  }

  providerLogin(botId: string, providerId: string, action: LoginAction, body?: { code?: string }): Promise<ProviderView> {
    return this.core.providerLogin(botId, providerId, action, body);
  }

  addProviderModel(botId: string, providerId: string, input: ProviderModelInput): Promise<ProviderView> {
    return this.core.addProviderModel(botId, providerId, input);
  }

  updateProviderModel(botId: string, providerId: string, modelId: string, input: ProviderModelInput): Promise<ProviderView> {
    return this.core.updateProviderModel(botId, providerId, modelId, input);
  }

  deleteProviderModel(botId: string, providerId: string, modelId: string): Promise<ProviderView> {
    return this.core.deleteProviderModel(botId, providerId, modelId);
  }

  setBotModel(botId: string, input: { modelRef?: string; thinking?: ThinkingLevel }): Promise<BotSummary> {
    return this.core.setBotModel(botId, input);
  }

  getInheritance(botId: string): Promise<InheritanceView> {
    return this.core.getInheritance(botId);
  }

  saveInheritance(botId: string, req: SaveInheritanceRequest): Promise<InheritanceView> {
    return this.core.saveInheritance(botId, req);
  }

  syncInheritance(botId: string, keys?: string[]): Promise<InheritanceView> {
    return this.core.syncInheritance(botId, keys);
  }

  exportBot(botId: string, options: { includeKey?: boolean; keys?: string[] }): Promise<Buffer> {
    return this.core.exportBot(botId, options);
  }

  importDefinition(botId: string, archive: Buffer, options: ImportArchiveOptions): Promise<ImportDefinitionResult> {
    return this.core.importDefinition(botId, archive, options);
  }

  listMessages(botId: string, options: { before?: string; around?: string; limit?: number }): Promise<MessagesPage> {
    return this.core.listMessages(botId, options);
  }

  searchMessages(botId: string, options: { query: string; limit?: number }): Promise<MessageView[]> {
    return this.core.searchMessages(botId, options);
  }

  sendMessage(botId: string, req: SendMessageRequest): Promise<SendMessageResponse> {
    return this.core.sendMessage(botId, req);
  }

  sendMultiQuoteMessage(botId: string, req: MultiQuoteSendRequest): Promise<SendMessageResponse> {
    return this.core.sendMultiQuoteMessage(botId, req);
  }

  answerQuestion(botId: string, messageId: string, req: AnswerQuestionRequest): Promise<{ ok: true }> {
    return this.core.answerQuestion(botId, messageId, req);
  }

  abortBot(botId: string): Promise<{ ok: true }> {
    return this.core.abortBot(botId);
  }

  continueBot(botId: string, req: { messageId: string }): Promise<{ ok: true }> {
    return this.core.continueBot(botId, req);
  }

  uploadFiles(botId: string, files: UploadFileInput[]): Promise<Attachment[]> {
    return this.core.uploadFiles(botId, files);
  }

  registerFile(botId: string, req: RegisterFileRequest): Promise<Attachment> {
    return this.core.registerFile(botId, req);
  }

  registerDirectory(botId: string, req: RegisterDirectoryRequest): Promise<Attachment> {
    return this.core.registerDirectory(botId, req);
  }

  resolveFile(botId: string, fileId: string): Promise<{ path: string; name: string; kind: string } | null> {
    return this.core.resolveFile(botId, fileId);
  }

  queryUsage(botId: string, range: UsageRange, source: UsageSourceFilter = "all", provider = ""): Promise<UsageSummary> {
    return this.core.queryUsage(botId, range, source, provider);
  }

  listMatterState(botId: string): MatterState { return this.core.listMatterState(botId); }
  getMatter(botId: string, id: string): Matter { return this.core.getMatter(botId, id); }
  createMatter(botId: string, input: MatterCreateInput): Promise<Matter> { return this.core.createMatter(botId, input); }
  updateMatter(botId: string, id: string, patch: MatterPatch): Promise<Matter> { return this.core.updateMatter(botId, id, patch); }
  deleteMatter(botId: string, id: string): Promise<void> { return this.core.deleteMatter(botId, id); }
  listMatterEvents(botId: string, matterId?: string): MatterEvent[] { return this.core.listMatterEvents(botId, matterId); }
  appendMatterEvent(botId: string, input: MatterEventInput): Promise<MatterEvent> { return this.core.appendMatterEvent(botId, input); }
  updateMatterEvent(botId: string, id: string, status: MatterEvent["handledStatus"]): Promise<MatterEvent> { return this.core.updateMatterEvent(botId, id, status); }
  enqueueSchedulerEvent(botId: string, input: Parameters<Core["enqueueSchedulerEvent"]>[1]): Promise<string> { return this.core.enqueueSchedulerEvent(botId, input); }

  subscribe(listener: (event: WatchEvent) => void): () => void {
    return this.core.subscribe(listener);
  }

  currentSeq(): number {
    return this.core.currentSeq();
  }

  eventsSince(since: number): WatchEvent[] | null {
    return this.core.eventsSince(since);
  }

  readBot(botId: string): StoredBot {
    return this.core.readBot(botId);
  }

  botDirOf(botId: string): string {
    return this.core.botDirOf(botId);
  }

  runtimeOf(botId: string): BotRuntime {
    return this.core.runtimeOf(botId);
  }

  requestContextCompaction(
    botId: string,
    input: { source: import("@sbot/protocol").CompactionSource; reason?: string; requestId: string },
  ): Promise<{ operation: CompactionOperationView; merged: boolean; status: CompactionStatusView }> {
    return this.core.requestContextCompaction(botId, input);
  }

  buildCompactionRecoveryCard(botId: string): Promise<string> {
    return this.core.buildCompactionRecoveryCard(botId);
  }

  emitBotUpdated(botId: string): void {
    this.core.emitBotUpdated(botId);
  }

  emitDefinition(botId: string, scope: DefinitionScope): void {
    this.core.emitDefinition(botId, scope);
  }

  emitRoutines(botId: string): void {
    this.core.emitRoutines(botId);
  }

  afterProvidersChanged(botId: string): Promise<void> {
    return this.core.afterProvidersChanged(botId);
  }

  describeConfig(botId: string): Promise<string> {
    return this.core.describeConfig(botId);
  }

  describeInheritance(botId: string): string {
    return this.core.describeInheritance(botId);
  }

  applyConfigUpdate(botId: string, patch: ConfigUpdatePatch): Promise<string> {
    return this.core.applyConfigUpdate(botId, patch);
  }

  reloadBot(botId: string, scopes: string[] = ["all"]): Promise<string> {
    return this.core.reloadBot(botId, scopes);
  }

  resolveWorkerModel(botId: string, spec?: string): string {
    return this.core.resolveWorkerModel(botId, spec);
  }

  listRoutineViews(botId: string): RoutineView[] {
    return this.core.listRoutineViews(botId);
  }

  createRoutine(botId: string, input: { name: string; schedule: string; prompt: string; enabled?: boolean }): Promise<RoutineView> {
    return this.core.createRoutine(botId, input);
  }

  updateRoutine(botId: string, id: string, patch: { name?: string; schedule?: string; prompt?: string; enabled?: boolean }): Promise<RoutineView> {
    return this.core.updateRoutine(botId, id, patch);
  }

  deleteRoutine(botId: string, id: string): Promise<void> {
    return this.core.deleteRoutine(botId, id);
  }

  runRoutineNow(botId: string, id: string): Promise<void> {
    return this.core.runRoutineNow(botId, id);
  }

  listOtherBots(botId: string): Array<{ id: string; name: string; role: string; status: "running" | "idle"; workers: number }> {
    return this.core.listOtherBots(botId);
  }

  sendBotMessage(fromBotId: string, toBotId: string, message: string, requestId?: string): Promise<void> {
    return this.core.sendBotMessage(fromBotId, toBotId, message, requestId);
  }

  sendFilesToUser(botId: string, input: { paths: string[]; text?: string }): Promise<Attachment[]> {
    return this.core.sendFilesToUser(botId, input);
  }

  sendDocumentToUser(botId: string, input: { title?: string; markdown: string }): Promise<{ title: string }> {
    return this.core.sendDocumentToUser(botId, input);
  }

  providerViews(botId: string): Promise<ProviderView[]> {
    return this.core.providerViews(botId);
  }

  skillViews(botId: string): Promise<SkillView[]> {
    return this.core.skillViews(botId);
  }

  saveBot(botId: string, bot: StoredBot): void {
    this.core.saveBot(botId, bot);
  }

  saveRoutineProgress(botId: string, routineId: string, patch: RoutineProgressPatch): Promise<boolean> {
    return this.core.saveRoutineProgress(botId, routineId, patch);
  }
}
