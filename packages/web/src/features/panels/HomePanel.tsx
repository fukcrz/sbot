import { Icon } from "../../components/Icon";
import { Avatar } from "../../components/Avatar";
import { currentBot, useAppStore } from "../../store/appStore";
import { allBotsIncludingArchived, ownerOf } from "../../lib/inherit";
import { allModels, modelPartsForRef } from "../../lib/utils";
import { formatContextPair } from "../../lib/compactionFormat";
import { levelLabel, Row } from "./shared";

export function HomePanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const server = ownerOf(state, bot.id) || state.servers[0];
  const selectedParts = modelPartsForRef(bot);
  const selectedLabel = selectedParts
    ? `${selectedParts.provider}/${selectedParts.model}`
    : "未设置";
  const modelCount = bot.providersLoaded
    ? allModels(bot.providers).length
    : bot.counts.models;

  const restore = () => void state.restoreBot(bot.id);
  const archive = () => state.confirmDelete(
    "归档 Bot？",
    `「${bot.name}」将停止定时、协作和对话发送；历史只读保留，恢复后不补跑错过的定时。`,
    () => state.archiveBot(bot.id),
    "归档",
    true,
  );
  const removeBot = () => {
    const children = allBotsIncludingArchived(state).filter((item) => item.parentId === bot.id);
    state.confirmDelete(
      "删除 Bot？",
      `将删除「${bot.name}」${
        children.length
          ? `；其直接继承者「${children.map((item) => item.name).join("、")}」保留当前定义并解除继承`
          : ""
      }。`,
      () => state.deleteBot(bot.id),
    );
  };

  return (
    <>
      <div className="profile">
        <Avatar bot={bot} status={bot.status} />
        <strong>{bot.name}</strong>
        <small>{bot.role || server?.name}</small>
        {!bot.archivedAt && (
          <button
            type="button"
            className="secondary"
            onClick={() => state.openModal({ kind: "edit-profile" })}
          >
            编辑资料
          </button>
        )}
      </div>
      {bot.archivedAt && (
        <div className="group">
          <button type="button" className="row" onClick={restore}>
            <Icon name="archive" />
            <span className="grow">恢复 Bot</span>
          </button>
        </div>
      )}
      {!bot.archivedAt && (<>
      <div className="group">
        <button
          type="button"
          className="row"
          onClick={() => state.openModal({ kind: "choose-model" })}
        >
          <Icon name="cpu" />
          <span className="grow">使用模型</span>
          <span className="muted modelLabel" title={selectedLabel}>
            {selectedParts ? (
              <>
                <span>{selectedParts.provider}/</span>
                <span>{selectedParts.model}</span>
              </>
            ) : (
              selectedLabel
            )}
          </span>
          <Icon name="chevron-right" />
        </button>
        <button
          type="button"
          className="row"
          onClick={() => state.openModal({ kind: "choose-thinking" })}
        >
          <Icon name="brain" />
          <span className="grow">思考等级</span>
          <span className="muted">{levelLabel(bot.thinking || "low")}</span>
          <Icon name="chevron-right" />
        </button>
        <Row
          symbol="scroll-text"
          title="工作规则"
          value="AGENTS.md"
          onClick={() => state.goPanel("rules")}
        />
        <Row
          symbol="brain"
          title="记忆"
          value={bot.counts.memory}
          onClick={() => state.goPanel("memory")}
        />
        <Row
          symbol="puzzle"
          title="Skill"
          value={bot.counts.skills}
          onClick={() => state.goPanel("skills")}
        />
      </div>
      <div className="group">
        <Row
          symbol="cpu"
          title="模型列表"
          value={modelCount}
          onClick={() => state.goPanel("models")}
        />
        <Row
          symbol="chart-no-axes-combined"
          title="用量统计"
          value="Token"
          onClick={() => state.goPanel("usage")}
        />
      </div>
      <div className="group">
        <Row
          symbol="calendar-clock"
          title="Routine"
          value={bot.counts.routines}
          onClick={() => state.goPanel("routines")}
        />
        <Row
          symbol="archive"
          title="上下文压缩"
          value={formatContextPair(bot.compactionStatus?.contextTokens, bot.compactionStatus?.contextWindow)}
          onClick={() => state.goPanel("compaction")}
        />
        <Row
          symbol="list-checks"
          title="事项"
          value="查看"
          onClick={() => state.goPanel("matters")}
        />
        <Row
          symbol="history"
          title="提问超时"
          value={`${bot.questionTimeout?.minutes ?? 10} 分钟`}
          onClick={() => state.goPanel("questionTimeout")}
        />
      </div>
      <div className="group">
        <Row
          symbol="git-branch"
          title="继承关系"
          value={
            (allBotsIncludingArchived(state).find((x) => x.id === bot.parentId)?.name || "独立") +
            (bot.inheritPending ? " · 有更新" : "")
          }
          onClick={() => state.goPanel("inherit")}
        />
        <Row
          symbol="arrow-left-right"
          title="导入与导出"
          onClick={() => state.goPanel("transfer")}
        />
      </div>
      </>) }
      {!bot.archivedAt && (
        <div className="group">
          <button type="button" className="quiet" onClick={archive}>
            <Icon name="archive" />
            归档 Bot
          </button>
        </div>
      )}
      {!bot.archivedAt && (
        <button type="button" className="quiet danger" onClick={removeBot}>
          删除 Bot
        </button>
      )}
    </>
  );
}