import type { ImageTarget } from "../types";
import { copyText } from "./clipboard";

async function fetchImageBlob(url: string): Promise<Blob> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`image fetch ${response.status}`);
  return response.blob();
}

/** 剪贴板只接受 image/png：其他格式经 canvas 重编码；图片本身无法解码时抛错 */
async function toPng(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no canvas");
    ctx.drawImage(img, 0, 0);
    const png = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    if (!png) throw new Error("png encode failed");
    return png;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function extensionIn(text: string): string {
  const m = /\.([a-z0-9]{1,8})$/i.exec(text);
  return m ? m[1].toLowerCase() : "";
}

/** 真实响应类型 → 保存后缀：附件 URL 末段往往是文件 id，不能再固定当 png */
const MIME_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
  "image/x-icon": "ico",
};

function mimeExtension(type: string): string {
  return MIME_EXTENSIONS[type.split(";")[0]!.trim().toLowerCase()] ?? "";
}

function urlBaseName(url: string): string {
  try {
    const pathname = decodeURIComponent(new URL(url, location.href).pathname);
    return pathname.split("/").pop() ?? "";
  } catch {
    return "";
  }
}

/** 保存用的文件名：优先附件名，缺省取 URL 末段；没有扩展名时按 URL 末段扩展名，再按真实 MIME，最后才用 png */
export function imageFileName(image: ImageTarget, mime = ""): string {
  const base = urlBaseName(image.url);
  const raw = (image.name || "").trim() || base;
  if (!raw) return `图片.${mimeExtension(mime) || "png"}`;
  if (extensionIn(raw)) return raw;
  const ext = extensionIn(base) || mimeExtension(mime) || "png";
  return `${raw}.${ext}`;
}

/**
 * 复制图片到剪贴板：
 * 桌面壳有 writeImage 桥时走 IPC + 系统剪贴板（nativeImage），否则用 Clipboard API 写 PNG。
 * 失败抛错由调用方提示。
 */
export async function copyImage(image: ImageTarget): Promise<void> {
  const png = await toPng(await fetchImageBlob(image.url));
  const writeImage = window.sbotDesktop?.writeImage;
  if (writeImage) {
    const ok = await writeImage(new Uint8Array(await png.arrayBuffer()));
    if (!ok) throw new Error("clipboard write failed");
    return;
  }
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write)
    throw new Error("clipboard unsupported");
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

/** 保存图片：先取字节确认可读，再以 blob 触发下载（桌面壳的保存位置/另存为偏好照常生效） */
export async function saveImage(image: ImageTarget): Promise<void> {
  const blob = await fetchImageBlob(image.url);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = imageFileName(image, blob.type);
  document.body.append(a);
  a.click();
  a.remove();
  // 下载由浏览器/主进程接手后再释放，过早 revoke 会让下载拿不到内容
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** 在新标签页打开图片；桌面壳的窗口打开拦截会把它交给系统默认浏览器（与消息里的链接一致） */
export function openImageInNewTab(url: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.target = "_blank";
  a.rel = "noreferrer";
  document.body.append(a);
  a.click();
  a.remove();
}

/** 复制图片地址（原始可访问 URL 文本） */
export function copyImageUrl(url: string): Promise<boolean> {
  return copyText(url);
}
