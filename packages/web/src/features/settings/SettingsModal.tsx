import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../../store/appStore";
import { allBots } from "../../lib/inherit";
import type { SelectOption, SettingsPrefs, ThemeMode } from "../../types";
import { Icon, type IconName } from "../../components/Icon";
import { Avatar } from "../../components/Avatar";
import { CustomSelect } from "../../components/CustomSelect";

type TabId =
  | "general"
  | "appearance"
  | "chat"
  | "notice"
  | "servers"
  | "storage"
  | "keys"
  | "about";

const tabs: [TabId, IconName, string][] = [
  ["general", "sliders-horizontal", "常规"],
  ["appearance", "palette", "外观"],
  ["chat", "messages-square", "聊天"],
  ["notice", "bell", "通知"],
  ["servers", "server", "服务器"],
  ["storage", "hard-drive", "文件与存储"],
  ["keys", "keyboard", "快捷键"],
  ["about", "info", "关于"],
];

let lastSettingsTab: TabId = "general";

function MiniScene({ kind }: { kind: "dark" | "light" }) {
  return (
    <div className={`miniScene ${kind}`}>
      <span className="mSide" />
      <span className="mChat">
        <i />
        <i />
        <i />
      </span>
      <span className="mPanel" />
    </div>
  );
}

function Row({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="settingRow">
      <span className="grow">{label}</span>
      {children}
    </div>
  );
}

const toOptions = (values: string[]): SelectOption[] =>
  values.map((v) => [v, v] as SelectOption);

