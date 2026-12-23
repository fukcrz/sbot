import { useEffect, useState } from "react";
import { Icon } from "../../components/Icon";
import { formatDateTime } from "../../lib/utils";
import { CustomSelect } from "../../components/CustomSelect";
import { DialogShell } from "../../components/DialogShell";
import { currentBot, useAppStore } from "../../store/appStore";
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

export function HeartbeatPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  const [enabled, setEnabled] = useState(bot?.heartbeat.enabled ?? false);
  const [minutes, setMinutes] = useState(String(bot?.heartbeat.minutes ?? 30));
  useEffect(() => {
    if (!bot) return;
    setEnabled(bot.heartbeat.enabled);
    setMinutes(String(bot.heartbeat.minutes));
  }, [bot?.id]);
  if (!bot) return null;
  return (
    <>
      <label className="check">
        <input
          type="checkbox"
          id="hbOn"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        定期唤醒检查待办
      </label>
      <div className="field">
        <span>间隔</span>
        <CustomSelect
          label="间隔"
          options={[
            ["15", "15 分钟"],
            ["30", "30 分钟"],
            ["60", "1 小时"],
            ["120", "2 小时"],
            ["240", "4 小时"],
          ]}
          value={minutes}
          onChange={setMinutes}
        />
      </div>
      <button
        type="button"
        className="primary"
        onClick={() => void state.saveHeartbeat(enabled, +minutes)}
      >
        保存
      </button>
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

export function CompactionPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  const [botTokens, setBotTokens] = useState(String(bot?.compaction?.botTokens ?? 500000));
  const [workerTokens, setWorkerTokens] = useState(String(bot?.compaction?.workerTokens ?? 300000));
  useEffect(() => {
    if (!bot) return;
    setBotTokens(String(bot.compaction?.botTokens ?? 500000));
    setWorkerTokens(String(bot.compaction?.workerTokens ?? 300000));
  }, [bot?.id]);
  if (!bot) return null;
  return (
    <>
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
    </>
  );
}
