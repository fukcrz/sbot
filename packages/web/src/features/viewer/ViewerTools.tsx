import type { RefObject } from "react";
import { Icon } from "../../components/Icon";
import type { ViewState } from "./useViewTransform";

export function ViewerTools({
  viewRef,
  resetView,
  setScale,
  applyView,
  hidden,
}: {
  viewRef: RefObject<ViewState>;
  resetView: () => void;
  setScale: (value: number) => void;
  applyView: (next: ViewState) => void;
  hidden?: boolean;
}) {
  return (
    <div className="viewerTools" hidden={hidden}>
      <button
        className="ib"
        title="缩小"
        onClick={() => setScale(viewRef.current.scale / 1.4)}
      >
        <Icon name="zoom-out" />
      </button>
      <button
        className="ib"
        title="放大"
        onClick={() => setScale(viewRef.current.scale * 1.4)}
      >
        <Icon name="zoom-in" />
      </button>
      <button
        className="ib"
        title="向左旋转"
        onClick={() =>
          applyView({
            ...viewRef.current,
            rotate: (viewRef.current.rotate - 90 + 360) % 360,
            x: 0,
            y: 0,
          })
        }
      >
        <Icon name="rotate-ccw" />
      </button>
      <button
        className="ib"
        title="向右旋转"
        onClick={() =>
          applyView({
            ...viewRef.current,
            rotate: (viewRef.current.rotate + 90) % 360,
            x: 0,
            y: 0,
          })
        }
      >
        <Icon name="rotate-cw" />
      </button>
      <button className="ib" title="还原" onClick={resetView}>
        <Icon name="maximize" />
      </button>
    </div>
  );
}
