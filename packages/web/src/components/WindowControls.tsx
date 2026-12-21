import { useEffect, useState } from "react";
import { Icon } from "./Icon";

export function WindowControls() {
  const bridge = window.sbotDesktop;
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!bridge?.customTitlebar) return;
    let active = true;
    void bridge.isMaximized?.().then((value) => {
      if (active) setMaximized(value);
    });
    bridge.onMaximizedChange?.(setMaximized);
    return () => {
      active = false;
    };
  }, [bridge]);

  if (!bridge?.customTitlebar) return null;

  return (
    <div id="windowControls">
      <button
        className="ib"
        title="最小化"
        onClick={() => bridge.minimize?.()}
      >
        <Icon name="minus" />
      </button>
      <button
        className="ib"
        title={maximized ? "还原" : "最大化"}
        onClick={() => bridge.toggleMaximize?.()}
      >
        <Icon name={maximized ? "copy" : "square"} />
      </button>
      <button className="ib" title="关闭" onClick={() => bridge.close?.()}>
        <Icon name="x" />
      </button>
    </div>
  );
}
