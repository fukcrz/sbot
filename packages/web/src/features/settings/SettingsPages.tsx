import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../../store/appStore";
import { allBots } from "../../lib/inherit";
import { requestDesktopPermission } from "../../lib/notify";
import type { DesktopPowerConfig, DesktopUpdateConfig, FrpState, SelectOption, ThemeMode } from "../../types";
import type { AuthStatus } from "@sbot/protocol";
import { fetchAuthStatus, logoutCurrentSession } from "../auth/gateState";
import { Icon, type IconName } from "../../components/Icon";
import { desktopHandlesDownloads } from "../../lib/downloadPrefs";
import { BUILD_VERSION, resolveAppVersion } from "../../lib/appVersion";
import { getServerHealth } from "../../api/client";
import { currentServer, serverRef } from "../../store/helpers";
import {
  desktopHandlesWindowPrefs,
  loginItemSupported,
} from "../../lib/desktopWindowPrefs";
import { Avatar } from "../../components/Avatar";
import {
  ChoiceRow,
  MiniScene,
  SettingGroup,
  SettingRow,
  SwitchRow,
  toOptions,
} from "./controls";

const THEMES: [ThemeMode, string][] = [
  ["dark", "深色"],
  ["light", "浅色"],
  ["auto", "跟随系统"],
];

const ACCENTS = ["#66a9ff", "#45b99a", "#e9a15d", "#ee7d9a", "#9c8cf0"];

