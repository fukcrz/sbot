/**
 * 把独立弹层 <dialog> 精确贴合 visual viewport（top 对齐可视区顶部、底边贴键盘上沿）。
 * 浏览器在键盘弹起时会缩 visualViewport 并平移 offsetTop（不同浏览器平移量不同），且 body 带 zoom，
 * 单纯写 calc(var(--app-top)/var(--scale)) 很容易算错。这里用 getBoundingClientRect 实测偏差线性修正内联 top/height，
 * 不管浏览器平移多少、zoom 是多少都收敛到可视区。
 * 文档查看器 (#viewer) 与普通消息批注阅读页 (#notesReader) 共用。
 */
let dialogSlope: { key: string; top: number; height: number } | null = null;

export function calibrateDialog(dialog: HTMLElement) {
  if (!(dialog instanceof HTMLDialogElement) || !dialog.open) return;
  const zoomKey = getComputedStyle(document.documentElement).getPropertyValue("--scale") || "1";
  if (dialogSlope && dialogSlope.key === zoomKey) return;
  const prev = {
    top: dialog.style.top,
    height: dialog.style.height,
    bottom: dialog.style.bottom,
    margin: dialog.style.margin,
  };
  dialog.style.position = "fixed";
  dialog.style.margin = "0px";
  dialog.style.bottom = "auto";
  dialog.style.top = "0px";
  dialog.style.height = "100px";
  const r0 = dialog.getBoundingClientRect();
  dialog.style.top = "100px";
  dialog.style.height = "200px";
  const r1 = dialog.getBoundingClientRect();
  dialog.style.top = prev.top;
  dialog.style.height = prev.height;
  dialog.style.bottom = prev.bottom;
  dialog.style.margin = prev.margin;
  dialogSlope = {
    key: zoomKey,
    top: Math.abs(r1.top - r0.top) > 1 ? (r1.top - r0.top) / 100 : 1,
    height: Math.abs(r1.height - r0.height) > 1 ? (r1.height - r0.height) / 100 : 1,
  };
}

export function fitDialogToVisualViewport(dialog: HTMLElement) {
  // 关闭态/未挂载的 dialog 没有盒尺寸，套用拟合只会把内联高度叠成几倍视口
  if (!(dialog instanceof HTMLDialogElement) || !dialog.open || !dialog.isConnected) return;
  calibrateDialog(dialog);
  const slope = dialogSlope!;
  dialog.style.position = "fixed";
  dialog.style.margin = "0px";
  dialog.style.bottom = "auto";
  for (let i = 0; i < 2; i++) {
    const vv = window.visualViewport;
    const targetH = vv ? vv.height : window.innerHeight;
    // 目标是 visual viewport 的顶部与高度（vv.offsetTop 是相对布局视口的平移量），而不是布局视口的 0
    const targetTop = vv ? vv.offsetTop : 0;
    const r = dialog.getBoundingClientRect();
    const curTop = parseFloat(dialog.style.top) || 0;
    const curH = parseFloat(dialog.style.height) || targetH / slope.height;
    const nextTop = curTop + (targetTop - r.top) / slope.top;
    const nextH = curH + (targetH - r.height) / slope.height;
    dialog.style.top = `${Math.round(nextTop * 100) / 100}px`;
    dialog.style.height = `${Math.round(nextH * 100) / 100}px`;
  }
}

export function clearDialogFit(dialog: HTMLElement) {
  dialog.style.top = "";
  dialog.style.height = "";
  dialog.style.bottom = "";
  dialog.style.margin = "";
}
