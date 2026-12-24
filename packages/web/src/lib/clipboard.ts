/** 文本复制：优先 Clipboard API，不可用或被拒时回退 execCommand；返回是否成功 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 非安全上下文或被拒，走下面的回退
  }
  const ta = Object.assign(document.createElement("textarea"), { value: text });
  ta.style.cssText = "position:fixed;opacity:0";
  document.body.append(ta);
  try {
    ta.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    // 无论成败都移除临时输入框，不把选中态和隐藏节点留在页面上
    ta.remove();
  }
}
