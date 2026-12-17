import type { IconName } from "../../components/Icon";
import { Icon } from "../../components/Icon";
import type { AppState } from "../../store/appStore";
import type { InputModality } from "../../types";

export const coreMemory: Record<string, string> = {
  "USER.md": "用户画像",
  "MEMORY.md": "长期记忆",
};
export const SKILL_ENTRY = "SKILL.md";

export const levels: [string, string][] = [
  ["off", "关闭"],
  ["low", "低"],
  ["medium", "中"],
  ["high", "高"],
  ["xhigh", "极高"],
  ["max", "最高"],
];
export const levelLabel = (value: string) =>
  levels.find(([v]) => v === value)?.[1] || value;

export const formatContext = (value: number) =>
  value >= 1000000 && value % 1000000 === 0
    ? `${value / 1000000}M`
    : value >= 1000 && value % 1000 === 0
      ? `${value / 1000}K`
      : String(value);

export const modalityLabel = (modalities: InputModality[]) =>
  modalities.includes("image") ? "文本、图片" : "文本";

export function Row({
  symbol,
  title,
  value,
  onClick,
}: {
  symbol: IconName;
  title: string;
  value?: string | number;
  onClick: () => void;
}) {
  return (
    <button type="button" className="row" onClick={onClick}>
      <Icon name={symbol} />
      <span className="grow">{title}</span>
      <span className="muted">{value}</span>
      <Icon name="chevron-right" />
    </button>
  );
}

export function FileRow({
  path,
  title,
  subtitle,
  glyph = "file-text",
  onClick,
}: {
  path: string;
  title: string;
  subtitle?: string;
  glyph?: IconName;
  onClick: () => void;
}) {
  return (
    <button type="button" className="row" data-path={path} onClick={onClick}>
      <Icon name={glyph} />
      <span className="grow" style={{ overflowWrap: "anywhere" }}>
        {title}
        {subtitle ? <small>{subtitle}</small> : null}
      </span>
      <Icon name="chevron-right" />
    </button>
  );
}

export function addButton(label: string, onClick: () => void) {
  return (
    <button type="button" className="secondary full" onClick={onClick}>
      <Icon name="plus" /> {label}
    </button>
  );
}

/** Directories are derived from relative paths; there are no empty directory records. */
export function FileTree({
  paths,
  onOpen,
}: {
  paths: string[];
  onOpen: (path: string) => void;
}) {
  const root = new Map<string, any>();
  for (const path of paths) {
    const parts = path.split("/");
    const filename = parts.pop()!;
    let folder = root;
    for (const part of parts) {
      const key = part + "/";
      if (!folder.has(key)) folder.set(key, new Map());
      folder = folder.get(key);
    }
    folder.set(filename, path);
  }
  const renderRows = (folder: Map<string, any>, depth: number): React.ReactNode =>
    [...folder].map(([name, child]) => {
      if (typeof child === "string")
        return (
          <FileRow
            key={child}
            path={child}
            title={name}
            onClick={() => onOpen(child)}
          />
        );
      return (
        <details key={name} open className="treeFolder">
          <summary>
            <Icon name="chevron-down" />
            <span>{name.slice(0, -1)}</span>
          </summary>
          <div style={{ paddingLeft: `${depth < 4 ? 14 : 0}px` }}>
            {renderRows(child, depth + 1)}
          </div>
        </details>
      );
    });
  return <div className="group tree">{renderRows(root, 0)}</div>;
}

/** Closes the panel, prefills the bot chat prompt, and focuses it. */
export function askBotInChat(
  state: AppState,
  botId: string,
  draft: string,
  text: string,
) {
  const trimmed = draft.replace(/\s+$/, "");
  const next = trimmed
    ? trimmed.split("\n").includes(text)
      ? trimmed
      : `${trimmed}\n${text}`
    : text;
  state.setBotDraft(botId, next);
  state.closePanel();
  requestAnimationFrame(() => {
    const box = document.getElementById("prompt");
    if (!(box instanceof HTMLTextAreaElement)) return;
    box.focus();
    box.setSelectionRange(next.length, next.length);
  });
}
