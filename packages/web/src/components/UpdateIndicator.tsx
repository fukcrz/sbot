import { useEffect, useState } from "react";
import type { DesktopUpdateState } from "../types";

export function UpdateIndicator() {
  const bridge = window.sbotDesktop;
  const [update, setUpdate] = useState<DesktopUpdateState | null>(null);

  useEffect(() => {
    if (!bridge?.updateGetState) return;
    let active = true;
    void bridge.updateGetState().then((state) => {
      if (active) setUpdate(state);
    });
    bridge.onUpdateStatus?.((state) => setUpdate(state));
    return () => {
      active = false;
    };
  }, [bridge]);

  // manual：非 Windows 未签名/手动更新平台只走设置页说明与手动下载，不显示更新入口
  if (!update || update.state === "idle" || update.state === "manual") return null;
  const version = update.version ? ` ${update.version}` : "";
  const progress = Math.min(100, Math.max(0, update.progress));
  const label =
    update.state === "downloading"
      ? `正在更新${version}`
      : update.state === "ready"
        ? `更新已就绪${version}`
        : "更新失败";

  return (
    <button
      className="row account updateEntry"
      title="查看更新"
      onClick={() => void bridge?.updateShow?.()}
    >
      <span className="grow">
        <span className="line">
          <span className="grow">{label}</span>
          {update.state === "downloading" ? <small>{Math.round(progress)}%</small> : null}
        </span>
        {update.state === "downloading" ? (
          <span className="progress">
            <i style={{ width: `${progress}%` }} />
          </span>
        ) : null}
      </span>
    </button>
  );
}
