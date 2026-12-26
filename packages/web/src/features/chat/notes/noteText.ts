/**
 * 普通消息正文与批注高亮之间的定位（与文档批注同一套偏移思路）：
 * 把消息正文（纯文本或渲染后的 Markdown）归一成一段文本，批注记下原文的起止偏移；
 * 高亮时按偏移在正文里把文字包进 `<mark class="mk">`，同一段被多条批注覆盖时合并成一个
 * mark（data-notes 记录全部批注 id，角标显示合并后的序号如 3+4），每条意见仍是独立条目。
 */
import { buildIndex, captureRange, type DocIndex } from "../../viewer/docText";

export interface CapturedMessageRange {
  excerpt: string;
  /** 原文在归一文本里的起止位置 */
  start: number;
  end: number;
  /** 超出单条上限被截断（按上限取前段） */
  clipped: boolean;
}

/** 选区 → 原文与偏移；空选区返回 null */
export function captureMessageRange(
  body: HTMLElement,
  range: Range,
  maxChars: number,
): CapturedMessageRange | null {
  const index = buildIndex(body);
  const found = captureRange(index, range);
  if (!found) return null;
  const clipped = found.excerpt.length > maxChars;
  const excerpt = clipped ? found.excerpt.slice(0, maxChars) : found.excerpt;
  return { excerpt, start: found.offset, end: found.offset + excerpt.length, clipped };
}

/** 去掉就地高亮，文本还原成一个文本节点（之后才重建索引） */
export function clearNoteMarks(root: HTMLElement): void {
  for (const mark of root.querySelectorAll("mark.mk")) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
  }
  root.normalize();
}

export interface NoteMarkRange {
  id: string;
  number: number;
  status: string;
  start: number;
  end: number;
}

const draftLike = (status: string) => status !== "sent";

/** 逐文本节点切分一次：被同一组批注覆盖的连续文字合成一个 mark；索引在调用后失效 */
export function wrapMessageMarks(root: HTMLElement, index: DocIndex, ranges: NoteMarkRange[]): void {
  if (!ranges.length) return;
  for (let n = 0; n < index.nodes.length; n++) {
    const from0 = index.nodeStart[n];
    const to0 = index.nodeEnd[n];
    if (to0 <= from0) continue;
    const owner: number[][] = Array.from({ length: to0 - from0 }, () => []);
    let touched = false;
    for (let r = 0; r < ranges.length; r++) {
      const s = Math.max(ranges[r].start, from0);
      const e = Math.min(ranges[r].end, to0);
      if (e <= s) continue;
      for (let i = s; i < e; i++) owner[i - from0].push(r);
      touched = true;
    }
    if (!touched) continue;
    let rest = index.nodes[n];
    let restStart = from0;
    let i = 0;
    while (i < owner.length) {
      const key = owner[i].join(",");
      let j = i + 1;
      while (j < owner.length && owner[j].join(",") === key) j++;
      const base = index.charStart[restStart];
      const rel = index.charStart[from0 + i] - base;
      const runLength = index.charEnd[from0 + j - 1] - base - rel;
      if (rel > 0) rest = rest.splitText(rel);
      const piece = rest;
      if (runLength < rest.length) rest = rest.splitText(runLength);
      if (owner[i].length) {
        const mark = document.createElement("mark");
        mark.className = "mk";
        const ids = owner[i].map((r) => ranges[r].id);
        mark.dataset.notes = ids.join(",");
        mark.dataset.n = owner[i].map((r) => ranges[r].number).join("+");
        mark.dataset.status = owner[i].some((r) => ranges[r].status === "failed")
          ? "failed"
          : owner[i].some((r) => draftLike(ranges[r].status))
            ? "draft"
            : "sent";
        piece.parentNode?.insertBefore(mark, piece);
        mark.appendChild(piece);
      }
      restStart += j - i;
      i = j;
    }
  }
}
