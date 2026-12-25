import { useAppStore } from "../store/appStore";
import { useDocNotes } from "../features/viewer/docNotes";
import { useMessageNotes } from "../features/chat/notes/messageNotesStore";
import type { AppState } from "../store/types";

/**
 * 移动端返回导航。
 *
 * 窄屏下聊天界面（含盖在聊天上的详情面板、弹窗、查看器与长按菜单）在浏览器历史里占一条记录，
 * 系统/浏览器返回先逐层关掉这些浮层或回到 Bot 列表；只有已经在 Bot 列表时才让浏览器按原样返回/退出。
 * 列表打开时通过 history.back() 消费掉这条记录，避免列表状态下多出一次无效返回。
 * 注意：无用户手势激活（user activation）时的 pushState 会被 Chromium 历史操纵干预标为可跳过，
 * 此时系统/浏览器 UI 返回可能跳过该记录或直接退出；history.back() API 不做跳过，故这里把
 * 脚本主动 back() 引发的 popstate 与真实返回分开处理，并防止异步 back 未完成时连退多格。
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
    !!useMessageNotes.getState().reader ||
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
  let pendingBack = false;
  let pendingBackTimer: ReturnType<typeof setTimeout> | undefined;

  const sync = () => {
    const need = needsChatEntry(useAppStore.getState());
    const entry = onChatEntry();
    if (need && !entry) {
      history.pushState(
        { ...(history.state || {}), sbotMobile: CHAT_ENTRY },
        "",
      );
    } else if (!need && entry && !pendingBack) {
      pendingBack = true;
      clearTimeout(pendingBackTimer);
      // 兜底：若浏览器无可退记录而未派发 popstate，超时释放锁，避免后续返回失效
      pendingBackTimer = setTimeout(() => {
        pendingBack = false;
      }, 1000);
      history.back();
    }
  };

  const onPopState = () => {
    if (pendingBack) {
      // 脚本主动 history.back() 产生的遍历：只结束挂起标记并同步状态，不当作真实返回执行业务回退
      pendingBack = false;
      clearTimeout(pendingBackTimer);
      sync();
      return;
    }
    if (!isMobileWidth()) return;
    const s = useAppStore.getState();
    const msgNotes = useMessageNotes.getState();
    if (onChatEntry()) {
      if (s.mobile) s.closeMobile();
    } else if (s.modal) {
      // 最上层确认弹窗（如阅读页里的删除确认）先收
      s.closeModal();
    } else if (s.viewer) {
      // 文档批注面板打开时先收面板，再收查看器
      const notes = useDocNotes.getState();
      if (notes.panelOpen) notes.closePanel();
      else s.closeViewer();
    } else if (msgNotes.reader) {
      // 普通消息批注阅读页分层收口：输入编辑器 → 管理列表 → 阅读页；草稿保留
      const active = document.activeElement;
      if (msgNotes.quick) {
        if (active instanceof HTMLElement) active.blur();
        msgNotes.cancelQuick();
      } else if (msgNotes.editing) {
        if (active instanceof HTMLElement) active.blur();
        msgNotes.cancelEditing();
      } else if (msgNotes.reader.panelOpen) {
        msgNotes.setPanelOpen(false);
      } else {
        msgNotes.closeReader();
      }
    } else if (s.settingsOpen) s.closeSettings();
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
  const unsubscribeNotes = useMessageNotes.subscribe(() => {
    const need = needsChatEntry(useAppStore.getState());
    if (need === lastNeed) return;
    lastNeed = need;
    sync();
  });
  window.addEventListener("popstate", onPopState);
  window.addEventListener("resize", onResize);
  return () => {
    clearTimeout(pendingBackTimer);
    window.removeEventListener("popstate", onPopState);
    window.removeEventListener("resize", onResize);
    unsubscribe();
    unsubscribeNotes();
  };
}
