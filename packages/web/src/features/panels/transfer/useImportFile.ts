import { useState } from "react";
import { exportItems, type TransferItem } from "../../../lib/inherit";
import type { BotDefinitionExport } from "../../../types";

export interface ImportFileState {
  name: string;
  meta: string;
  invalid: boolean;
}

export interface ImportFileSelection {
  pendingImport: BotDefinitionExport | null;
  exportItemsState: TransferItem[];
  importFile: ImportFileState;
  importSelected: string[];
  setImportSelected: (next: string[]) => void;
  dragging: boolean;
  setDragging: (next: boolean) => void;
  readImportFile: (file?: File) => Promise<void>;
}

/** 从文件导入时：读取并校验 Sbot JSON，展开可勾选条目 */
export function useImportFile(): ImportFileSelection {
  const [pendingImport, setPendingImport] =
    useState<BotDefinitionExport | null>(null);
  const [exportItemsState, setExportItemsState] = useState<TransferItem[]>([]);
  const [importFile, setImportFile] = useState<ImportFileState>({
    name: "未选择文件",
    meta: "Sbot JSON",
    invalid: false,
  });
  const [importSelected, setImportSelected] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);

  const readImportFile = async (file?: File) => {
    if (!file) return;
    const meta = `${Math.max(file.size / 1024, 0.1).toFixed(1)} KB`;
    try {
      const data = JSON.parse(
        await file.text(),
      ) as Partial<BotDefinitionExport>;
      if (
        !data ||
        typeof data !== "object" ||
        data.format !== "sbot-bot-definition" ||
        !Array.isArray(data.providers) ||
        !Array.isArray(data.skills)
      )
        throw Error("invalid");
      const definition = data as BotDefinitionExport;
      const items = exportItems(definition);
      setPendingImport(definition);
      setExportItemsState(items);
      setImportSelected(items.map((item) => item.key));
      setImportFile({ name: file.name, meta, invalid: false });
    } catch {
      setPendingImport(null);
      setExportItemsState([]);
      setImportSelected([]);
      setImportFile({
        name: file.name,
        meta: "不是有效的 Sbot JSON 文件",
        invalid: true,
      });
    }
  };

  return {
    pendingImport,
    exportItemsState,
    importFile,
    importSelected,
    setImportSelected,
    dragging,
    setDragging,
    readImportFile,
  };
}
