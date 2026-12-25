import type { RefObject } from "react";
import type { PreviewItem } from "../../types";
import type { ViewState } from "./useViewTransform";
import { ViewerText } from "./ViewerText";

const IMAGE_TRANSFORM = (view: ViewState) =>
  `translate(${view.x}px, ${view.y}px) scale(${view.scale}) rotate(${view.rotate}deg)`;

export function ViewerStage({
  item,
  kind,
  botId,
  view,
  dragging,
  stageRef,
  videoRef,
  audioRef,
  prevItem,
  nextItem,
  trackOffset = 0,
  trackAnimating = false,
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
  /** 多图时的相邻图片（三图轨道）：与当前图一起跟手移动 */
  prevItem?: PreviewItem;
  nextItem?: PreviewItem;
  trackOffset?: number;
  trackAnimating?: boolean;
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
      {kind === "image" && prevItem && nextItem ? (
        <div
          className={`viewerTrack${trackAnimating ? " settling" : ""}`}
          style={{ transform: `translate3d(${trackOffset}px, 0, 0)` }}
        >
          {(
            [
              [-1, prevItem, "prev"],
              [0, item, "cur"],
              [1, nextItem, "next"],
            ] as const
          ).map(([rel, slideItem, slot]) => (
            <div
              key={slot}
              className="viewerSlide"
              data-slide={slot}
              style={{ left: `${rel * 100}%` }}
            >
              <img
                // key 按 url：切到新图用新节点，避免旧图位图在新图加载前被浏览器继续画出
                key={slideItem.url}
                alt={rel === 0 ? "大图预览" : ""}
                aria-hidden={rel === 0 ? undefined : true}
                decoding="sync"
                src={slideItem.url}
                draggable={false}
                style={
                  rel === 0 ? { transform: IMAGE_TRANSFORM(view) } : undefined
                }
              />
            </div>
          ))}
        </div>
      ) : (
        <img
          alt="大图预览"
          hidden={kind !== "image"}
          src={kind === "image" ? item.url : undefined}
          draggable={false}
          style={kind === "image" ? { transform: IMAGE_TRANSFORM(view) } : undefined}
        />
      )}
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
