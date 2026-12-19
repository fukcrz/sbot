import { useEffect, useState } from "react";
import { useAppStore } from "../../../store/appStore";
import type { SelectOption } from "../../../types";
import type { TransferItem } from "../../../lib/inherit";

export type NewBotMode = "blank" | "copy" | "inherit" | "import";

export interface TransferSourceState {
  store: ReturnType<typeof useAppStore.getState>;
  target: string;
  mode: NewBotMode;
  source: string;
  setSource: (next: string) => void;
  sourceItems: TransferItem[];
  selected: string[];
  setSelected: (next: string[]) => void;
  targetServer: ReturnType<typeof useAppStore.getState>["servers"][number] | undefined;
  currentSource: { id: string; name: string } | null;
  sourceOptions: SelectOption[];
  changeTarget: (next: string) => void;
  changeMode: (next: string) => void;
}

/** 新建 Bot 弹窗的目标服务器 / 创建方式 / 来源 Bot 与来源条目选择 */
export function useTransferSource({
  targetId,
  initialMode,
  sourceId,
}: {
  targetId: string;
  initialMode: NewBotMode;
  sourceId: string;
}): TransferSourceState {
  const store = useAppStore();
  const [target, setTarget] = useState(targetId);
  const [mode, setMode] = useState<NewBotMode>(initialMode);
  const [source, setSource] = useState(sourceId);
  const [sourceItems, setSourceItems] = useState<TransferItem[]>([]);
  const [selected, setSelected] = useState<string[]>([]);

  const targetServer = store.servers.find((s) => s.id === target);
  const targetBots = targetServer?.bots || [];
  const currentSource = targetBots.find((b) => b.id === source) || null;

  useEffect(() => {
    if (mode !== "copy" && mode !== "inherit") return;
    if (!source) {
      setSourceItems([]);
      setSelected([]);
      return;
    }
    let cancelled = false;
    void store.getTransferItems(target, source).then((items) => {
      if (cancelled) return;
      setSourceItems(items);
      setSelected(items.map((item) => item.key));
    });
    return () => {
      cancelled = true;
    };
  }, [mode, target, source]);

  const sourceOptions: SelectOption[] = targetBots.length
    ? targetBots.map((item) => [item.id, item.name] as SelectOption)
    : [["", "当前服务器暂无 Bot"]];

  const changeTarget = (next: string) => {
    setTarget(next);
    if (mode === "copy" || mode === "inherit") {
      const server = store.servers.find((s) => s.id === next);
      const bots = server?.bots || [];
      setSource(
        bots.some((b) => b.id === source)
          ? source
          : server?.active || bots[0]?.id || "",
      );
    }
  };

  const changeMode = (next: string) => {
    const m = next as NewBotMode;
    setMode(m);
    if (m === "copy" || m === "inherit") {
      setSource(
        targetBots.some((b) => b.id === source)
          ? source
          : targetServer?.active || targetBots[0]?.id || "",
      );
    }
  };

  return {
    store,
    target,
    mode,
    source,
    setSource,
    sourceItems,
    selected,
    setSelected,
    targetServer,
    currentSource,
    sourceOptions,
    changeTarget,
    changeMode,
  };
}
