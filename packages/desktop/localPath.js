// 本机路径校验：只读 stat，返回是否为目录、绝对路径与名称；不可读或非绝对路径返回 null。
import { statSync } from "node:fs";
import path from "node:path";

export function inspectLocalPath(inputPath) {
  if (typeof inputPath !== "string" || !inputPath.trim() || !path.isAbsolute(inputPath)) return null;
  try {
    const stat = statSync(inputPath);
    return { isDirectory: stat.isDirectory(), path: inputPath, name: path.basename(inputPath) };
  } catch {
    return null;
  }
}
