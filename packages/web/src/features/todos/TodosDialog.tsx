import { useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { currentBot, currentServer, useAppStore } from "../../store/appStore";
import { DialogShell } from "../../components/DialogShell";
import { ActionMenu, type MenuAnchor } from "../../components/ActionMenu";
import { Icon } from "../../components/Icon";
import { formatDateTime } from "../../lib/utils";
import type { UserTodo } from "@sbot/protocol";
import { jumpToTodoMessage, previewTodoAttachment, sessionTodos } from "./todos";

const LONG_PRESS_MS = 500;
const PRESS_SLOP = 10;

function iconOfTodo(todo: UserTodo) {
  if (todo.kind === "message") return "messages-square";
  return todo.attachment?.kind === "image" ? "eye" : "file";
}

/** 当前会话的待办列表：只在打开时展示本会话条目，操作只有跳转/预览与移出待办 */
export function TodosDialog() {
  const bot = useAppStore(currentBot);
  const server = useAppStore(currentServer);
  const todos = useAppStore((s) => s.todos);
  const closeModal = useAppStore((s) => s.closeModal);
  const loadTodos = useAppStore((s) => s.loadTodos);
  const removeTodo = useAppStore((s) => s.removeTodo);
  const serverId = server?.id ?? "";
  const botId = bot?.id ?? "";
  const list = useMemo(
    () => sessionTodos(todos, serverId, botId),
    [todos, serverId, botId],
  );
  const [menu, setMenu] = useState<{ todo: UserTodo; anchor: MenuAnchor } | null>(
    null,
  );
  const press = useRef<{
    timer: ReturnType<typeof setTimeout>;
    x: number;
    y: number;
    todo: UserTodo;
    rect: DOMRect;
  } | null>(null);
  const suppressClick = useRef(false);

  const refresh = () => void loadTodos();

  useEffect(() => {
    refresh();
    const onFocus = () => refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [loadTodos]);

  const clearPress = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };

  useEffect(() => {
    const onScroll = () => clearPress();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", onScroll);
      clearPress();
    };
  }, []);

  const openMenu = (todo: UserTodo, anchor: MenuAnchor) => {
    suppressClick.current = true;
    setTimeout(() => (suppressClick.current = false), 400);
    setMenu({ todo, anchor });
  };

  const onPointerDown = (todo: UserTodo, e: PointerEvent<HTMLElement>) => {
    clearPress();
    if (e.pointerType === "mouse" || e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const timer = setTimeout(() => {
      press.current = null;
      navigator.vibrate?.(10);
      openMenu(todo, { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
    }, LONG_PRESS_MS);
    press.current = { timer, x: e.clientX, y: e.clientY, todo, rect };
  };

  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const p = press.current;
    if (!p) return;
    if (Math.abs(e.clientX - p.x) > PRESS_SLOP || Math.abs(e.clientY - p.y) > PRESS_SLOP)
      clearPress();
  };

  const onContextMenu = (todo: UserTodo, e: MouseEvent<HTMLElement>) => {
    e.preventDefault();
    if (press.current) return;
    const { clientX: x, clientY: y } = e;
    openMenu(todo, { left: x, right: x, top: y, bottom: y });
  };

  const openTodo = async (todo: UserTodo, alsoPreview: boolean) => {
    if (suppressClick.current) return;
    if (todo.kind === "attachment") {
      if (alsoPreview) {
        const ok = await jumpToTodoMessage(todo);
        if (!ok) return;
        closeModal();
        void previewTodoAttachment(todo);
        return;
      }
      void previewTodoAttachment(todo);
      return;
    }
    const ok = await jumpToTodoMessage(todo);
    if (ok) closeModal();
  };

  return (
    <>
      <DialogShell title="待办" hideFooter bodyId="todoList">
        {list.length === 0 ? (
          <div className="empty">当前会话还没有待办</div>
        ) : (
          list.map((todo) => (
            <div
              key={todo.id}
              className="row todoRow"
              role="button"
              tabIndex={0}
              title={todo.kind === "attachment" ? "查看原消息并预览文件" : "跳转到原消息"}
              onClick={() => void openTodo(todo, true)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  void openTodo(todo, true);
                }
              }}
              onPointerDown={(e) => onPointerDown(todo, e)}
              onPointerMove={onPointerMove}
              onPointerUp={clearPress}
              onPointerCancel={clearPress}
              onContextMenu={(e) => onContextMenu(todo, e)}
            >
              <Icon name={iconOfTodo(todo)} />
              <span className="grow cut">{todo.kind === "attachment" ? todo.attachment?.name : todo.preview}</span>
              <small>{formatDateTime(todo.createdAt)}</small>
            </div>
          ))
        )}
      </DialogShell>
      {menu && (
        <ActionMenu
          key={`${menu.todo.id}:${menu.anchor.left}:${menu.anchor.top}`}
          anchor={menu.anchor}
          label="待办操作"
          className="msgMenu"
          onClose={() => setMenu(null)}
        >
          {menu.todo.kind === "attachment" && (
            <button
              type="button"
              onClick={() => {
                const todo = menu.todo;
                setMenu(null);
                void previewTodoAttachment(todo);
              }}
            >
              <Icon name="eye" />
              <span>预览</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const todo = menu.todo;
              setMenu(null);
              void removeTodo(todo.id);
            }}
          >
            <Icon name="trash-2" />
            <span>移出待办</span>
          </button>
        </ActionMenu>
      )}
    </>
  );
}
