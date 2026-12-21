import { useEffect, useState } from "react";
import type { PreviewItem } from "../../types";
import { Markdown } from "../chat/Markdown";

const MARKDOWN_RE = /\.(md|markdown)$/i;

/** 文本类附件预览：Markdown 渲染排版，其余按等宽纯文本展示 */
export function ViewerText({ item }: { item: PreviewItem }) {
  const [state, setState] = useState<{
    status: "loading" | "ready" | "error";
    text: string;
  }>({ status: "loading", text: "" });

  useEffect(() => {
    const ctrl = new AbortController();
    setState({ status: "loading", text: "" });
    fetch(item.url, { signal: ctrl.signal })
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status));
        return res.text();
      })
      .then((text) => setState({ status: "ready", text }))
      .catch(() => {
        if (!ctrl.signal.aborted) setState({ status: "error", text: "" });
      });
    return () => ctrl.abort();
  }, [item.url]);

  if (state.status !== "ready") {
    return (
      <div className="viewerText status">
        {state.status === "loading" && <span className="viewerSpinner" />}
        {state.status === "loading" ? "加载中" : "加载失败"}
      </div>
    );
  }

  return (
    <div className="viewerText">
      {MARKDOWN_RE.test(item.name || "") ? (
        <Markdown text={state.text} className="viewerMd" />
      ) : (
        <pre className="viewerRaw">{state.text}</pre>
      )}
    </div>
  );
}
