import { useEffect, useState } from "react";
import { currentBot, useAppStore } from "../../store/appStore";

export function DefinitionPanel({ field }: { field: "soul" | "rules" }) {
  const state = useAppStore();
  const bot = currentBot(state);
  const loaded = bot?.defs[field];
  const [value, setValue] = useState(loaded ?? "");
  useEffect(() => {
    if (loaded !== undefined) setValue(loaded);
  }, [loaded, bot?.id]);
  if (!bot) return null;
  if (loaded === undefined) return <div className="empty">加载中</div>;
  const save = async () => {
    if (loaded !== value) await state.saveDefinition(field, value);
    else state.backPanel();
  };
  return (
    <>
      <label className="field">
        <span>{field === "soul" ? "SOUL" : "AGENTS"}.md</span>
        <textarea
          id="definition"
          className="editor"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <button type="button" className="primary" onClick={() => void save()}>
        保存
      </button>
    </>
  );
}
