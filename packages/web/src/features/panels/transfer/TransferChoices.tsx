import type { TransferItem } from "../../../lib/inherit";

interface Props {
  items: TransferItem[];
  selected: string[];
  onChange: (selected: string[]) => void;
}

const groupDefs = [
  {
    id: "identity",
    title: "工作规则",
    match: (key: string) => key === "rules",
  },
  {
    id: "memory",
    title: "记忆",
    match: (key: string) => key === "memory",
  },
  {
    id: "providers",
    title: "供应商",
    match: (key: string) => key.startsWith("providers:"),
  },
  {
    id: "skills",
    title: "Skill",
    match: (key: string) => key.startsWith("skills:"),
  },
];

export function TransferChoices({ items, selected, onChange }: Props) {
  const allKeys = items.map((item) => item.key);
  const selectedSet = new Set(selected);
  const groups = groupDefs.map((def) => ({
    id: def.id,
    title: def.title,
    items: items.filter((item) => def.match(item.key)),
  }));
  const checkedCount = allKeys.filter((key) => selectedSet.has(key)).length;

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
          const groupKeys = group.items.map((item) => item.key);
          const checked = groupKeys.filter((key) =>
            selectedSet.has(key),
          ).length;
          const groupAll = groupKeys.length > 0 && checked === groupKeys.length;
          const groupPartial = checked > 0 && checked < groupKeys.length;
          return (
            <section className="transferCategory" key={group.id}>
              <label className="transferCategoryHead">
                <input
                  type="checkbox"
                  data-transfer-category={group.id}
                  checked={groupAll}
                  disabled={!groupKeys.length}
                  ref={(el) => {
                    if (el) el.indeterminate = groupPartial;
                  }}
                  onChange={(e) => {
                    const next = new Set(selectedSet);
                    for (const key of groupKeys) {
                      if (e.target.checked) next.add(key);
                      else next.delete(key);
                    }
                    onChange(allKeys.filter((key) => next.has(key)));
                  }}
                />
                <span>{group.title}</span>
                <small>{`${checked}/${groupKeys.length}`}</small>
              </label>
              <div className="transferItems">
                {group.items.length ? (
                  group.items.map((item) => (
                    <label className="transferItem" key={item.key}>
                      <input
                        type="checkbox"
                        name="inherit-items"
                        value={item.key}
                        checked={selectedSet.has(item.key)}
                        onChange={(e) => {
                          const next = new Set(selectedSet);
                          if (e.target.checked) next.add(item.key);
                          else next.delete(item.key);
                          onChange(allKeys.filter((k) => next.has(k)));
                        }}
                      />
                      <span>{item.label}</span>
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
