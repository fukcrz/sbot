import { useEffect, useState } from "react";
import { Icon } from "../../components/Icon";
import { formatDateTime } from "../../lib/utils";
import { DialogShell } from "../../components/DialogShell";
import { currentBot, useAppStore } from "../../store/appStore";
import type { CompactionActiveView, CompactionOperationView } from "../../types";
import { formatContextPair, formatContextTokens } from "../../lib/compactionFormat";
import {
  addButton,
  askBotInChat,
  coreMemory,
  FileRow,
  FileTree,
  SKILL_ENTRY,
} from "./shared";

export function MemoryPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  if (!bot.memoryLoaded) return <div className="empty">加载中</div>;
  const files = bot.memory;
  const topics = files
    .map((f) => f.name)
    .filter((name) => !Object.hasOwn(coreMemory, name));
  return (
    <>
      <div className="group">
        {Object.entries(coreMemory).map(([path, title]) => {
          const present = files.some((f) => f.name === path);
          return (
            <FileRow
              key={path}
              path={path}
              title={title}
              subtitle={present ? path : `${path} · 未创建`}
              glyph="brain"
              onClick={() => state.openModal({ kind: "memory-file", path })}
            />
          );
        })}
      </div>
      <div className="section">主题文件</div>
      {topics.length ? (
        <FileTree
          paths={topics}
          onOpen={(path) => state.openModal({ kind: "memory-file", path })}
        />
      ) : (
        <div className="empty">还没有主题文件</div>
      )}
      {addButton("添加主题文件", () =>
        state.openModal({ kind: "memory-file", path: "" }),
      )}
    </>
  );
}

export function MemoryFileDialog({ path }: { path: string }) {
  const state = useAppStore();
  const bot = currentBot(state);
  const memory = bot?.memory || [];
  const record = memory.find((f) => f.name === path);
  const exists = !!record;
  const fixed = Object.hasOwn(coreMemory, path);
  const initialContent = record?.content || "";
  const title = fixed ? coreMemory[path] : exists ? "编辑文件" : "添加主题文件";

  const [filePath, setFilePath] = useState(path);
  const [content, setContent] = useState(initialContent);
  if (!bot) return null;

  return (
    <DialogShell
      title={title}
      onSave={async () => {
        let next = fixed ? path : filePath.trim().replaceAll("\\", "/");
        if (
          next.split("/").some((p) => !p.trim() || p === "." || p === "..") ||
          next.includes(":")
        ) {
          state.showToast("请填写相对路径和文件名");
          return false;
        }
        if (!/\.md$/i.test(next)) next += ".md";
        if (!fixed) {
          const names = memory.map((f) => f.name);
          const key = next.toLowerCase();
          if (
            [...names.filter((n) => n !== path), ...Object.keys(coreMemory)].some(
              (n) => {
                const other = n.toLowerCase();
                return (
                  key === other ||
                  key.startsWith(other + "/") ||
                  other.startsWith(key + "/")
                );
              },
            )
          ) {
            state.showToast("文件路径冲突，请换个名称");
            return false;
          }
        }
        if (exists && path === next && content === initialContent) return;
        return await state.saveMemoryFile(path, next, content);
      }}
    >
      {fixed ? (
        <span className="muted">{path}</span>
      ) : (
        <label className="field">
          <span>文件路径</span>
          <input
            name="path"
            type="text"
            required
            value={filePath}
            placeholder="项目/运行记录.md"
            onChange={(e) => setFilePath(e.target.value)}
          />
        </label>
      )}
      <label className="field">
        <span>内容</span>
        <textarea
          className="editor"
          name="content"
          spellCheck={false}
          value={content}
          onChange={(e) => setContent(e.target.value)}
        />
      </label>
      {exists && !fixed && (
        <button
          type="button"
          className="quiet danger"
          id="deleteBotFile"
          onClick={() =>
            state.confirmDelete(
              "删除文件？",
              "该文件将从当前 Bot 的记忆中移除。",
              () => state.deleteMemoryFile(path),
            )
          }
        >
          删除文件
        </button>
      )}
    </DialogShell>
  );
}

