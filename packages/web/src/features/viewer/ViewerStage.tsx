import type { RefObject } from "react";
import type { PreviewItem } from "../../types";
import type { ViewState } from "./useViewTransform";
import { ViewerText } from "./ViewerText";

export function ViewerStage({
  item,
  kind,
  botId,
  view,
  dragging,
  stageRef,
  videoRef,
  audioRef,
  handlers,
}: {
  item: PreviewItem;
  kind: PreviewItem["kind"] | "image";
  /** 批注按 Bot + 文件路径保存，发送时也发给这个 Bot */
  botId: string;
  view: ViewState;
  dragging: boolean;
  stageRef: RefObject<HTMLDivElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  audioRef: RefObject<HTMLAudioElement | null>;
  handlers: {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
    onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => void;
    onPointerCancel: (e: React.PointerEvent<HTMLDivElement>) => void;
    onDoubleClick: () => void;
    onContextMenu: (e: React.MouseEvent<HTMLDivElement>) => void;
  };
}) {
  return (
    <div
      className={`viewerStage${kind !== "image" ? " media" : ""}${
        kind === "text" ? " text" : ""
      }${dragging ? " dragging" : ""}`}
      tabIndex={kind === "text" ? 0 : undefined}
      ref={stageRef}
      {...handlers}
    >
      <img
        alt="大图预览"
        hidden={kind !== "image"}
        src={kind === "image" ? item.url : undefined}
        draggable={false}
        style={
          kind === "image"
            ? {
                transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale}) rotate(${view.rotate}deg)`,
              }
            : undefined
        }
      />
      <video
        ref={videoRef}
        controls
        playsInline
        hidden={kind !== "video"}
        src={kind === "video" ? item.url : undefined}
      />
      <audio
        ref={audioRef}
        controls
        hidden={kind !== "audio"}
        src={kind === "audio" ? item.url : undefined}
      />
      <iframe
        title="文件预览"
        hidden={kind !== "pdf"}
        src={kind === "pdf" ? item.url : undefined}
      />
      {kind === "text" && <ViewerText item={item} botId={botId} />}
    </div>
  );
}
