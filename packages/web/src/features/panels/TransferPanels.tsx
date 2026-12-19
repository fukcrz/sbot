import { useState } from "react";
import type { SelectOption } from "../../types";
import { useAppStore, currentBot, currentServer } from "../../store/appStore";
import { allBots, itemLabel, ownerOf } from "../../lib/inherit";
import { Icon } from "../../components/Icon";
import { Avatar } from "../../components/Avatar";
import { CustomSelect } from "../../components/CustomSelect";
import { DialogShell } from "../../components/DialogShell";
import { TransferChoices } from "./transfer/TransferChoices";

export { TransferChoices };

export function InheritPanel() {
  const store = useAppStore();
  const current = currentBot(store);
  if (!current) return null;
  const serverId = ownerOf(store, current.id)?.id || "";
  const view = current.inheritance;
  const draft = store.inheritDrafts[current.id] || {
    parentId: current.parentId || "",
    links: [...(current.links || [])],
  };
  const items = store.definitionItems[`${serverId}:${draft.parentId}`] || [];
  const parentBot = allBots(store).find((item) => item.id === draft.parentId);
  const parentOwner = ownerOf(store, draft.parentId);
  const overridden = new Set(current.overrides || []);
  const options: SelectOption[] = [
    ["", "独立 Bot"],
    ...(view?.candidates || []).map(
      (item) => [item.id, item.name] as SelectOption,
    ),
  ];

  return (
    <>
      <div className="transferParentCard">
        {parentBot ? (
          <>
            <Avatar bot={parentBot} />
            <span>
              <strong>{parentBot.name}</strong>
              <small>{parentOwner?.name || ""}</small>
            </span>
          </>
        ) : (
          <span className="transferIndependent">
            <Icon name="git-branch" />
            <span>
              <strong>独立 Bot</strong>
            </span>
          </span>
        )}
      </div>
      <div className="field">
        <span>继承来源</span>
        <CustomSelect
          label="继承来源"
          options={options}
          value={parentBot ? draft.parentId : ""}
          onChange={(id) => {
            if (id === draft.parentId) return;
            void store.setInheritDraftParent(id);
          }}
        />
      </div>
      {parentBot && (
        <>
          <div className="transferLinked">
            <div className="transferLinkedTitle">
              <strong>同步内容</strong>
              <span>{draft.links.length} 项</span>
            </div>
            {draft.links.length ? (
              draft.links.map((key) => (
                <div className="transferLinkedItem" key={key}>
                  <span className="transferLinkedDot" />
                  <span className="grow">{itemLabel(items, key)}</span>
                  {overridden.has(key) ? (
                    <>
                      <span className="tag">本地覆盖</span>
                      <button
                        className="quiet"
                        type="button"
                        onClick={() => void store.resetOverride(key)}
                      >
                        恢复
                      </button>
                    </>
                  ) : (
                    <span className="transferSyncState">同步中</span>
                  )}
                </div>
              ))
            ) : (
              <div className="transferNone">未选择同步内容</div>
            )}
          </div>
          <button
            className="secondary full"
            type="button"
            onClick={() => store.openModal({ kind: "inherit-links" })}
          >
            <Icon name="list-checks" />
            选择继承内容
          </button>
        </>
      )}
      <button
        className="primary full"
        type="button"
        onClick={() => void store.saveInherit()}
      >
        保存继承关系
      </button>
    </>
  );
}

export function InheritLinksDialog() {
  const store = useAppStore();
  const current = currentBot(store);
  const draft = current
    ? store.inheritDrafts[current.id] || {
        parentId: current.parentId || "",
        links: [...(current.links || [])],
      }
    : null;
  const serverId = current ? ownerOf(store, current.id)?.id || "" : "";
  const items = draft
    ? store.definitionItems[`${serverId}:${draft.parentId}`] || []
    : [];
  const [selected, setSelected] = useState<string[]>(draft?.links || []);
  if (!current || !draft?.parentId) return null;
  return (
    <DialogShell
      title="选择继承内容"
      saveLabel="应用"
      onSave={() => {
        store.setInheritDraftLinks(selected);
        store.showToast("继承内容已更新");
      }}
    >
      <TransferChoices
        items={items}
        selected={selected}
        onChange={setSelected}
      />
    </DialogShell>
  );
}

export function TransferPanel() {
  const store = useAppStore();
  const current = currentBot(store);
  if (!current) return null;
  const server = currentServer(store);
  const serverId = server?.id || "";
  const items = store.definitionItems[`${serverId}:${current.id}`];
  const draft = store.exportDrafts[current.id] || {
    deselected: [],
    includeKey: false,
  };
  const allKeys = (items || []).map((item) => item.key);
  const deselected = new Set(draft.deselected);
  const selected = allKeys.filter((key) => !deselected.has(key));
  const importFromBotRow = (
    <button
      className="row transferImportRow"
      type="button"
      onClick={() => store.openModal({ kind: "import-from-bot" })}
    >
      <Icon name="download" />
      <span className="grow">
        从其他 Bot 导入
        <small>选择供应商、Skill 与身份规则</small>
      </span>
      <Icon name="chevron-right" />
    </button>
  );

  if (!items)
    return (
      <>
        <div className="empty">加载中</div>
        {importFromBotRow}
        <button
          className="row transferImportRow"
          type="button"
          onClick={() =>
            store.openModal({
              kind: "new-bot",
              targetId: serverId,
              mode: "import",
              sourceId: server?.active || "",
            })
          }
        >
          <Icon name="upload" />
          <span className="grow">
            导入 Bot
            <small>选择 JSON 文件并按类别导入</small>
          </span>
          <Icon name="chevron-right" />
        </button>
      </>
    );

  return (
    <>
      <div className="transferExportHero">
        <span className="transferExportIcon">
          <Icon name="archive" />
        </span>
        <span>
          <strong>Bot 定义与能力</strong>
          <small>导出为可复用的 Sbot JSON 文件</small>
        </span>
      </div>
      <div className="transferExportNote">
        对话、记忆和 Routine 不会包含在导出中。
      </div>
      <div className="transferChoices" id="transferExportChoices">
        <TransferChoices
          items={items}
          selected={selected}
          onChange={(nextSelected) => {
            const next = new Set(nextSelected);
            store.setExportDeselected(
              current.id,
              allKeys.filter((key) => !next.has(key)),
            );
          }}
        />
        <label className="transferChoiceKey">
          <input
            type="checkbox"
            data-export-key
            checked={draft.includeKey}
            onChange={(e) =>
              store.setExportIncludeKey(current.id, e.target.checked)
            }
          />
          <span>包含供应商 API Key</span>
        </label>
      </div>
      <button
        className="secondary full"
        type="button"
        onClick={() => void store.exportBot(current.id)}
      >
        <Icon name="download" />
        导出 {current.name}
      </button>
      {importFromBotRow}
      <button
        className="row transferImportRow"
        type="button"
        onClick={() =>
          store.openModal({
            kind: "new-bot",
            targetId: serverId,
            mode: "import",
            sourceId: server?.active || "",
          })
        }
      >
        <Icon name="upload" />
        <span className="grow">
          新建并导入 Bot
          <small>选择 JSON 文件创建新 Bot</small>
        </span>
        <Icon name="chevron-right" />
      </button>
    </>
  );
}
