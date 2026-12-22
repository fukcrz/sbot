import { strFromU8, unzipSync } from "fflate";
import type { BotArchiveManifest } from "../types";

/** 客户端侧读取 `.sbot.zip` 的 manifest.json，用于展开可勾选的导入项 */
export function readArchiveManifest(buffer: ArrayBuffer): BotArchiveManifest {
  const unzipped = unzipSync(new Uint8Array(buffer));
  const raw = unzipped["manifest.json"];
  if (!raw) throw new Error("缺少 manifest.json");
  const manifest = JSON.parse(strFromU8(raw)) as Partial<BotArchiveManifest>;
  if (
    !manifest ||
    manifest.format !== "sbot-bot-archive" ||
    manifest.version !== 1 ||
    !Array.isArray(manifest.keys) ||
    !Array.isArray(manifest.providers) ||
    !Array.isArray(manifest.skills)
  ) {
    throw new Error("不是有效的 Bot 压缩包");
  }
  return manifest as BotArchiveManifest;
}
