import { useState } from "react";
import type { SelectOption } from "../../../types";
import { allBots } from "../../../lib/inherit";
import { randomAppearance } from "../../../components/Avatar";
import { CustomSelect } from "../../../components/CustomSelect";
import { DialogShell } from "../../../components/DialogShell";
import { ProfileEditor } from "../../../components/ProfileEditor";
import { TransferImportSection } from "./TransferImportSection";
import { TransferSourceSection } from "./TransferSourceSection";
import { createBotFromDraft, type NewBotDraft } from "./useCreateBot";
import { useImportFile } from "./useImportFile";
import { useTransferSource, type NewBotMode } from "./useTransferSource";

export interface NewBotDialogProps {
  targetId: string;
  mode: NewBotMode;
  sourceId: string;
}

const MODE_OPTIONS: SelectOption[] = [
  ["blank", "空白 Bot"],
  ["copy", "复制现有 Bot"],
  ["inherit", "选择性继承"],
  ["import", "从文件导入"],
];

export function NewBotDialog({
  targetId,
  mode: initialMode,
  sourceId,
}: NewBotDialogProps) {
  const sourceState = useTransferSource({
    targetId,
    initialMode,
    sourceId,
  });
  const importSelection = useImportFile();
  const store = sourceState.store;
  const [draft, setDraft] = useState<NewBotDraft>(() => ({
    name: "",
    role: "",
    ...randomAppearance(allBots(store)),
  }));

  const serverOptions: SelectOption[] = store.servers.map((item) => [
    item.id,
    item.name,
  ]);
  const { target, mode, targetServer, currentSource, selected } = sourceState;

  const onSave = (): Promise<boolean> =>
    createBotFromDraft({
      store,
      draft,
      target,
      targetServer,
      mode,
      currentSource,
      selected,
      pendingArchive: importSelection.pendingArchive,
      importSelected: importSelection.importSelected,
    });

  return (
    <DialogShell title="新建 Bot" saveLabel="创建" onSave={onSave}>
      <ProfileEditor
        value={draft}
        onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
      />
      <div className="field">
        <span>服务器</span>
        <CustomSelect
          label="服务器"
          options={serverOptions}
          value={target}
          onChange={sourceState.changeTarget}
        />
      </div>
      <div className="field">
        <span>创建方式</span>
        <CustomSelect
          label="创建方式"
          options={MODE_OPTIONS}
          value={mode}
          onChange={sourceState.changeMode}
        />
      </div>
      <TransferSourceSection state={sourceState} />
      <TransferImportSection
        visible={mode === "import"}
        selection={importSelection}
      />
    </DialogShell>
  );
}
