import { Icon } from "../../../components/Icon";
import { TransferChoices } from "./TransferChoices";
import type { ImportFileSelection } from "./useImportFile";

/** 从文件导入时：文件选择/拖放区与导入条目 */
export function TransferImportSection({
  visible,
  selection,
}: {
  visible: boolean;
  selection: ImportFileSelection;
}) {
  const { importFile, dragging, setDragging, readImportFile } = selection;
  return (
    <section id="transferImport" className="transferImport" hidden={!visible}>
      <div className="field">
        <span>Bot 文件</span>
        <label
          className={`transferFileField${dragging ? " dragging" : ""}${
            importFile.invalid ? " invalid" : ""
          }`}
          id="transferFileField"
          onDragEnter={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null))
              setDragging(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void readImportFile(e.dataTransfer?.files?.[0]);
          }}
        >
          <input
            id="transferFile"
            type="file"
            accept=".json,.sbot.json,application/json"
            onChange={(e) => void readImportFile(e.target.files?.[0])}
          />
          <span className="transferFileIcon">
            <Icon name="file-json" />
          </span>
          <span className="transferFileText">
            <strong>{importFile.name}</strong>
            <small>{importFile.meta}</small>
          </span>
          <span className="transferFileAction">
            {importFile.name === "未选择文件" ? "选择文件" : "更换"}
          </span>
        </label>
      </div>
      <div id="transferImportChoices">
        {selection.pendingImport && (
          <TransferChoices
            items={selection.exportItemsState}
            selected={selection.importSelected}
            onChange={selection.setImportSelected}
          />
        )}
      </div>
    </section>
  );
}
