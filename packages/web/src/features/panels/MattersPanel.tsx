import { useEffect, useState } from "react";
import type { Matter, MatterState } from "@sbot/protocol";
import { getMatterState } from "../../api/client";
import { useAppStore, currentBot, currentServer } from "../../store/appStore";

const matterStatus: Record<Matter["status"], string> = {
  active: "进行中",
  waiting_user: "等你决定",
  delivered: "已完成",
  cancelled: "已取消",
};

export function MattersPanel() {
  const bot = useAppStore(currentBot);
  const server = useAppStore(currentServer);
  const [state, setState] = useState<MatterState | null>(null);
  const [error, setError] = useState("");
  const [view, setView] = useState<"open" | "closed">("open");

  useEffect(() => {
    setView("open");
  }, [bot?.id]);

  useEffect(() => {
    if (!bot || !server) return;
    let active = true;
    setError("");
    void getMatterState(server, bot.id)
      .then((next) => {
        if (active) setState(next);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "事项加载失败");
      });
    return () => {
      active = false;
    };
  }, [bot?.id, server?.id]);

  // Matter updates are application data and currently have no dedicated watch event.
  // Refresh while the panel is open so Bot-side changes become visible without remounting.
  useEffect(() => {
    if (!bot || !server) return;
    let active = true;
    const refresh = () => {
      void getMatterState(server, bot.id).then((next) => {
        if (active) {
          setState(next);
          setError("");
        }
      }).catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "事项加载失败");
      });
    };
    const timer = window.setInterval(refresh, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [bot?.id, server?.id]);

  if (!bot) return null;
  if (error) return <div className="empty">{error}</div>;
  if (!state) return <div className="empty">加载中</div>;
  const openMatters = state.matters.filter((item) => item.status !== "delivered" && item.status !== "cancelled");
  const closedMatters = state.matters.filter((item) => item.status === "delivered" || item.status === "cancelled");
  const shown = view === "open" ? openMatters : closedMatters;

  return (
    <div>
      <div className="tabs" style={{ width: 176, marginBottom: 12 }} role="group" aria-label="事项状态过滤">
        <button type="button" className={view === "open" ? "active" : undefined} onClick={() => setView("open")}>未结</button>
        <button type="button" className={view === "closed" ? "active" : undefined} onClick={() => setView("closed")}>已结束</button>
      </div>
      {shown.length === 0 ? (
        <div className="empty">{view === "open" ? "暂无未结事项" : "暂无已结束事项"}</div>
      ) : (
        <div className="matterList">
          {shown.map((matter) => (
            <section className="matterItem" key={matter.id}>
              <header className="matterHeading">
                <strong>{matter.title || "未命名事项"}</strong>
                <span>{matterStatus[matter.status]}</span>
              </header>
              <p className="matterGoal">{matter.goal}</p>
              <div className="matterMeta">
                <span>目标 v{matter.goalRevision}</span>
                {matter.pendingDecision && <span>待决定：{matter.pendingDecision}</span>}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
