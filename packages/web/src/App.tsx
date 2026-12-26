import { useEffect } from "react";
import { useAppStore, currentBot, defaultPrefs } from "./store/appStore";
import { allBots } from "./lib/inherit";
import { Sidebar } from "./features/sidebar/Sidebar";
import { ChatView } from "./features/chat/ChatView";
import { Panel } from "./features/panels/Panel";
import { DialogHost } from "./features/DialogHost";
import { SettingsModal } from "./features/settings/SettingsModal";
import { Viewer } from "./features/viewer/Viewer";
import { ChatNotesReader } from "./features/chat/notes/ChatNotesReader";
import { useMessageNotes } from "./features/chat/notes/messageNotesStore";
import { Toast } from "./components/Toast";
import { ContextMenu } from "./features/sidebar/ContextMenu";
import { WindowControls } from "./components/WindowControls";
import { installMobileBack } from "./lib/mobileBack";
import { AuthGate } from "./features/auth/AuthGateView";
import { notifyAuthRequired, refreshAuthGate, useAuthGate } from "./features/auth/gateState";

function Workspace() {
  const theme = useAppStore((s) => s.theme);
  const settings = useAppStore((s) => s.settings);
  const mobile = useAppStore((s) => s.mobile);
  const compact = useAppStore((s) => s.compact);
  const hasBot = useAppStore((s) => !!currentBot(s));

  useEffect(() => {
    void useAppStore.getState().bootstrap();
  }, []);

  useEffect(() => installMobileBack(), []);

  // 待办在同一后端的多个客户端间共享：窗口重新聚焦时刷新当前列表（只在打开/聚焦时拉取，不走 watch）
  useEffect(() => {
    const refresh = () => void useAppStore.getState().loadTodos();
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useEffect(() => {
    window.sbotDesktop?.onNotificationClick?.((botId) => {
      useAppStore.getState().selectBot(botId);
    });
  }, []);

  // 桌面端下载中断或外链没能交给系统浏览器：只留主进程日志的话用户看不到任何反馈
  useEffect(() => {
    window.sbotDesktop?.onDownloadFailed?.(({ filename }) => {
      useAppStore.getState().showToast(filename ? `保存失败：${filename}` : "保存失败");
    });
    window.sbotDesktop?.onOpenExternalFailed?.(() => {
      useAppStore.getState().showToast("打开失败");
    });
  }, []);

  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: light)");
    const paint = () => {
      document.documentElement.classList.toggle(
        "light",
        theme === "light" || (theme === "auto" && media.matches),
      );
    };
    paint();
    media.addEventListener("change", paint);
    return () => media.removeEventListener("change", paint);
  }, [theme]);

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--text", settings.size);
    root.style.setProperty("--scale", String(Number(settings.zoom) / 100));
    if (settings.accent !== defaultPrefs.accent)
      root.style.setProperty("--accent", settings.accent);
    else root.style.removeProperty("--accent");
    document.body.dataset.send = settings.send;
    document.body.dataset.images = settings.images;
    document.body.classList.toggle("noStamp", !settings.timestamps);
    document.body.classList.toggle("dense", !!settings.compact);
    document.body.classList.toggle("noWrap", !settings.wrap);
  }, [settings]);

  useEffect(() => {
    document.body.classList.toggle("mobile", mobile);
    document.body.classList.toggle("compact", compact);
  }, [mobile, compact]);

  useEffect(() => {
    document.body.classList.toggle("noBot", !hasBot);
  }, [hasBot]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        document.querySelector(
          "#dialog[open], #settingsModal[open], #notesReader[open], .customSelect.open",
        )
      )
        return;
      // 普通消息批注阅读页打开期间：Esc 交给它自己的对话框分层收口，其他全局快捷键不穿透
      if (useMessageNotes.getState().reader) return;
      const store = useAppStore.getState();
      if (e.altKey && ["ArrowUp", "ArrowDown"].includes(e.key)) {
        e.preventDefault();
        const list = allBots(store);
        if (list.length) {
          const index = list.findIndex((b) => b.id === currentBot(store)?.id);
          const next =
            list[
              (index + list.length + (e.key === "ArrowDown" ? 1 : -1)) %
                list.length
            ];
          store.selectBot(next.id);
        }
        return;
      }
      if (store.viewer) {
        if (e.key === "ArrowLeft") store.stepViewer(-1);
        if (e.key === "ArrowRight") store.stepViewer(1);
        return;
      }
      if (e.key === "Escape") {
        if (document.body.classList.contains("mobile")) store.closeMobile();
        else store.backPanel();
      }
      if (e.ctrlKey || e.metaKey) {
        const key = e.key.toLowerCase();
        if (["k", "b", ",", "i", "n"].includes(key)) {
          e.preventDefault();
          if (key === "k" && currentBot(store))
            store.openModal({ kind: "search-chat" });
          if (key === "b") store.toggleSidebar();
          if (key === ",") store.openSettings();
          if (key === "i")
            document.querySelector<HTMLTextAreaElement>("#prompt")?.focus();
          if (key === "n") {
            const server =
              store.servers.find((s) => s.id === store.currentServerId) ||
              store.servers[0];
            store.openModal({
              kind: "new-bot",
              targetId: server?.id || "",
              mode: "blank",
              sourceId: currentBot(store)?.id || "",
            });
          }
        }
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <>
      <Sidebar />
      <button
        id="scrim"
        aria-label="关闭导航"
        onClick={() => useAppStore.getState().closeMobile()}
      />
      <ChatView />
      <Panel />
      <DialogHost />
      <SettingsModal />
      <Viewer />
      <ChatNotesReader />
      <ContextMenu />
      <WindowControls />
      <Toast />
    </>
  );
}

/** 访问门禁：未认证时只渲染登录/HTTPS 指引，业务界面与数据装载在认证后才挂载。 */
export default function App() {
  const gate = useAuthGate();
  useEffect(() => {
    void refreshAuthGate();
    const onRequired = () => notifyAuthRequired();
    window.addEventListener("sbot-auth-required", onRequired);
    return () => window.removeEventListener("sbot-auth-required", onRequired);
  }, []);
  if (gate.kind === "ready") return <Workspace />;
  return <AuthGate />;
}
