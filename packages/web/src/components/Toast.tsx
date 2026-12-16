import { useEffect, useRef } from "react";
import { useAppStore } from "../store/appStore";

export function Toast() {
  const toast = useAppStore((s) => s.toast);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    try {
      if (toast) {
        el.textContent = toast;
        el.showPopover();
      } else if (el.matches(":popover-open")) {
        el.hidePopover();
      }
    } catch {
      // Popover API not available; CSS fallback still shows text.
    }
  }, [toast]);

  return <div id="toast" role="status" popover="manual" ref={ref} />;
}
