import type { BotDefs } from "../../../types";
import {
  definitionKeys,
  keysFor,
  kinds,
  nameFor,
} from "../../../lib/inherit";

const kindTitles: Record<string, string> = {
  providers: "供应商",
  tiers: "模型挡位",
  skills: "Skill",
  mcp: "MCP",
};

interface Props {
  source: { defs?: Partial<BotDefs> };
  selected: string[];
  onChange: (selected: string[]) => void;
}

export function TransferChoices({ source, selected, onChange }: Props) {
  const allKeys = keysFor(source);
  const selectedSet = new Set(selected);
  const groups: { id: string; title: string; keys: string[] }[] = [
    { id: "identity", title: "身份与规则", keys: [...definitionKeys] },
    ...kinds.map((kind) => ({
      id: kind,
      title: kindTitles[kind],
      keys: allKeys.filter((key) => key.startsWith(kind + ":")),
    })),
  ];
  const checkedCount = allKeys.filter((key) => selectedSet.has(key)).length;
  const allChecked = checkedCount === allKeys.length && checkedCount > 0;

  const toggleAll = () => {
    if (checkedCount < allKeys.length) onChange([...allKeys]);
    else onChange([]);
  };

  return (
    <section className="transferChoices">
      <header className="transferChoicesHead">
        <small>{`已选 ${checkedCount}/${allKeys.length}`}</small>
        <button
          type="button"
          className="quiet transferAll"
          onClick={toggleAll}
        >
          {checkedCount < allKeys.length ? "全选" : "取消全选"}
        </button>
      </header>
      <div className="transferChoiceGrid">
        {groups.map((group) => {
          const checked = group.keys.filter((key) =>
            selectedSet.has(key),
          ).length;
          const groupAll = group.keys.length > 0 && checked === group.keys.length;
          const groupPartial = checked > 0 && checked < group.keys.length;
          return (
            <section className="transferCategory" key={group.id}>
              <label className="transferCategoryHead">
                <input
                  type="checkbox"
                  data-transfer-category={group.id}
                  checked={groupAll}
                  disabled={!group.keys.length}
                  ref={(el) => {
                    if (el) el.indeterminate = groupPartial;
                  }}
                  onChange={(e) => {
                    const next = new Set(selectedSet);
                    for (const key of group.keys) {
                      if (e.target.checked) next.add(key);
                      else next.delete(key);
                    }
                    onChange(allKeys.filter((key) => next.has(key)));
                  }}
                />
                <span>{group.title}</span>
                <small>{`${checked}/${group.keys.length}`}</small>
              </label>
              <div className="transferItems">
                {group.keys.length ? (
                  group.keys.map((key) => (
                    <label className="transferItem" key={key}>
                      <input
                        type="checkbox"
                        name="inherit-items"
                        value={key}
                        checked={selectedSet.has(key)}
                        onChange={(e) => {
                          const next = new Set(selectedSet);
                          if (e.target.checked) next.add(key);
                          else next.delete(key);
                          onChange(allKeys.filter((k) => next.has(k)));
                        }}
                      />
                      <span>{nameFor(key, source)}</span>
                    </label>
                  ))
                ) : (
                  <span className="transferNone">暂无可选内容</span>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </section>
  );
}