export function GeneralPage() {
  const store = useAppStore();
  const prefs = store.settings;
  const [launchAvailable, setLaunchAvailable] = useState(false);
  const [updateConfig, setUpdateConfig] = useState<DesktopUpdateConfig | null>(null);
  const [powerConfig, setPowerConfig] = useState<DesktopPowerConfig | null>(null);
  const startupOptions: SelectOption[] = [
    ["", "上次使用的 Bot"],
    ...allBots(store).map((b) => [b.id, b.name] as SelectOption),
  ];
  useEffect(() => {
    let active = true;
    void loginItemSupported().then((supported) => {
      if (active) setLaunchAvailable(supported);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const bridge = window.sbotDesktop;
    if (!bridge?.updateGetConfig) return;
    let active = true;
    void bridge.updateGetConfig().then((result) => {
      if (active && result?.ok && result.config) setUpdateConfig(result.config);
    }).catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const bridge = window.sbotDesktop;
    if (!bridge?.powerGetConfig) return;
    let active = true;
    void bridge.powerGetConfig().then((result) => {
      if (active && result?.ok && result.config) setPowerConfig(result.config);
    }).catch(() => {});
    const offConfig = bridge.onPowerConfigChanged?.((config) => {
      if (active) setPowerConfig(config);
    });
    const offMessage = bridge.onPowerMessage?.((payload) => {
      if (active && payload?.message) useAppStore.getState().showToast(payload.message);
    });
    return () => {
      active = false;
      offConfig?.();
      offMessage?.();
    };
  }, []);

  const savePower = async (next: DesktopPowerConfig, confirmed = false) => {
    const bridge = window.sbotDesktop;
    if (!bridge?.powerSetConfig) return;
    setPowerConfig(next);
    const result = await bridge.powerSetConfig({ config: next, confirmed });
    if (result?.ok && result.config) {
      setPowerConfig(result.config);
    } else {
      useAppStore.getState().showToast(result?.message || "无法修改空闲关机设置");
      void bridge.powerGetConfig?.().then((fresh) => {
        if (fresh?.ok && fresh.config) setPowerConfig(fresh.config);
      }).catch(() => {});
    }
  };

  const togglePower = (checked: boolean) => {
    if (!powerConfig) return;
    if (!checked) {
      void savePower({ ...powerConfig, enabled: false });
      return;
    }
    store.openModal({
      kind: "confirm",
      title: "启用空闲关机",
      text: `在 ${powerConfig.start}–${powerConfig.end} 时段内，键鼠连续空闲 ${powerConfig.idleMinutes} 分钟且所有 Bot/Worker 无任务时，本机将自动关机。`,
      label: "启用",
      reversible: true,
      action: async () => {
        await savePower({ ...powerConfig, enabled: true }, true);
      },
    });
  };

  const changePowerTime = (field: "start" | "end", value: string) => {
    if (!powerConfig) return;
    const next = { ...powerConfig, [field]: value };
    setPowerConfig(next);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return;
    const other = field === "start" ? next.end : next.start;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(other)) return;
    void savePower(next);
  };

  const changePowerIdle = (value: string) => {
    if (!powerConfig) return;
    const minutes = Number(value);
    const next = { ...powerConfig, idleMinutes: minutes };
    setPowerConfig(next);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return;
    void savePower(next);
  };

  const toggleAutoUpdate = async (checked: boolean) => {
    const bridge = window.sbotDesktop;
    if (!bridge?.updateSetConfig) return;
    const result = await bridge.updateSetConfig({ autoInstallIdle: checked });
    if (result?.ok && result.config) {
      setUpdateConfig(result.config);
    } else {
      store.showToast(result?.message || "无法修改更新设置");
    }
  };
  return (
    <>
      <SettingGroup>
        <ChoiceRow
          label="启动时打开"
          prefKey="startup"
          options={startupOptions}
        />
      </SettingGroup>
      {desktopHandlesWindowPrefs() ? (
        <>
          <h4>窗口与启动</h4>
          <SettingGroup>
            {launchAvailable ? (
              <SwitchRow
                label="开机时启动 Sbot"
                prefKey="launch"
                checked={prefs.launch}
              />
            ) : (
              <SettingRow label="开机时启动 Sbot">
                <span className="muted">当前安装不支持</span>
              </SettingRow>
            )}
            <SwitchRow
              label="关闭窗口时最小化到托盘"
              prefKey="minimize"
              checked={prefs.minimize}
            />
          </SettingGroup>
        </>
      ) : null}
      {powerConfig ? (
        <>
          <h4>空闲关机</h4>
          <SettingGroup>
            <label className="settingRow">
              <span className="grow">启用空闲关机</span>
              <input
                className="switch"
                type="checkbox"
                name="idleShutdown"
                checked={powerConfig.enabled}
                disabled={powerConfig.supported === false}
                onChange={(e) => togglePower(e.target.checked)}
              />
            </label>
            {powerConfig.supported === false ? (
              <SettingRow label="当前系统">
                <span className="muted">仅 Windows 桌面客户端支持</span>
              </SettingRow>
            ) : null}
            {powerConfig.backendAvailable === false ? (
              <SettingRow label="本机后端">
                <span className="muted">需由桌面客户端启动本机后端</span>
              </SettingRow>
            ) : null}
            <SettingRow label="生效时段">
              <div className="powerTimeField">
                <input
                  type="time"
                  aria-label="开始时间"
                  value={powerConfig.start}
                  disabled={powerConfig.supported === false}
                  onChange={(e) => changePowerTime("start", e.target.value)}
                />
                <span>–</span>
                <input
                  type="time"
                  aria-label="结束时间"
                  value={powerConfig.end}
                  disabled={powerConfig.supported === false}
                  onChange={(e) => changePowerTime("end", e.target.value)}
                />
              </div>
            </SettingRow>
            <SettingRow label="键鼠连续空闲">
              <div className="powerNumberField">
                <input
                  type="number"
                  aria-label="空闲分钟"
                  min={1}
                  max={1440}
                  value={powerConfig.idleMinutes}
                  disabled={powerConfig.supported === false}
                  onChange={(e) => changePowerIdle(e.target.value)}
                />
                <span>分钟</span>
              </div>
            </SettingRow>
          </SettingGroup>
        </>
      ) : null}
      {updateConfig ? (
        <>
          <h4>更新</h4>
          <SettingGroup>
            {updateConfig.canAutoInstall ? (
              <>
                <label className="settingRow">
                  <span className="grow">空闲时自动安装更新</span>
                  <input
                    className="switch"
                    type="checkbox"
                    name="autoInstallIdle"
                    checked={updateConfig.autoInstallIdle}
                    onChange={(e) => void toggleAutoUpdate(e.target.checked)}
                  />
                </label>
                <SettingRow label="立即更新重启">
                  <span className="muted">/update-restart</span>
                </SettingRow>
              </>
            ) : (
              <SettingRow label="空闲时自动安装更新">
                <span className="muted">
                  {updateConfig.message || "仅安装版支持"}
                </span>
              </SettingRow>
            )}
            {updateConfig.canAutoInstall ? null : (
              <SettingRow label="手动更新">
                <a
                  className="aboutLink"
                  href="https://github.com/fukcrz/sbot/releases/latest"
                  target="_blank"
                  rel="noreferrer"
                >
                  下载最新版本
                </a>
              </SettingRow>
            )}
          </SettingGroup>
        </>
      ) : null}
    </>
  );
}

function AccentSwatches() {
  const store = useAppStore();
  const prefs = store.settings;
  return (
    <div className="swatchRow">
      {ACCENTS.map((c) => (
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
      ))}
    </div>
  );
}

export function AppearancePage() {
  const store = useAppStore();
  const prefs = store.settings;
  const theme = store.theme;
  const previewBot = store.servers[0]?.bots[0];
  return (
    <>
      <h4>主题</h4>
      <div className="themes">
        {THEMES.map(([v, label]) => (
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
      <SettingGroup>
        <SettingRow label="强调色">
          <AccentSwatches />
        </SettingRow>
        <ChoiceRow
          label="界面缩放"
          prefKey="zoom"
          options={["90", "100", "110", "125"].map(
            (v): SelectOption => [v, v + "%"],
          )}
        />
        <ChoiceRow
          label="聊天字号"
          prefKey="size"
          options={toOptions(["14px", "15px", "16px", "18px"])}
        />
      </SettingGroup>
      <div className="preview">
        {previewBot && <Avatar bot={previewBot} />}
        <div className="bubble">周末想怎么安排？</div>
      </div>
    </>
  );
}

export function ChatPage() {
  const prefs = useAppStore((s) => s.settings);
  return (
    <SettingGroup>
      <ChoiceRow
        label="发送快捷键"
        prefKey="send"
        options={[
          ["enter", "Enter"],
          ["ctrl", "Ctrl / ⌘ + Enter"],
        ]}
      />
      <ChoiceRow
        label="图片尺寸"
        prefKey="images"
        options={toOptions(["紧凑", "标准", "大图"])}
      />
      <SwitchRow
        label="显示消息时间"
        prefKey="timestamps"
        checked={prefs.timestamps}
      />
      <SwitchRow
        label="紧凑消息间距"
        prefKey="compact"
        checked={!!prefs.compact}
      />
      <SwitchRow label="代码自动换行" prefKey="wrap" checked={prefs.wrap} />
    </SettingGroup>
  );
}

export function NoticePage() {
  const prefs = useAppStore((s) => s.settings);
  return (
    <SettingGroup>
      <SwitchRow
        label="桌面通知"
        prefKey="desktop"
        checked={prefs.desktop}
        onChange={(checked) => {
          if (checked) requestDesktopPermission();
        }}
      />
      <SwitchRow label="消息提示音" prefKey="sound" checked={!!prefs.sound} />
      <SwitchRow
        label="显示消息预览"
        prefKey="preview"
        checked={!!prefs.preview}
      />
      <SwitchRow label="免打扰" prefKey="quiet" checked={!!prefs.quiet} />
    </SettingGroup>
  );
}

type ServerAction = [string, IconName, string, boolean, () => void];

function ServerRow({
  server,
  index,
  total,
}: {
  server: {
    id: string;
    name: string;
    url: string;
    local: boolean;
    online?: boolean;
  };
  index: number;
  total: number;
}) {
  const store = useAppStore();
  const editAction: ServerAction = [
    "edit-server",
    "pencil",
    "编辑",
    false,
    () => store.openModal({ kind: "edit-server", serverId: server.id }),
  ];
  const actions: ServerAction[] = server.local
    ? []
    : [
        [
          "up",
          "arrow-up",
          "上移",
          index <= 1,
          () => store.moveServer(server.id, -1),
        ],
        [
          "down",
          "arrow-down",
          "下移",
          index === total - 1,
          () => store.moveServer(server.id, 1),
        ],
        [
          "connect",
          "refresh-cw",
          "重新连接",
          false,
          () => {
            void store.connectServer(server.id);
          },
        ],
        editAction,
      ];
  return (
    <div className="settingRow serverRow">
      <Icon name={server.local ? "monitor" : "server"} />
      <span className="grow">
        {server.name}
        <small>{server.local ? window.location.origin : server.url}</small>
      </span>
      <small>{server.online === false ? "离线" : "已连接"}</small>
      <span className="serverRowActions">
        {actions.map(([act, symbol, title, disabled, action]) => (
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
      </span>
    </div>
  );
}

export function ServersPage() {
  const store = useAppStore();
  return (
    <>
      <SettingGroup>
        {store.servers.map((s, i) => (
          <ServerRow
            key={s.id}
            server={s}
            index={i}
            total={store.servers.length}
          />
        ))}
      </SettingGroup>
      <button
        className="secondary"
        type="button"
        onClick={() => store.openModal({ kind: "edit-server" })}
      >
        <Icon name="plus" />
        添加服务器
      </button>
    </>
  );
}

export function StoragePage() {
  const store = useAppStore();
  const prefs = store.settings;
  return (
    <>
      <SettingGroup>
        <SettingRow label="Bot 附件目录">
          <span className="muted">Bot 目录 / files</span>
        </SettingRow>
        <SwitchRow
          label="复制本机文件到 Bot 附件目录"
          prefKey="copyFiles"
          checked={prefs.copyFiles}
        />
      </SettingGroup>
      {desktopHandlesDownloads() ? (
        <SettingGroup>
          <SettingRow label="下载位置">
            <button
              className="secondary cut"
              type="button"
              onClick={() => store.openModal({ kind: "download-path" })}
            >
              {prefs.path}
            </button>
          </SettingRow>
          <SwitchRow label="下载前询问保存位置" prefKey="ask" checked={prefs.ask} />
        </SettingGroup>
      ) : null}
    </>
  );
}

const shortcutRows = (sendMode: string, mod: string): [string, string][] => [
  ["搜索对话", `${mod} K`],
  ["新建 Bot", `${mod} N`],
  ["折叠侧栏", `${mod} B`],
  ["打开设置", `${mod} ,`],
  ["聚焦输入框", `${mod} I`],
  ["发送消息", sendMode === "ctrl" ? `${mod} Enter` : "Enter"],
  ["换行", sendMode === "ctrl" ? "Enter" : "Shift Enter"],
  ["切换 Bot", "Alt ↑ / ↓"],
];

export function KeysPage() {
  const sendMode = useAppStore((s) => s.settings.send);
  const mod = clientPlatform() === "macOS" ? "⌘" : "Ctrl";
  return (
    <SettingGroup>
      {shortcutRows(sendMode, mod).map(([label, key]) => (
        <SettingRow label={label} key={label}>
          <kbd>{key}</kbd>
        </SettingRow>
      ))}
    </SettingGroup>
  );
}

/** 后端宿主系统名：只按后端 `process.platform` 归一，不读访问端浏览器信息 */
function hostPlatformText(platform: string | undefined): string {
  switch (platform) {
    case "win32":
      return "Windows";
    case "darwin":
      return "macOS";
    case "linux":
      return "Linux";
    case "android":
      return "Android";
    case "freebsd":
      return "FreeBSD";
    default:
      return platform || "未知";
  }
}

function clientPlatform(): string {
  const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } })
    .userAgentData;
  const raw = uaData?.platform || navigator.platform || "";
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return "Android";
  if (/iPhone|iPad|iPod/i.test(ua)) return "iOS";
  if (/Win/i.test(raw)) return "Windows";
  if (/Mac/i.test(raw)) return "macOS";
  if (/CrOS/i.test(raw)) return "ChromeOS";
  if (/Linux/i.test(raw)) return "Linux";
  return raw;
}

export function AboutPage() {
  const [version, setVersion] = useState(BUILD_VERSION);
  const [platform, setPlatform] = useState<string>("");
  useEffect(() => {
    let active = true;
    void resolveAppVersion().then((resolved) => {
      if (active) setVersion(resolved);
    });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    const server = currentServer(useAppStore.getState());
    if (!server) return;
    void getServerHealth(serverRef(server)).then((health) => {
      if (active) setPlatform(hostPlatformText(health.platform));
    }).catch(() => {
      if (active) setPlatform(hostPlatformText(undefined));
    });
    return () => {
      active = false;
    };
  }, []);
  return (
    <>
      <div className="aboutBrand">
        <img className="brandIcon" src="/icon.webp" alt="" />
        <strong>Sbot</strong>
      </div>
      <SettingGroup>
        <SettingRow label="版本">{version}</SettingRow>
        <SettingRow label="运行环境">{platform || "…"}</SettingRow>
        <SettingRow label="GitHub">
          <a
            className="aboutLink"
            href="https://github.com/fukcrz/sbot"
            target="_blank"
            rel="noreferrer"
          >
            github.com/fukcrz/sbot
          </a>
        </SettingRow>
      </SettingGroup>
    </>
  );
}

const FRP_STATE_TEXT: Record<FrpState, string> = {
  idle: "未启动",
  starting: "连接中…",
  running: "运行中",
  error: "出错",
};

export function FrpPage() {
  const frp = useAppStore((s) => s.frp);
  const loadFrp = useAppStore((s) => s.loadFrp);
  const saveFrp = useAppStore((s) => s.saveFrp);
  const startFrp = useAppStore((s) => s.startFrp);
  const stopFrp = useAppStore((s) => s.stopFrp);
  const showToast = useAppStore((s) => s.showToast);

  const [server, setServer] = useState("");
  const [token, setToken] = useState("");
  const [clearToken, setClearToken] = useState(false);
  const [remotePort, setRemotePort] = useState("");
  const [frpcPath, setFrpcPath] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const hydrated = useRef(false);
  const logRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    void loadFrp();
  }, [loadFrp]);

  useEffect(() => {
    if (!frp || hydrated.current) return;
    hydrated.current = true;
    setServer(frp.server ?? "");
    setRemotePort(frp.remotePort !== undefined ? String(frp.remotePort) : "");
    setFrpcPath(frp.frpcPath ?? "");
    setEnabled(frp.enabled);
  }, [frp]);

  const logs = frp?.logs ?? [];
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs.length]);

  const stateText = !frp
    ? "加载中…"
    : !frp.configured
      ? "未配置"
      : FRP_STATE_TEXT[frp.state];
  const active = frp?.state === "running" || frp?.state === "starting";

  const save = async () => {
    if (busy) return;
    const portText = remotePort.trim();
    let portValue: number | null = null;
    if (portText !== "") {
      const n = Number(portText);
      if (!Number.isInteger(n) || n < 1 || n > 65535) {
        showToast("远程端口必须是 1–65535 的整数");
        return;
      }
      portValue = n;
    }
    setBusy(true);
    const saved = await saveFrp({
      server: server.trim(),
      ...(clearToken ? { token: null } : token.trim() === "" ? {} : { token: token.trim() }),
      remotePort: portValue,
      frpcPath: frpcPath.trim() === "" ? null : frpcPath.trim(),
      enabled,
    });
    if (saved) {
      setToken("");
      setClearToken(false);
      hydrated.current = true;
      setServer(saved.server ?? "");
      setRemotePort(saved.remotePort !== undefined ? String(saved.remotePort) : "");
      setFrpcPath(saved.frpcPath ?? "");
      setEnabled(saved.enabled);
    }
    setBusy(false);
  };

  const copyUrl = () => {
    if (!frp?.url) return;
    void navigator.clipboard
      .writeText(frp.url)
      .then(() => showToast("公网地址已复制"))
      .catch(() => showToast("复制失败"));
  };

  return (
    <>
      {frp && !frp.authRequired ? (
        <div className="frpWarning">
          <Icon name="info" />
          <span>
            后端未设置访问密码：经内网穿透暴露到公网后没有访问鉴权。对外开放前请先设置访问密码。
          </span>
        </div>
      ) : null}

      <SettingGroup>
        <SettingRow label="状态">
          <span className={`frpState frpState-${frp?.state ?? "idle"}${frp && !frp.configured ? " unconfigured" : ""}`}>
            {stateText}
          </span>
        </SettingRow>
        {frp?.error ? (
          <SettingRow label="错误">
            <span className="frpError">{frp.error}</span>
          </SettingRow>
        ) : null}
        {frp?.state === "running" && frp.url ? (
          <SettingRow label="公网地址" className="frpUrlRow">
            <span className="frpUrl">
              <code>{frp.url}</code>
              <button className="ib" type="button" title="复制" onClick={copyUrl}>
                <Icon name="copy" />
              </button>
              <a
                className="ib frpOpen"
                href={frp.url}
                target="_blank"
                rel="noreferrer"
                title="打开"
              >
                <Icon name="globe" />
              </a>
            </span>
          </SettingRow>
        ) : null}
      </SettingGroup>

      <h4>连接配置</h4>
      <SettingGroup>
        <SettingRow label="frps 服务器地址">
          <div className="frpField">
            <input
              className="frpInput"
              value={server}
              placeholder="frps.example.com:7000"
              onChange={(e) => setServer(e.target.value)}
            />
          </div>
        </SettingRow>
        <SettingRow label="Token">
          <div className="frpField">
            <div className="frpTokenRow">
              <input
                className="frpInput"
                type="password"
                autoComplete="off"
                value={token}
                placeholder={frp?.hasToken ? "已设置，留空保持不变" : "可选"}
                onChange={(e) => {
                  setToken(e.target.value);
                  setClearToken(false);
                }}
              />
              {frp?.hasToken ? (
                <button
                  type="button"
                  className="secondary frpClear"
                  onClick={() => {
                    setToken("");
                    setClearToken((v) => !v);
                  }}
                >
                  {clearToken ? "取消清除" : "清除"}
                </button>
              ) : null}
            </div>
            {clearToken ? <small>保存后将清除已设置的 Token</small> : null}
          </div>
        </SettingRow>
        <SettingRow label="远程端口">
          <div className="frpField">
            <input
              className="frpInput"
              inputMode="numeric"
              value={remotePort}
              placeholder="留空 = 与本地端口相同"
              onChange={(e) => setRemotePort(e.target.value)}
            />
          </div>
        </SettingRow>
        <SettingRow label="frpc 可执行文件">
          <div className="frpField">
            <input
              className="frpInput"
              value={frpcPath}
              placeholder="frpc 的绝对路径，如 C:\Tools\frpc.exe"
              onChange={(e) => setFrpcPath(e.target.value)}
            />
            <small>frpc 二进制需自行下载提供，Sbot 不会自动下载或内置。</small>
          </div>
        </SettingRow>
        <label className="settingRow">
          <span className="grow">后端启动时自动启动</span>
          <input
            className="switch"
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
        </label>
      </SettingGroup>

      <div className="frpActions">
        <button className="secondary" type="button" disabled={busy} onClick={() => void save()}>
          保存配置
        </button>
        {active ? (
          <button className="secondary" type="button" onClick={() => void stopFrp()}>
            <Icon name="square" />
            停止
          </button>
        ) : (
          <button className="secondary" type="button" onClick={() => void startFrp()}>
            <Icon name="play" />
            启动
          </button>
        )}
      </div>

      <details className="frpLogsBox">
        <summary>运行日志（{logs.length}）</summary>
        <pre className="frpLogs" ref={logRef}>
          {logs.length === 0
            ? "暂无日志"
            : logs
                .map((entry) => `${new Date(entry.t).toLocaleTimeString()}  ${entry.line}`)
                .join("\n")}
        </pre>
      </details>
    </>
  );
}

