import { CustomSelect } from "../../../components/CustomSelect";
import { TransferChoices } from "./TransferChoices";
import type { TransferSourceState } from "./useTransferSource";

/** 复制 / 选择性继承时：来源 Bot 与可继承条目 */
export function TransferSourceSection({ state }: { state: TransferSourceState }) {
  const { mode, source, sourceOptions, currentSource, sourceItems, selected } =
    state;
  return (
    <section id="transferSource" hidden={mode !== "copy" && mode !== "inherit"}>
      <div id="transferSourceField">
        <div className="field">
          <span>{mode === "copy" ? "复制自" : "继承自"}</span>
          <CustomSelect
            label={mode === "copy" ? "复制自" : "继承自"}
            options={sourceOptions}
            value={source}
            onChange={state.setSource}
          />
        </div>
      </div>
      <div id="transferChoices">
        {currentSource && (
          <TransferChoices
            items={sourceItems}
            selected={selected}
            onChange={state.setSelected}
          />
        )}
      </div>
    </section>
  );
}
