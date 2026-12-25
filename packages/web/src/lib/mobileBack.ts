import { useAppStore } from "../store/appStore";
import { useDocNotes } from "../features/viewer/docNotes";
import type { AppState } from "../store/types";

/**
 * 移动端返回导航。
 *
 * 窄屏下聊天界面（含盖在聊天上的详情面板、弹窗、查看器与长按菜单）在浏览器历史里占一条记录，
 * 系统/浏览器返回先逐层关掉这些浮层或回到 Bot 列表；只有已经在 Bot 列表时才让浏览器按原样返回/退出。
 * 列表打开时通过 history.back() 消费掉这条记录，避免列表状态下多出一次无效返回。
 */
const CHAT_ENTRY = "chat";
const MOBILE_BREAKPOINT = 720;

function isMobileWidth(): boolean {
  return window.innerWidth <= MOBILE_BREAKPOINT;
}

function onChatEntry(): boolean {
  const state = history.state as { sbotMobile?: string } | null;
  return state?.sbotMobile === CHAT_ENTRY;
}

function hasOverlay(s: AppState): boolean {
  return (
    !!s.viewer ||
    s.settingsOpen ||
    !!s.modal ||
    !!s.contextMenu ||
    s.panelPath.length > 0
  );
}

/** 当前界面是否需要占用一条浏览器历史：移动端不在 Bot 列表，或列表上还盖着浮层 */
function needsChatEntry(s: AppState): boolean {
  return isMobileWidth() && (!s.mobile || hasOverlay(s));
}

/** 安装移动端返回监听，返回卸载函数 */
export function installMobileBack(): () => void {
  let lastNeed = needsChatEntry(useAppStore.getState());

  const sync = () => {
    const need = needsChatEntry(useAppStore.getState());
    const entry = onChatEntry();
    if (need && !entry) {
      history.pushState(
        { ...(history.state || {}), sbotMobile: CHAT_ENTRY },
        "",
      );
    } else if (!need && entry) {
      history.back();
    }
  };

  const onPopState = () => {
    if (!isMobileWidth()) return;
    const s = useAppStore.getState();
    if (onChatEntry()) {
      if (s.mobile) s.closeMobile();
    } else if (s.viewer) {
      // 文档批注面板打开时先收面板，再收查看器
      const notes = useDocNotes.getState();
      if (notes.panelOpen) notes.closePanel();
      else s.closeViewer();
    }
    else if (s.settingsOpen) s.closeSettings();
    else if (s.modal) s.closeModal();
    else if (s.contextMenu) s.closeContextMenu();
    else if (s.panelPath.length > 1) s.backPanel();
    else if (s.panelPath.length) s.closePanel();
    else if (!s.mobile) s.toggleSidebar();
    sync();
  };

  const onResize = () => {
    const need = needsChatEntry(useAppStore.getState());
    if (need === lastNeed) return;
    lastNeed = need;
    sync();
  };

  sync();
  const unsubscribe = useAppStore.subscribe((s) => {
    const need = needsChatEntry(s);
    if (need === lastNeed) return;
    lastNeed = need;
    sync();
  });
  window.addEventListener("popstate", onPopState);
  window.addEventListener("resize", onResize);
  return () => {
    window.removeEventListener("popstate", onPopState);
    window.removeEventListener("resize", onResize);
    unsubscribe();
  };
}
