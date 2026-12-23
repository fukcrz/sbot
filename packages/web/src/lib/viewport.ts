/**
 * 把应用盒贴合 visual viewport：移动端键盘弹出时布局视口不变，
 * 只缩 visual viewport（并可能平移 offsetTop），不同步就会把标题栏顶出可视区。
 * 写入 --app-height / --app-top，由 body 规则消费；不支持时保持 100dvh 退回。
 */
export function installViewportFit(): void {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement;
  let frame = 0;
  const apply = () => {
    frame = 0;
    root.style.setProperty("--app-height", `${vv.height}px`);
    root.style.setProperty("--app-top", `${vv.offsetTop}px`);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(apply);
  };
  apply();
  vv.addEventListener("resize", schedule);
  vv.addEventListener("scroll", schedule);
}
