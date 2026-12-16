import type { ModelConfig } from "../types";

export function uid(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  return crypto.getRandomValues(new Uint32Array(4)).join("-") + Date.now();
}

export const clock = () =>
  new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export const modelLabel = (m: Partial<ModelConfig>) =>
  `${m.name || m.model || "未命名模型"}（${m.provider || "未指定供应商"}）`;

export function fileKind(f: File): string | null {
  if (f.type.startsWith("image/")) return "image";
  if (f.type.startsWith("video/")) return "video";
  if (f.type.startsWith("audio/")) return "audio";
  if (f.type === "application/pdf" || /\.pdf$/i.test(f.name)) return "pdf";
  return null;
}

const urls = new WeakMap<File, string>();
export function fileURL(f: File): string {
  let url = urls.get(f);
  if (!url) {
    url = URL.createObjectURL(f);
    urls.set(f, url);
  }
  return url;
}
