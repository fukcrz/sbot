import { useAppStore } from "../../store/appStore";
import { Icon } from "../../components/Icon";
import { findTodo, markRequest, type TodoSource } from "./todos";

/** 菜单里的「加入待办 / 移出待办」；没有明确来源时不出现 */
export function TodoMenuItems({
  source,
  onDone,
}: {
  source: TodoSource | null | undefined;
  onDone: () => void;
}) {
  const marked = useAppStore((s) => !!findTodo(s.todos, source));
  if (!source) return null;
  const toggle = () => {
    const state = useAppStore.getState();
    onDone();
    if (marked) {
      const todo = findTodo(state.todos, source);
      if (todo) void state.removeTodo(todo.id);
    } else {
      void state.addTodo(markRequest(source));
    }
  };
  return (
    <button type="button" onClick={toggle}>
      <Icon name="bookmark" />
      <span>{marked ? "移出待办" : "加入待办"}</span>
    </button>
  );
}
