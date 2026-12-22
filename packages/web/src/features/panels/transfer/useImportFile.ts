import { useState } from "react";
import { exportItems, type TransferItem } from "../../../lib/inherit";
import { readArchiveManifest } from "../../../lib/archive";
import type { BotArchiveManifest } from "../../../types";

export interface ImportFileState {
  name: string;
  meta: string;
  invalid: boolean;
}

export interface ImportFileSelection {
  pendingArchive: File | null;
  pendingManifest: BotArchiveManifest | null;
  exportItemsState: TransferItem[];
  importFile: ImportFileState;
  importSelected: string[];
  setImportSelected: (next: string[]) => void;
  dragging: boolean;
  setDragging: (next: boolean) => void;
  readImportFile: (file?: File) => Promise<void>;
}

/** 从文件导入时：读取并校验 Sbot 压缩包，展开可勾选条目 */
export function useImportFile(): ImportFileSelection {
  const [pendingArchive, setPendingArchive] = useState<File | null>(null);
  const [pendingManifest, setPendingManifest] =
    useState<BotArchiveManifest | null>(null);
  const [exportItemsState, setExportItemsState] = useState<TransferItem[]>([]);
  const [importFile, setImportFile] = useState<ImportFileState>({
    name: "未选择文件",
    meta: "Sbot 压缩包",
    invalid: false,
  });
  const [importSelected, setImportSelected] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);

  const readImportFile = async (file?: File) => {
    if (!file) return;
    const meta = `${Math.max(file.size / 1024, 0.1).toFixed(1)} KB`;
    try {
      const manifest = readArchiveManifest(await file.arrayBuffer());
      const items = exportItems(manifest);
      if (items.length === 0) throw new Error("empty");
      setPendingArchive(file);
      setPendingManifest(manifest);
      setExportItemsState(items);
      setImportSelected(items.map((item) => item.key));
      setImportFile({ name: file.name, meta, invalid: false });
    } catch {
      setPendingArchive(null);
      setPendingManifest(null);
      setExportItemsState([]);
      setImportSelected([]);
      setImportFile({
        name: file.name,
        meta: "不是有效的 Sbot 压缩包",
        invalid: true,
      });
    }
  };

  return {
    pendingArchive,
    pendingManifest,
    exportItemsState,
    importFile,
    importSelected,
    setImportSelected,
    dragging,
    setDragging,
    readImportFile,
  };
}
