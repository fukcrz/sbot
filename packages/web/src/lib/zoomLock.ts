/**
 * 禁止整个网页被双指捏合缩放，保留单指滚动、选字、键盘与桌面缩放。
 * 图片查看器的图片舞台（.viewerStage，非 media/text）自己用 pointer 手势缩放图片，
 * 且 CSS touch-action:none，不在网页级拦截内。
 * - iOS Safari 忽略 meta user-scalable=no：用 gesture* 与多指 touchmove preventDefault 兜底；
 * - Android Chrome：meta maximum-scale=1/user-scalable=no + CSS touch-action:pan-x pan-y 为主，touchmove 兜底。
 */

/** 图片查看器里负责图片捏合缩放的舞台（非视频/文本舞台） */
function isImageStage(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    !!target.closest("#viewer .viewerStage:not(.media):not(.text)")
  );
}

export function installZoomLock(): void {
  // iOS Safari 的页面捏合手势事件：阻止默认即阻止页面缩放；查看器图片缩放走 pointer 事件，不受影响
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
    document.addEventListener(
      type,
      (e) => {
        e.preventDefault();
      },
      { passive: false },
    );
  }

  // 只拦双指及以上的 touchmove（单指滚动/选字手柄不拦），图片查看器图片舞台交给查看器自身手势
  document.addEventListener(
    "touchmove",
    (e) => {
      if (e.touches.length < 2) return;
      if (isImageStage(e.target)) return;
      e.preventDefault();
    },
    { passive: false },
  );
}
