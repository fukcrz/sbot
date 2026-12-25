import { useAppStore } from "../../store/appStore";
import { Icon } from "../../components/Icon";
import type { PreviewItem } from "../../types";
import { findTodo, markRequest, sourceFromPreview } from "./todos";

/** 查看器顶栏的「加入待办 / 移出待办」开关：只在条目带明确来源时出现 */
export function TodoViewerButton({ item }: { item: PreviewItem }) {
  const source = sourceFromPreview(item.source);
  const marked = useAppStore((s) => !!findTodo(s.todos, source));
  if (!source) return null;
  const toggle = () => {
    const state = useAppStore.getState();
    if (marked) {
      const todo = findTodo(state.todos, source);
      if (todo) void state.removeTodo(todo.id);
    } else {
      void state.addTodo(markRequest(source));
    }
  };
  return (
    <button
      className={`ib todoBtn${marked ? " active" : ""}`}
      title={marked ? "移出待办" : "加入待办"}
      aria-label={marked ? "移出待办" : "加入待办"}
      aria-pressed={marked}
      onClick={toggle}
    >
      <Icon name="bookmark" />
    </button>
  );
}
