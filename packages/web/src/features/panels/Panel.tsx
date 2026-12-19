import { useEffect, useRef, useState } from "react";
import { useAppStore, currentBot } from "../../store/appStore";
import { PANEL_DEFS } from "./registry";
import { Icon } from "../../components/Icon";

export function Panel() {
  const path = useAppStore((s) => s.panelPath);
  const backPanel = useAppStore((s) => s.backPanel);
  const closePanel = useAppStore((s) => s.closePanel);
  const bot = useAppStore(currentBot);
  const key = path.at(-1);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ up: false, down: false });

  useEffect(() => {
    if (!key || !bot) return;
    void useAppStore.getState().ensurePanelData(key, bot.id);
  }, [key, bot?.id]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!key || !body) return;
    const update = () => {
      const up = body.scrollTop > 2;
      const down = body.scrollHeight - body.scrollTop - body.clientHeight > 2;
      setEdges((prev) =>
        prev.up === up && prev.down === down ? prev : { up, down },
      );
    };
    const resize = new ResizeObserver(update);
    const observeChildren = () => {
      resize.disconnect();
      resize.observe(body);
      for (const child of Array.from(body.children)) resize.observe(child);
    };
    const mutation = new MutationObserver(() => {
      observeChildren();
      update();
    });
    observeChildren();
    mutation.observe(body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    body.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    update();
    return () => {
      resize.disconnect();
      mutation.disconnect();
      body.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [key, bot?.id]);

  if (!key) return <aside id="panel" hidden />;
  const def = PANEL_DEFS[key];
  return (
    <aside
      id="panel"
      data-scroll-up={edges.up ? "" : undefined}
      data-scroll-down={edges.down ? "" : undefined}
    >
      <header>
        <button
          className="ib"
          title="返回"
          hidden={path.length === 1}
          onClick={backPanel}
        >
          <Icon name="chevron-left" />
        </button>
        <strong className="grow" id="panelTitle">
          {def.title}
        </strong>
        <button className="ib" title="关闭详情" onClick={closePanel}>
          <Icon name="x" />
        </button>
      </header>
      <div id="panelBody" ref={bodyRef}>
        {def.render()}
      </div>
    </aside>
  );
}
