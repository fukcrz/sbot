import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAppStore } from "../../store/appStore";
import { Icon, type IconName } from "../../components/Icon";
import {
  AboutPage,
  AccessPage,
  AppearancePage,
  ChatPage,
  FrpPage,
  GeneralPage,
  KeysPage,
  NoticePage,
  ServersPage,
  StoragePage,
} from "./SettingsPages";

type TabId =
  | "general"
  | "appearance"
  | "chat"
  | "notice"
  | "servers"
  | "access"
  | "frp"
  | "storage"
  | "keys"
  | "about";

const TABS: [TabId, IconName, string][] = [
  ["general", "sliders-horizontal", "常规"],
  ["appearance", "palette", "外观"],
  ["chat", "messages-square", "聊天"],
  ["notice", "bell", "通知"],
  ["servers", "server", "服务器"],
  ["access", "lock", "访问密码"],
  ["frp", "globe", "内网穿透"],
  ["storage", "hard-drive", "文件与存储"],
  ["keys", "keyboard", "快捷键"],
  ["about", "info", "关于"],
];

const PAGES: Record<TabId, () => ReactNode> = {
  general: () => <GeneralPage />,
  appearance: () => <AppearancePage />,
  chat: () => <ChatPage />,
  notice: () => <NoticePage />,
  servers: () => <ServersPage />,
  access: () => <AccessPage />,
  frp: () => <FrpPage />,
  storage: () => <StoragePage />,
  keys: () => <KeysPage />,
  about: () => <AboutPage />,
};

let lastSettingsTab: TabId = "general";

function SettingsDialog() {
  const closeSettings = useAppStore((s) => s.closeSettings);
  const [tab, setTab] = useState<TabId>(lastSettingsTab);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const contentRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [tab]);

  const close = () => {
    const dialog = dialogRef.current;
    if (dialog?.open) dialog.close();
    else closeSettings();
  };

  const selectTab = (next: TabId) => {
    lastSettingsTab = next;
    setTab(next);
  };

  const label = TABS.find((t) => t[0] === tab)?.[2] || "";

  return (
    <dialog
      id="settingsModal"
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClose={() => closeSettings()}
      onClick={(e) => {
        if (e.target === dialogRef.current) close();
      }}
    >
      <header>
        <strong>设置</strong>
        <span className="grow" />
        <button type="button" className="ib" title="关闭" onClick={close}>
          <Icon name="x" />
        </button>
      </header>
      <div className="settingsLayout">
        <nav className="settingsNav">
          {TABS.map(([key, symbol, text]) => (
            <button
              key={key}
              type="button"
              title={text}
              className={key === tab ? "active" : ""}
              data-section={key}
              onClick={() => selectTab(key)}
            >
              <Icon name={symbol} />
              {text}
            </button>
          ))}
        </nav>
        <section id="settingsContent" ref={contentRef}>
          <h2>{label}</h2>
          {PAGES[tab]()}
        </section>
      </div>
    </dialog>
  );
}

export function SettingsModal() {
  const open = useAppStore((s) => s.settingsOpen);
  return open ? <SettingsDialog /> : null;
}