const AUTH_MODE_TEXT: Record<AuthStatus["mode"], string> = {
  open: "未设置",
  password: "已设置",
  environment: "由环境变量 SBOT_SECRET 管理",
  locked: "配置损坏",
};

export function AccessPage() {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [machineToken, setMachineToken] = useState("");
  const clearDialog = useRef<HTMLDialogElement>(null);

  const load = async () => {
    const bridge = window.sbotDesktop;
    if (bridge?.authGetStatus) {
      const result = await bridge.authGetStatus();
      if (result.ok && result.status) {
        setStatus(result.status);
        return;
      }
    }
    try {
      setStatus(await fetchAuthStatus());
    } catch {
      setError("无法读取访问密码状态");
    }
  };

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    const dialog = clearDialog.current;
    if (!dialog) return;
    if (clearOpen && !dialog.open) dialog.showModal();
    if (!clearOpen && dialog.open) dialog.close();
  }, [clearOpen]);

  const closeForm = () => {
    setFormOpen(false);
    setPassword("");
    setConfirmPassword("");
    setError("");
  };

  const savePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (password.length === 0) {
      setError("请输入访问密码");
      return;
    }
    if (password !== confirmPassword) {
      setError("两次输入的密码不一致");
      return;
    }
    const bridge = window.sbotDesktop;
    if (!bridge?.authSetPassword) {
      setError("请在 Sbot 桌面端修改访问密码");
      return;
    }
    setBusy(true);
    setError("");
    const result = await bridge.authSetPassword(password);
    setBusy(false);
    if (!result.ok) {
      setError(result.message || "操作失败，请重试");
      return;
    }
    closeForm();
    setMachineToken("");
    if (result.status) setStatus(result.status);
    useAppStore.getState().showToast(status?.mode === "password" ? "访问密码已修改" : "访问密码已设置");
  };

  const clearPassword = async () => {
    const bridge = window.sbotDesktop;
    if (!bridge?.authClearPassword || busy) return;
    setBusy(true);
    setError("");
    const result = await bridge.authClearPassword();
    setBusy(false);
    setClearOpen(false);
    if (!result.ok) {
      setError(result.message || "操作失败，请重试");
      return;
    }
    closeForm();
    setMachineToken("");
    if (result.status) setStatus(result.status);
    useAppStore.getState().showToast("访问密码已清除");
  };

  const createMachineToken = async () => {
    const bridge = window.sbotDesktop;
    if (!bridge?.authCreateMachineToken || busy) return;
    setBusy(true);
    setError("");
    const result = await bridge.authCreateMachineToken("服务器");
    setBusy(false);
    if (!result.ok) {
      setError(result.message || "操作失败，请重试");
      return;
    }
    setMachineToken(result.token || "");
    if (status && result.count !== undefined) setStatus({ ...status, machineTokenCount: result.count });
  };

  const logout = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await logoutCurrentSession();
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "退出失败，请重试");
      setBusy(false);
    }
  };

  if (!status) {
    return <>{error ? <p className="authError" role="alert">{error}</p> : <SettingRow label="访问密码"><span className="muted">加载中…</span></SettingRow>}</>;
  }

  const hasPassword = status.mode === "password" || status.mode === "locked";
  const canManage = status.canManage && status.mode !== "environment";
  const collapsedError = error && !formOpen;
  return (
    <>
      <SettingGroup>
        <SettingRow label="访问密码">
          <span className={status.mode === "locked" ? "frpError" : "muted"}>{AUTH_MODE_TEXT[status.mode]}</span>
        </SettingRow>
        {canManage ? (
          <SettingRow label={hasPassword ? "修改访问密码" : "设置访问密码"}>
            <button
              className="secondary"
              type="button"
              disabled={busy}
              aria-expanded={formOpen}
              onClick={() => {
                if (formOpen) {
                  closeForm();
                } else {
                  setError("");
                  setFormOpen(true);
                }
              }}
            >
              {formOpen ? "收起" : hasPassword ? "修改" : "设置"}
            </button>
          </SettingRow>
        ) : null}
        {canManage && formOpen ? (
          <form className="accessForm" onSubmit={savePassword}>
            <label className="authField">
              <span>{hasPassword ? "新访问密码" : "访问密码"}</span>
              <input
                type="password"
                name="newPassword"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy}
              />
            </label>
            <label className="authField">
              <span>确认访问密码</span>
              <input
                type="password"
                name="confirmPassword"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                disabled={busy}
              />
            </label>
            {error ? <p className="authError" role="alert">{error}</p> : null}
            <div className="accessActions">
              <button className="secondary" type="button" disabled={busy} onClick={closeForm}>取消</button>
              <button className="primary" type="submit" disabled={busy}>{hasPassword ? "修改密码" : "设置密码"}</button>
            </div>
          </form>
        ) : null}
        {canManage && hasPassword ? (
          <SettingRow label="清除访问密码">
            <button className="secondary" type="button" disabled={busy} onClick={() => setClearOpen(true)}>清除</button>
          </SettingRow>
        ) : null}
        {status.canLogout ? (
          <SettingRow label="本设备登录">
            <button className="secondary" type="button" disabled={busy} onClick={() => void logout()}>退出此设备</button>
          </SettingRow>
        ) : null}
      </SettingGroup>

      {collapsedError ? <p className="authError" role="alert">{error}</p> : null}

      {status.mode === "password" ? (
        <SettingGroup>
          <SettingRow label="服务器令牌">
            <span className="muted">{status.machineTokenCount} 个</span>
          </SettingRow>
          {canManage ? (
            <SettingRow label="生成服务器令牌">
              <button className="secondary" type="button" disabled={busy} onClick={() => void createMachineToken()}>生成</button>
            </SettingRow>
          ) : null}
          {machineToken ? (
            <div className="accessMachine">
              <p>令牌只显示一次，用于其他 Sbot 服务器连接本机。</p>
              <div className="accessToken">
                <code>{machineToken}</code>
                <button
                  className="ib"
                  type="button"
                  title="复制"
                  onClick={() => void navigator.clipboard.writeText(machineToken).then(() => useAppStore.getState().showToast("令牌已复制"))}
                >
                  <Icon name="copy" />
                </button>
              </div>
            </div>
          ) : null}
        </SettingGroup>
      ) : null}

      {status.mode !== "environment" && !status.canManage ? (
        <p className="muted">请在 Sbot 桌面端修改访问密码。</p>
      ) : null}

      <dialog
        ref={clearDialog}
        className="accessClearDialog"
        onCancel={(e) => {
          e.preventDefault();
          setClearOpen(false);
        }}
        onClose={(e) => {
          e.stopPropagation();
          setClearOpen(false);
        }}
        onClick={(e) => {
          if (e.target === clearDialog.current) setClearOpen(false);
        }}
      >
        <strong>清除访问密码？</strong>
        <p>清除后此服务可免密码访问，所有设备上的登录立即失效，经内网穿透的访问也不再要求密码。</p>
        <div className="accessActions">
          <button className="secondary" type="button" onClick={() => setClearOpen(false)}>取消</button>
          <button className="primary destructive" type="button" disabled={busy} onClick={() => void clearPassword()}>清除</button>
        </div>
      </dialog>
    </>
  );
}
