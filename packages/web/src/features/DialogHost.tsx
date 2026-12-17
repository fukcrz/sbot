import { useState } from "react";
import { useAppStore, currentBot } from "../store/appStore";
import {
  AddProviderDialog,
  EditModelDialog,
  EditProviderDialog,
  EditTierDialog,
  ChooseModelDialog,
  MemoryFileDialog,
  SkillFileDialog,
  EditSkillDialog,
  EditRoutineDialog,
} from "./panels/CorePanels";
import {
  NewBotDialog,
  EditProfileDialog,
  EditServerDialog,
  InheritLinksDialog,
} from "./panels/TransferPanels";
import { DialogShell } from "../components/DialogShell";
import { Icon } from "../components/Icon";

function ConfirmDialog({
  title,
  text,
  action,
}: {
  title: string;
  text: string;
  action: () => void;
}) {
  return (
    <DialogShell
      title={title}
      saveLabel="确认删除"
      destructive
      onSave={() => {
        action();
      }}
    >
      <div>{text}此操作不可恢复。</div>
    </DialogShell>
  );
}

function SearchChatDialog() {
  const bot = useAppStore(currentBot);
  const closeModal = useAppStore((s) => s.closeModal);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const hits = (bot?.messages || [])
    .map((m, i) => {
      const txt = [m.text, m.question, ...(m.files || []).map((f) => f.name)]
        .filter(Boolean)
        .join(" ");
      return { txt, time: m.time, index: i, match: txt.toLowerCase().includes(q) };
    })
    .filter((item) => item.match && item.txt);

  const jump = (index: number) => {
    closeModal();
    const a = document.querySelector<HTMLElement>(
      `article[data-index="${index}"]`,
    );
    if (!a) return;
    a.scrollIntoView({ block: "center" });
    a.animate([{ background: "#afa1ff52" }, { background: "transparent" }], 1500);
  };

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
        {hits.length ? (
          hits.map((h) => (
            <button
              key={h.index}
              className="row"
              onClick={() => jump(h.index)}
            >
              <span className="grow cut">{h.txt || "[图片]"}</span>
              <small>{h.time}</small>
            </button>
          ))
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
  return (
    <DialogShell
      title="下载位置"
      onSave={() => {
        updatePrefs({ path: value });
      }}
    >
      <label className="field">
        <span>文件夹</span>
        <input
          name="path"
          type="text"
          required
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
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
    case "edit-tier":
      return <EditTierDialog tierId={modal.tierId} />;
    case "choose-model":
      return <ChooseModelDialog />;
    case "edit-server":
      return <EditServerDialog serverId={modal.serverId} />;
    case "confirm":
      return (
        <ConfirmDialog
          key={modal.title + modal.text}
          title={modal.title}
          text={modal.text}
          action={modal.action}
        />
      );
    case "edit-routine":
      return <EditRoutineDialog routineId={modal.routineId} />;
    case "memory-file":
      return <MemoryFileDialog path={modal.path} />;
    case "skill-file":
      return <SkillFileDialog skillId={modal.skillId} path={modal.path} />;
    case "edit-skill":
      return <EditSkillDialog skillId={modal.skillId} />;
    case "inherit-links":
      return <InheritLinksDialog />;
    case "search-chat":
      return <SearchChatDialog />;
    case "download-path":
      return <DownloadPathDialog />;
    default:
      return null;
  }
}

export { Icon };
