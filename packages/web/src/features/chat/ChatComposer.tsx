import type { ReactNode } from "react";
import { useAppStore } from "../../store/appStore";
import { fileKind, fileURL, formatFileSize } from "../../lib/utils";
import { Icon, type IconName } from "../../components/Icon";
import { ComposerNotice, ComposerQuote, ComposerToolbar } from "./ComposerParts";
import { useComposerActions } from "./useComposerActions";
import type { Bot } from "../../types";

export function ChatComposer({
  bot,
  onBeforeSend,
}: {
  bot: Bot | null;
  onBeforeSend: () => void;
}) {
  const actions = useComposerActions(bot, onBeforeSend);
  const addBotFiles = useAppStore((s) => s.addBotFiles);
  const setBotDraft = useAppStore((s) => s.setBotDraft);

  return (
    <>
      <div id="composer" className="chatOnly">
        <ComposerNotice bot={bot} />
        <ComposerQuote bot={bot} quote={bot?.draftQuote} />
        <AttachmentTray bot={bot} onOpen={actions.openAttachment} />
        <textarea
          rows={1}
          id="prompt"
          aria-label="消息"
          enterKeyHint="enter"
          ref={actions.promptRef}
          placeholder={bot ? `给 ${bot.name} 发消息` : ""}
          value={actions.draft}
          onChange={(e) => bot && setBotDraft(bot.id, e.target.value)}
          onKeyDown={actions.onPromptKeyDown}
        />
        <ComposerToolbar
          canSend={actions.canSend}
          uploading={!!bot?.uploading}
          onAttach={actions.pickFiles}
          onSend={actions.handleSend}
        />
      </div>
      <input
        hidden
        type="file"
        id="attachments"
        multiple
        ref={actions.fileInputRef}
        onChange={(e) => {
          if (bot && e.target.files?.length)
            addBotFiles(bot.id, [...e.target.files]);
        }}
      />
    </>
  );
}

function attachmentThumb(
  file: File,
  kind: ReturnType<typeof fileKind>,
): ReactNode {
  const iconName: IconName | null =
    kind === "audio"
      ? "music"
      : kind === "pdf"
        ? "file-text"
        : kind
          ? null
          : "file";
  if (kind === "image")
    return (
      <span className="attachmentThumb">
        <img src={fileURL(file)} alt="" />
      </span>
    );
  if (kind === "video")
    return (
      <span className="attachmentThumb">
        <video
          src={fileURL(file) + "#t=0.1"}
          muted
          playsInline
          preload="metadata"
        />
        <Icon name="play" />
      </span>
    );
  return iconName ? <Icon name={iconName} /> : null;
}

function AttachmentTray({
  bot,
  onOpen,
}: {
  bot: Bot | null;
  onOpen: (index: number) => void;
}) {
  const removeBotFile = useAppStore((s) => s.removeBotFile);
  const removeBotDir = useAppStore((s) => s.removeBotDir);
  const draftFiles = bot?.draftFiles || [];
  const draftDirs = bot?.draftDirs || [];
  // 仅展示分区：图片在上行、普通文件与目录在下行；发送与预览/移除仍用 draftFiles 原索引
  const imageItems: { item: (typeof draftFiles)[number]; index: number }[] = [];
  const fileItems: { item: (typeof draftFiles)[number]; index: number }[] = [];
  draftFiles.forEach((item, index) => {
    if (fileKind(item.file) === "image") imageItems.push({ item, index });
    else fileItems.push({ item, index });
  });
  return (
    <div
      id="attachmentTray"
      hidden={!draftFiles.length && !draftDirs.length}
    >
      {bot && imageItems.length > 0 && (
        <div className="draftRow draftImageRow">
          {imageItems.map(({ item, index: i }) => {
            const f = item.file;
            return (
              <span className="draftImage" key={item.id}>
                <button
                  type="button"
                  className="draftImageOpen"
                  title={f.name}
                  onClick={() => onOpen(i)}
                >
                  <img src={fileURL(f)} alt={f.name} />
                </button>
                <button
                  type="button"
                  className="draftImageRemove"
                  aria-label={`移除图片 ${f.name}`}
                  title="移除"
                  onClick={() => removeBotFile(bot.id, i)}
                >
                  <Icon name="x" />
                </button>
              </span>
            );
          })}
        </div>
      )}
      {bot && (fileItems.length > 0 || draftDirs.length > 0) && (
        <div className="draftRow draftFileRow">
          {fileItems.map(({ item, index: i }) => {
            const f = item.file;
            const kind = fileKind(f);
            const thumb = attachmentThumb(f, kind);
            const body = (
              <>
                {thumb}
                <span className="attachmentName">{f.name}</span>
                <small className="attachmentSize">{formatFileSize(f.size)}</small>
              </>
            );
            return (
              <span className="attachmentChip" key={item.id}>
                {kind ? (
                  <button
                    type="button"
                    className="attachmentOpen"
                    title={f.name}
                    onClick={() => onOpen(i)}
                  >
                    {body}
                  </button>
                ) : (
                  <span className="attachmentOpen" title={f.name}>
                    {body}
                  </span>
                )}
                <button
                  type="button"
                  data-remove-attachment
                  onClick={() => removeBotFile(bot.id, i)}
                >
                  <Icon name="x" />
                </button>
              </span>
            );
          })}
          {draftDirs.map((dir, i) => (
            <span className="attachmentChip dir" key={dir.id}>
              <span className="attachmentOpen" title={dir.path}>
                <Icon name="folder" />
                <span className="attachmentName">{dir.name}</span>
                <small className="attachmentSize">目录（仅引用路径，不复制）</small>
              </span>
              <button
                type="button"
                data-remove-attachment
                onClick={() => removeBotDir(bot.id, i)}
              >
                <Icon name="x" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