function SettingsDialog() {
  const store = useAppStore();
  const prefs = store.settings;
  const theme = store.theme;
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
    else store.closeSettings();
  };

  const selectTab = (next: TabId) => {
    lastSettingsTab = next;
    setTab(next);
  };

  const previewBot = store.servers[0]?.bots[0];

  const switchRow = (
    label: string,
    key: keyof typeof prefs,
    value: boolean,
  ) => (
    <label className="settingRow">
      <span className="grow">{label}</span>
      <input
        className="switch"
        type="checkbox"
        name={key}
        checked={value}
        onChange={(e) =>
          store.updatePrefs({ [key]: e.target.checked } as Partial<SettingsPrefs>)
        }
      />
    </label>
  );

  const choiceRow = (
    label: string,
    key: keyof typeof prefs,
    options: SelectOption[],
  ) => (
    <Row label={label}>
      <CustomSelect
        label={label}
        options={options}
        value={String(prefs[key] ?? "")}
        onChange={(v) =>
          store.updatePrefs({ [key]: v } as Partial<SettingsPrefs>)
        }
      />
    </Row>
  );

  const group = (content: React.ReactNode) => (
    <div className="settingGroup">{content}</div>
  );

  const startupOptions: SelectOption[] = [
    ["", "上次使用的 Bot"],
    ...allBots(store).map(
      (b) => [b.id, b.name] as SelectOption,
    ),
  ];

  const pages: Record<TabId, () => React.ReactNode> = {
    general: () => (
      <>
        {group(
          <>
            {choiceRow("界面语言", "language", [
              ["zh", "简体中文"],
              ["system", "跟随系统"],
            ])}
            {choiceRow("启动时打开", "startup", startupOptions)}
          </>,
        )}
        <h4>窗口与启动</h4>
        {group(
          <>
            {switchRow("开机时启动 Sbot", "launch", prefs.launch)}
            {switchRow(
              "关闭窗口时最小化到托盘",
              "minimize",
              prefs.minimize,
            )}
            {switchRow("窗口置顶", "top", !!prefs.top)}
          </>,
        )}
      </>
    ),
    appearance: () => (
      <>
        <h4>主题</h4>
        <div className="themes">
          {(
            [
              ["dark", "深色"],
              ["light", "浅色"],
              ["auto", "跟随系统"],
            ] as [ThemeMode, string][]
          ).map(([v, label]) => (
            <button
              key={v}
              type="button"
              data-theme={v}
              aria-pressed={theme === v}
              onClick={() => store.setTheme(v)}
            >
              <div className="mini">
                {v === "auto" ? (
                  <>
                    <MiniScene kind="light" />
                    <MiniScene kind="dark" />
                  </>
                ) : (
                  <MiniScene kind={v} />
                )}
              </div>
              <span>
                {label}
                {theme === v && <Icon name="circle-check" />}
              </span>
            </button>
          ))}
        </div>
        {group(
          <>
            <Row label="强调色">
              <div className="swatchRow">
                {["#66a9ff", "#45b99a", "#e9a15d", "#ee7d9a", "#9c8cf0"].map(
                  (c) => (
                    <button
                      key={c}
                      type="button"
                      className={`swatch${prefs.accent === c ? " selected" : ""}`}
                      aria-label={c}
                      style={{ "--color": c } as React.CSSProperties}
                      data-accent={c}
                      onClick={() => store.updatePrefs({ accent: c })}
                    >
                      {prefs.accent === c && <Icon name="check" />}
                    </button>
                  ),
                )}
              </div>
            </Row>
            {choiceRow(
              "界面缩放",
              "zoom",
              ["90", "100", "110", "125"].map(
                (v): SelectOption => [v, v + "%"],
              ),
            )}
            {choiceRow(
              "聊天字号",
              "size",
              toOptions(["14px", "15px", "16px", "18px"]),
            )}
          </>,
        )}
        <div className="preview">
          {previewBot && <Avatar bot={previewBot} />}
          <div className="bubble">周末想怎么安排？</div>
        </div>
      </>
    ),
    chat: () =>
      group(
        <>
          {choiceRow("发送快捷键", "send", [
            ["enter", "Enter"],
            ["ctrl", "Ctrl / ⌘ + Enter"],
          ])}
          {choiceRow("图片尺寸", "images", toOptions(["紧凑", "标准", "大图"]))}
          {switchRow("显示消息时间", "timestamps", prefs.timestamps)}
          {switchRow("紧凑消息间距", "compact", !!prefs.compact)}
          {switchRow("代码自动换行", "wrap", prefs.wrap)}
        </>,
      ),
    notice: () =>
      group(
        <>
          {switchRow("桌面通知", "desktop", prefs.desktop)}
          {switchRow("消息提示音", "sound", !!prefs.sound)}
          {switchRow("显示消息预览", "preview", !!prefs.preview)}
          {switchRow("免打扰", "quiet", !!prefs.quiet)}
        </>,
      ),
    servers: () => (
      <>
        {group(
          store.servers.map((s, i) => (
            <div className="settingRow serverRow" key={s.id}>
              <Icon name={s.url === "127.0.0.1" ? "monitor" : "server"} />
              <span className="grow">
                {s.name}
                <small>{s.url}</small>
              </span>
              <small>{s.online === false ? "离线" : "已连接"}</small>
              {(
                [
                  ["up", "arrow-up", "上移", i === 0, () => store.moveServer(s.id, -1)],
                  [
                    "down",
                    "arrow-down",
                    "下移",
                    i === store.servers.length - 1,
                    () => store.moveServer(s.id, 1),
                  ],
                  [
                    "connect",
                    "refresh-cw",
                    "重新连接",
                    false,
                    () => store.connectServer(s.id),
                  ],
                  [
                    "edit-server",
                    "pencil",
                    "编辑",
                    false,
                    () => store.openModal({ kind: "edit-server", serverId: s.id }),
                  ],
                ] as [string, IconName, string, boolean, () => void][]
              ).map(([act, symbol, title, disabled, action]) => (
                <button
                  key={act}
                  className="ib"
                  type="button"
                  data-act={act}
                  title={title}
                  disabled={disabled}
                  onClick={action}
                >
                  <Icon name={symbol} />
                </button>
              ))}
            </div>
          )),
        )}
        <button
          className="secondary"
          type="button"
          onClick={() => store.openModal({ kind: "edit-server" })}
        >
          <Icon name="plus" />
          添加服务器
        </button>
      </>
    ),
    storage: () => (
      <>
        {group(
          <>
            <Row label="Bot 附件目录">
              <span className="muted">Bot 目录 / files</span>
            </Row>
            {switchRow("复制本机文件到 Bot 附件目录", "copyFiles", prefs.copyFiles)}
          </>,
        )}
        {group(
          <>
            <Row label="下载位置">
              <button
                className="secondary cut"
                type="button"
                onClick={() => store.openModal({ kind: "download-path" })}
              >
                {prefs.path}
              </button>
            </Row>
            {switchRow("下载前询问保存位置", "ask", prefs.ask)}
            <Row label={`临时缓存 · ${prefs.cache}`}>
              <button
                className="secondary"
                type="button"
                onClick={() =>
                  store.confirmDelete(
                    "清除缓存？",
                    "将删除临时图片和文件缓存。",
                    () => store.updatePrefs({ cache: "0 MB" }),
                  )
                }
              >
                清除缓存
              </button>
            </Row>
          </>,
        )}
      </>
    ),
    keys: () =>
      group(
        [
          ["搜索对话", "Ctrl K"],
          ["新建 Bot", "Ctrl N"],
          ["折叠侧栏", "Ctrl B"],
          ["打开设置", "Ctrl ,"],
          ["聚焦输入框", "Ctrl I"],
          ["发送消息", prefs.send === "ctrl" ? "Ctrl Enter" : "Enter"],
          ["换行", "Shift Enter"],
          ["切换 Bot", "Alt ↑ / ↓"],
        ].map(([label, key]) => (
          <Row label={label} key={label}>
            <kbd>{key}</kbd>
          </Row>
        )),
      ),
    about: () => (
      <>
        <div className="aboutBrand">
          <img className="brandIcon" src="/icon.webp" alt="" />
          <strong>Sbot</strong>
        </div>
        {group(
          <>
            <Row label="版本">0.1.0</Row>
            <Row label="运行环境">{navigator.platform}</Row>
            {switchRow("启动时检查更新", "updates", prefs.updates)}
          </>,
        )}
        <button
          className="secondary"
          type="button"
          onClick={() => store.showToast("已是最新版本")}
        >
          检查更新
        </button>
      </>
    ),
  };

  const label = tabs.find((t) => t[0] === tab)?.[2] || "";

  return (
    <dialog
      id="settingsModal"
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClose={() => store.closeSettings()}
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
          {tabs.map(([key, symbol, text]) => (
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
          {pages[tab]()}
        </section>
      </div>
    </dialog>
  );
}

export function SettingsModal() {
  const open = useAppStore((s) => s.settingsOpen);
  return open ? <SettingsDialog /> : null;
}