export function SkillsPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const rows = bot.skills.map((skill) => {
    const key = `skills:${skill.id}`;
    const status = bot.links.includes(key) ? "继承" : "";
    return (
      <button
        key={skill.id}
        type="button"
        className="row"
        onClick={() => {
          state.setSkillId(skill.id);
          state.goPanel("skillFiles");
        }}
      >
        <Icon name="puzzle" />
        <span className="grow" style={{ overflowWrap: "anywhere" }}>
          {skill.name}
          <small>
            {skill.description || `${Object.keys(skill.files).length} 个文件`}
          </small>
        </span>
        {status ? <span className="tag">{status}</span> : null}
        <Icon name="chevron-right" />
      </button>
    );
  });
  return (
    <>
      {!bot.skillsLoaded ? (
        <div className="empty">加载中</div>
      ) : rows.length ? (
        <div className="group">{rows}</div>
      ) : (
        <div className="empty">这个 Bot 还没有 Skill</div>
      )}
      {addButton("添加 Skill", () =>
        askBotInChat(state, bot.id, bot.draft || "", "添加一个 Skill："),
      )}
    </>
  );
}

export function SkillFilesPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  const skill = bot?.skills.find((s) => s.id === state.skillId);
  if (!bot) return null;
  if (!bot.skillsLoaded) return <div className="empty">加载中</div>;
  if (!skill) return <div className="empty">内容已移除，请返回列表。</div>;
  const paths = Object.keys(skill.files).filter((p) => p !== SKILL_ENTRY);
  return (
    <>
      <div className="line">
        <div className="grow" style={{ overflowWrap: "anywhere" }}>
          <strong>{skill.name}</strong>
          <small>{skill.description}</small>
        </div>
      </div>
      <div className="group">
        <FileRow
          path={SKILL_ENTRY}
          title={SKILL_ENTRY}
          subtitle="使用说明"
          onClick={() =>
            state.openModal({
              kind: "skill-file",
              skillId: skill.id,
              path: SKILL_ENTRY,
            })
          }
        />
      </div>
      <div className="section">脚本与配套文件</div>
      {paths.length ? (
        <FileTree
          paths={paths}
          onOpen={(path) =>
            state.openModal({ kind: "skill-file", skillId: skill.id, path })
          }
        />
      ) : (
        <div className="empty">还没有配套文件</div>
      )}
    </>
  );
}

export function SkillFileDialog({
  skillId,
  path,
}: {
  skillId: string;
  path: string;
}) {
  const bot = useAppStore(currentBot);
  const skill = bot?.skills.find((s) => s.id === skillId);
  if (!skill) return null;
  return (
    <DialogShell title={path === SKILL_ENTRY ? SKILL_ENTRY : path} hideFooter>
      <div className="fileView">{skill.files[path] || ""}</div>
    </DialogShell>
  );
}

export function RoutinesPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const routines = bot.routines;
  return (
    <>
      {!bot.routinesLoaded ? (
        <div className="empty">加载中</div>
      ) : routines.length ? (
        <div className="group">
          {routines.map((r) => (
            <div key={r.id} className="row">
              <Icon name="calendar-clock" />
              <span className="grow" style={{ overflowWrap: "anywhere" }}>
                {r.name}
                <small>{r.schedule}</small>
                {(r.lastRun || r.nextRun) && (
                  <small>
                    {r.lastRun ? `上次 ${formatDateTime(r.lastRun)}` : ""}
                    {r.lastRun && r.nextRun ? " · " : ""}
                    {r.nextRun ? `下次 ${formatDateTime(r.nextRun)}` : ""}
                  </small>
                )}
              </span>
              {!r.enabled && <span className="tag">已暂停</span>}
            </div>
          ))}
        </div>
      ) : (
        <div className="empty">这个 Bot 还没有 Routine</div>
      )}
      {addButton("添加 Routine", () =>
        askBotInChat(state, bot.id, bot.draft || "", "添加一个 Routine："),
      )}
    </>
  );
}

