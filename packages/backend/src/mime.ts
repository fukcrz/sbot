import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname } from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".tsx": "text/plain; charset=utf-8",
  ".jsx": "text/plain; charset=utf-8",
  ".yaml": "text/plain; charset=utf-8",
  ".yml": "text/plain; charset=utf-8",
  ".toml": "text/plain; charset=utf-8",
  ".xml": "text/plain; charset=utf-8",
  ".ini": "text/plain; charset=utf-8",
  ".conf": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".py": "text/plain; charset=utf-8",
  ".sh": "text/plain; charset=utf-8",
  ".sql": "text/plain; charset=utf-8",
  ".zip": "application/zip",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function guessMime(path: string, kindHint?: string): string {
  const ext = extname(path).toLowerCase();
  if (MIME[ext]) return MIME[ext]!;
  const hint = (kindHint || "").toLowerCase().trim();
  if (hint) {
    if (hint.includes("/")) return hint;
    const mapped = MIME[`.${hint.replace(/^\./, "")}`];
    if (mapped) return mapped;
    if (hint === "image") return "image/png";
    if (hint === "video") return "video/mp4";
    if (hint === "audio") return "audio/mpeg";
    if (hint === "pdf") return "application/pdf";
    if (hint === "text") return "text/plain; charset=utf-8";
  }
  return "application/octet-stream";
}

function contentDisposition(name: string, download: boolean): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "file";
  const encoded = encodeURIComponent(name);
  return `${download ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** 流式返回文件，支持 Range（视频/音频预览拖动）。 */
export async function sendFileStream(
  req: FastifyRequest,
  reply: FastifyReply,
  input: { path: string; name: string; kind?: string; download?: boolean },
): Promise<FastifyReply> {
  let info;
  try {
    info = await stat(input.path);
  } catch {
    return reply.code(404).send({ error: "file_not_found", code: "NOT_FOUND" });
  }
  if (!info.isFile()) {
    return reply.code(404).send({ error: "file_not_found", code: "NOT_FOUND" });
  }

  const size = info.size;
  const type = guessMime(input.path, input.kind);
  reply.header("Content-Type", type);
  reply.header("Accept-Ranges", "bytes");
  reply.header("Content-Disposition", contentDisposition(input.name, !!input.download));
  reply.header("Cache-Control", "private, max-age=0, must-revalidate");

  const rangeHeader = req.headers.range;
  if (typeof rangeHeader === "string" && rangeHeader.startsWith("bytes=")) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) {
      reply.header("Content-Range", `bytes */${size}`);
      return reply.code(416).send();
    }
    const [, rawStart, rawEnd] = match;
    if (!rawStart && !rawEnd) {
      reply.header("Content-Range", `bytes */${size}`);
      return reply.code(416).send();
    }
    let start: number;
    let end: number;
    if (!rawStart) {
      // bytes=-N 后缀范围：最后 N 字节
      const suffix = Number(rawEnd);
      if (!Number.isFinite(suffix) || suffix <= 0) {
        reply.header("Content-Range", `bytes */${size}`);
        return reply.code(416).send();
      }
      start = Math.max(0, size - suffix);
      end = size - 1;
    } else {
      start = Number(rawStart);
      end = rawEnd ? Number(rawEnd) : size - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end)) {
        reply.header("Content-Range", `bytes */${size}`);
        return reply.code(416).send();
      }
      if (end > size - 1) end = size - 1;
    }
    if (start > end || start >= size || start < 0) {
      reply.header("Content-Range", `bytes */${size}`);
      return reply.code(416).send();
    }
    reply.header("Content-Range", `bytes ${start}-${end}/${size}`);
    reply.header("Content-Length", String(end - start + 1));
    reply.code(206);
    return reply.send(createReadStream(input.path, { start, end }));
  }

  reply.header("Content-Length", String(size));
  return reply.send(createReadStream(input.path));
}
