import type { UserTodoMarkRequest, UserTodosView } from "@sbot/protocol";
import * as api from "../api/client";
import type { StoreGet, StoreSet } from "./types";
import { errorText } from "./helpers";

/** 连续操作时只采用最后发起请求的响应，避免先发的旧快照覆盖后发结果 */
let latestRequest = 0;

/**
 * 个人待办：只读写直连后端的用户数据文件，与模型、事项、调度、通知无关。
 * 列表变更后由客户端按当前 serverId + botId 过滤展示。
 */
export function createTodoActions(set: StoreSet, get: StoreGet) {
  const apply = (seq: number, view: UserTodosView) => {
    if (seq !== latestRequest) return;
    set((s) => {
      s.todos = view.items;
      s.todosLoaded = true;
    });
  };

  return {
    loadTodos: async () => {
      const seq = ++latestRequest;
      try {
        apply(seq, await api.loadTodos());
      } catch (error) {
        // 拉取失败不打扰用户：已有列表保留，下次打开或聚焦再试
        console.warn("读取待办失败", error);
      }
    },

    addTodo: async (request: UserTodoMarkRequest) => {
      const seq = ++latestRequest;
      try {
        apply(seq, await api.markTodo(request));
        get().showToast("已加入待办");
      } catch (error) {
        get().showToast(errorText(error));
      }
    },

    removeTodo: async (todoId: string) => {
      const seq = ++latestRequest;
      try {
        apply(seq, await api.removeTodo(todoId));
        get().showToast("已移出待办");
      } catch (error) {
        get().showToast(errorText(error));
      }
    },
  };
}