export function QuestionTimeoutPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  const [minutes, setMinutes] = useState(String(bot?.questionTimeout?.minutes ?? 10));
  useEffect(() => {
    if (!bot) return;
    setMinutes(String(bot.questionTimeout?.minutes ?? 10));
  }, [bot?.id]);
  if (!bot) return null;
  return (
    <>
      <label className="field">
        <span>超时（分钟）</span>
        <input
          name="questionTimeoutMinutes"
          type="number"
          required
          min={1}
          step={1}
          value={minutes}
          onChange={(e) => setMinutes(e.target.value)}
        />
      </label>
      <button
        type="button"
        className="primary"
        onClick={() => void state.saveQuestionTimeout(Number(minutes))}
      >
        保存
      </button>
    </>
  );
}

function compactionLastText(last: CompactionOperationView): { text: string; failed: boolean } {
  const time = formatDateTime(last.finishedAt ?? last.startedAt);
  switch (last.state) {
    case "applied": {
      const range =
        last.beforeTokens !== undefined && last.afterTokens !== undefined
          ? ` 约 ${formatContextTokens(last.beforeTokens)} → ${formatContextTokens(last.afterTokens)}`
          : "";
      return { text: `上次压缩 ${time}${range}`, failed: false };
    }
    case "skipped":
      return { text: `上次压缩跳过：${last.error ?? "暂无可压缩的历史"}`, failed: false };
    case "stale":
      return { text: `上次压缩未生效：摘要已过时`, failed: false };
    case "aborted":
      return { text: `上次压缩已取消`, failed: false };
    case "failed":
      return { text: `上次压缩失败：${last.error ?? "未知原因"}`, failed: true };
    default:
      return { text: "", failed: false };
  }
}

function compactionActiveText(active: CompactionActiveView): string {
  if (active.trigger === "manual") {
    return active.phase === "awaiting_apply" ? "压缩中：等待本轮结束后生效" : "压缩中";
  }
  if (active.phase === "retrying") return "自动压缩重试中";
  return active.trigger === "threshold" ? "自动压缩中（达到阈值）" : "上下文超窗，自动压缩中";
}

export function CompactConfirmDialog() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const running = bot.status === "running";
  return (
    <DialogShell
      title="压缩主会话？"
      saveLabel="压缩"
      onSave={async () => {
        await state.runCompaction(bot.id);
      }}
    >
      <div>
        保留聊天记录，较早细节将由摘要代替。会消耗模型用量。
        {running ? "当前回复不会中断。" : ""}
      </div>
    </DialogShell>
  );
}

