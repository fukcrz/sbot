import { useEffect, useState } from "react";
import { currentBot, currentServer, useAppStore } from "../store/appStore";
import { errorText, serverRef } from "../store/helpers";
import * as api from "../api/client";
import type { MessageView } from "../types";
import {
  AddProviderDialog,
  AddModelDialog,
  EditModelDialog,
  EditProviderDialog,
  ChooseModelDialog,
  ChooseThinkingDialog,
} from "./panels/BotPanels";
import {
  CompactConfirmDialog,
  MemoryFileDialog,
  SkillFileDialog,
} from "./panels/KnowledgePanels";
import { InheritLinksDialog } from "./panels/TransferPanels";
import {
  NewBotDialog,
  EditProfileDialog,
  EditServerDialog,
  ImportFromBotDialog,
} from "./panels/TransferDialogs";
import { DialogShell } from "../components/DialogShell";
import { formatDateTime } from "../lib/utils";
import { TodosDialog } from "./todos/TodosDialog";

function ConfirmDialog({
  title,
  text,
  action,
  label,
  reversible,
}: {
  title: string;
  text: string;
  action: () => void | Promise<void>;
  label?: string;
  reversible?: boolean;
}) {
  return (
    <DialogShell
      title={title}
      saveLabel={label ?? "确认删除"}
      destructive
      onSave={async () => {
        await action();
      }}
    >
      <div>{text}{reversible ? "" : "此操作不可恢复。"}</div>
    </DialogShell>
  );
}

function SearchChatDialog() {
  const bot = useAppStore(currentBot);
  const server = useAppStore(currentServer);
  const closeModal = useAppStore((s) => s.closeModal);
  const jumpToMessage = useAppStore((s) => s.jumpToMessage);
  const showToast = useAppStore((s) => s.showToast);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<MessageView[]>([]);
  const [searching, setSearching] = useState(true);

  // 搜索全部历史消息（含未加载到当前窗口的），输入停顿后再请求
  useEffect(() => {
    if (!bot || !server) return;
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const items = await api.searchMessages(
          serverRef(server),
          bot.id,
          query.trim(),
        );
        if (!cancelled) setHits(items);
      } catch (error) {
        if (!cancelled) {
          setHits([]);
          showToast(errorText(error));
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [bot?.id, server?.id, query, showToast]);

  return (
    <DialogShell title="搜索对话" hideFooter>
      <input
        type="search"
        id="query"
        placeholder="关键词或文件名"
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div id="hits" className="group">
        {searching ? (
          <div className="empty">搜索中</div>
        ) : hits.length ? (
          hits.map((m) => {
            const txt = [
              m.text,
              ...(m.attachments || []).map((a) => a.name),
            ]
              .filter(Boolean)
              .join(" ");
            return (
              <button
                key={m.id}
                className="row"
                onClick={() => {
                  if (bot) void jumpToMessage(bot.id, m.id);
                  closeModal();
                }}
              >
                <span className="grow cut">{txt || "[图片]"}</span>
                <small>{formatDateTime(m.time)}</small>
              </button>
            );
          })
        ) : (
          <div className="empty">没有匹配消息，换个关键词</div>
        )}
      </div>
    </DialogShell>
  );
}

function DownloadPathDialog() {
  const path = useAppStore((s) => s.settings.path);
  const updatePrefs = useAppStore((s) => s.updatePrefs);
  const [value, setValue] = useState(path);
  const chooseDir = window.sbotDesktop?.chooseDownloadDir;
  return (
    <DialogShell
      title="下载位置"
      onSave={() => {
        updatePrefs({ path: value });
      }}
    >
      <div className="field downloadPathField">
        <span>文件夹</span>
        <div className="line">
          <input
            name="path"
            type="text"
            required
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          {chooseDir ? (
            <button
              className="secondary"
              type="button"
              onClick={() => {
                void chooseDir().then((dir) => {
                  if (dir) setValue(dir);
                });
              }}
            >
              选择文件夹
            </button>
          ) : null}
        </div>
      </div>
    </DialogShell>
  );
}

export function DialogHost() {
  const modal = useAppStore((s) => s.modal);
  if (!modal) return null;
  switch (modal.kind) {
    case "new-bot":
      return (
        <NewBotDialog
          targetId={modal.targetId}
          mode={modal.mode}
          sourceId={modal.sourceId}
        />
      );
    case "edit-profile":
      return <EditProfileDialog />;
    case "add-provider":
      return <AddProviderDialog />;
    case "edit-provider":
      return <EditProviderDialog providerId={modal.providerId} />;
    case "edit-model":
      return (
        <EditModelDialog
          providerId={modal.providerId}
          modelId={modal.modelId}
        />
      );
    case "add-model":
      return (
        <AddModelDialog key={modal.providerId} providerId={modal.providerId} />
      );
    case "choose-model":
      return <ChooseModelDialog />;
    case "choose-thinking":
      return <ChooseThinkingDialog />;
    case "edit-server":
      return <EditServerDialog serverId={modal.serverId} />;
    case "confirm":
      return (
        <ConfirmDialog
          key={modal.title + modal.text}
          title={modal.title}
          text={modal.text}
          action={modal.action}
          label={modal.label}
          reversible={modal.reversible}
        />
      );
    case "compact-confirm":
      return <CompactConfirmDialog />;
    case "memory-file":
      return <MemoryFileDialog path={modal.path} />;
    case "skill-file":
      return <SkillFileDialog skillId={modal.skillId} path={modal.path} />;
    case "inherit-links":
      return <InheritLinksDialog />;
    case "import-from-bot":
      return <ImportFromBotDialog />;
    case "search-chat":
      return <SearchChatDialog />;
    case "todos":
      return <TodosDialog />;
    case "download-path":
      return <DownloadPathDialog />;
    default:
      return null;
  }
}
