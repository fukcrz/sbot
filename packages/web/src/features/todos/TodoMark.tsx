import { useAppStore } from "../../store/appStore";
import { Icon } from "../../components/Icon";
import { findTodo, type TodoSource } from "./todos";

/** 某来源是否已在待办里（用于按钮状态） */
export function useTodoMarked(source: TodoSource | null | undefined): boolean {
  return useAppStore((s) => !!findTodo(s.todos, source));
}

/** 原处轻量标识：已加入待办时显示的小书签，不可点，不占操作位置 */
export function TodoMark({
  source,
  className,
}: {
  source: TodoSource | null | undefined;
  className?: string;
}) {
  const marked = useTodoMarked(source);
  if (!source || !marked) return null;
  return (
    <span
      className={`todoMark${className ? ` ${className}` : ""}`}
      title="已加入待办"
      aria-label="已加入待办"
    >
      <Icon name="bookmark" />
    </span>
  );
}