export function CompactionPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  const [botTokens, setBotTokens] = useState(String(bot?.compaction?.botTokens ?? 500000));
  const [workerTokens, setWorkerTokens] = useState(String(bot?.compaction?.workerTokens ?? 300000));
  const [editing, setEditing] = useState<{ id: string; content: string } | null>(null);
  useEffect(() => {
    if (!bot) return;
    setBotTokens(String(bot.compaction?.botTokens ?? 500000));
    setWorkerTokens(String(bot.compaction?.workerTokens ?? 300000));
    setEditing(null);
  }, [bot?.id]);
  useEffect(() => {
    if (bot?.id) void state.loadCompactionStatus(bot.id);
  }, [bot?.id]);
  if (!bot) return null;

  const status = bot.compactionStatus;
  const active = status?.active;
  const pending = status?.candidates ?? [];
  const ratio =
    status?.contextTokens !== undefined && status.contextWindow && status.contextWindow > 0
      ? Math.min(100, Math.max(0, (status.contextTokens / status.contextWindow) * 100))
      : undefined;
  const lastInfo = lastResult(status?.last);
  const thresholdText = status
    ? status.effectiveThreshold !== status.configuredThreshold
      ? `${formatContextTokens(status.configuredThreshold)} · 有效 ${formatContextTokens(status.effectiveThreshold)}`
      : formatContextTokens(status.configuredThreshold)
    : "…";

  return (
    <div className="compactionPanel">
      <section className="compactionSection">
        <div className="compactionCard">
          <div className="compactionUsageHead">
            <span>当前上下文</span>
            <strong>{status ? formatContextPair(status.contextTokens, status.contextWindow) : "—"}</strong>
          </div>
          {ratio !== undefined && (
            <div
              className="compactionMeter"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(ratio)}
            >
              <span style={{ width: `${ratio}%` }} />
            </div>
          )}
          <div className="compactionMeta">
            <span>自动阈值</span>
            <span>{thresholdText}</span>
          </div>
          {active ? (
            <div className="compactionNotice">{compactionActiveText(active)}</div>
          ) : !status?.canRun && status?.disabledReason ? (
            <div className="compactionNotice">{status.disabledReason}</div>
          ) : lastInfo.text ? (
            <div className={`compactionNotice compactionLast ${lastInfo.failed ? "isError" : ""}`}>
              <span>{lastInfo.text}</span>
              {lastInfo.failed && status?.canRun && (
                <button
                  type="button"
                  className="quiet compactionInlineBtn"
                  onClick={() => state.openModal({ kind: "compact-confirm" })}
                >
                  重试
                </button>
              )}
            </div>
          ) : null}
          <button
            type="button"
            className="primary compactionRunBtn"
            disabled={!status?.canRun}
            onClick={() => state.openModal({ kind: "compact-confirm" })}
          >
            压缩上下文
          </button>
        </div>
      </section>

      {pending.length > 0 && (
        <section className="compactionSection">
          <div className="compactionSectionHead">
            <span>记忆候选</span>
            <span className="compactionCount">{pending.length}</span>
          </div>
          <div className="compactionCandidates">
            {pending.map((item) => {
              const isEditing = editing?.id === item.id;
              return (
                <div key={item.id} className="compactionCandidate">
                  {isEditing ? (
                    <>
                      <label className="field">
                        <span>内容</span>
                        <textarea
                          value={editing.content}
                          onChange={(e) => setEditing({ id: item.id, content: e.target.value })}
                        />
                      </label>
                      <div className="compactionCandidateActions">
                        <button
                          type="button"
                          className="quiet"
                          onClick={() => setEditing(null)}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="primary"
                          disabled={!editing.content.trim()}
                          onClick={() => {
                            const content = editing.content;
                            setEditing(null);
                            void state.resolveMemoryCandidate(bot.id, { id: item.id, action: "accept", content });
                          }}
                        >
                          保存
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="compactionCandidateText">{item.text}</p>
                      <div className="compactionCandidateActions">
                        <button
                          type="button"
                          className="quiet"
                          onClick={() => void state.resolveMemoryCandidate(bot.id, { id: item.id, action: "ignore" })}
                        >
                          忽略
                        </button>
                        <button
                          type="button"
                          className="quiet"
                          onClick={() => setEditing({ id: item.id, content: item.text })}
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className="primary"
                          onClick={() => void state.resolveMemoryCandidate(bot.id, { id: item.id, action: "accept" })}
                        >
                          同意
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      <section className="compactionSection">
        <div className="compactionSectionHead">阈值设置</div>
        <div className="compactionCard compactionThresholdForm">
          <label className="field">
            <span>Bot 压缩阈值（tokens）</span>
            <input
              name="botTokens"
              type="number"
              required
              min={1}
              step={1000}
              value={botTokens}
              onChange={(e) => setBotTokens(e.target.value)}
            />
          </label>
          <label className="field">
            <span>Worker 压缩阈值（tokens）</span>
            <input
              name="workerTokens"
              type="number"
              required
              min={1}
              step={1000}
              value={workerTokens}
              onChange={(e) => setWorkerTokens(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="primary"
            onClick={() => void state.saveCompaction(Number(botTokens), Number(workerTokens))}
          >
            保存
          </button>
        </div>
      </section>
    </div>
  );
}

function lastResult(last?: CompactionOperationView): { text: string; failed: boolean } {
  return last ? compactionLastText(last) : { text: "", failed: false };
}
