/**
 * 文档正文与批注高亮之间的定位：
 * 把渲染后的正文归一成一段纯文本（空白折叠、块之间补一个空格），批注记下原文在这段文本里的
 * 偏移与出现次数；高亮时按偏移包 `<mark>`。同一份文件内容下渲染结果确定，偏移稳定。
 */

/** 块级元素：进入时补一个空格，使跨块选区的原文与文档文本一致 */
const BLOCK_TAGS = new Set([
  "P", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "PRE", "TR", "TD", "TH",
  "DIV", "UL", "OL", "TABLE", "HR", "SECTION", "DL", "DT", "DD", "FIGURE",
]);

/** 可整块批注的元素：段落、列表项、各级标题、引用块、代码块、表格行 */
export const BLOCK_SELECTOR = "p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, tr";

export interface DocIndex {
  /** 归一后的正文 */
  text: string;
  nodes: Text[];
  nodeIndex: Map<Text, number>;
  /** 每个文本节点的字符在 text 里的起止位置 */
  nodeStart: number[];
  nodeEnd: number[];
  /** text 里每个字符对应的文本节点序号与原始偏移；块之间补的空格节点序号为 -1 */
  charNode: number[];
  charStart: number[];
  charEnd: number[];
}

const isSpace = (ch: string) =>
  ch === " " || ch === "\n" || ch === "\t" || ch === "\r" || ch === "\f" || ch === "\v" || ch === "\u00a0";

export function buildIndex(root: HTMLElement): DocIndex {
  const nodes: Text[] = [];
  const nodeIndex = new Map<Text, number>();
  const nodeStart: number[] = [];
  const nodeEnd: number[] = [];
  const charNode: number[] = [];
  const charStart: number[] = [];
  const charEnd: number[] = [];
  const chunks: string[] = [];
  let lastSpace = true;

  const pushSpace = () => {
    if (lastSpace) return;
    lastSpace = true;
    chunks.push(" ");
    charNode.push(-1);
    charStart.push(0);
    charEnd.push(0);
  };

  const pushText = (node: Text, literal: boolean) => {
    const data = node.data;
    const n = nodes.length;
    nodes.push(node);
    nodeIndex.set(node, n);
    nodeStart.push(charNode.length);
    if (literal) {
      // 代码块与纯文本预览：原样保留换行与缩进
      for (let i = 0; i < data.length; i++) {
        chunks.push(data[i]);
        charNode.push(n);
        charStart.push(i);
        charEnd.push(i + 1);
        lastSpace = isSpace(data[i]);
      }
      nodeEnd.push(charNode.length);
      return;
    }
    let run = -1;
    for (let i = 0; i < data.length; i++) {
      if (isSpace(data[i])) {
        if (run < 0) run = i;
        continue;
      }
      if (run >= 0) {
        if (!lastSpace) {
          chunks.push(" ");
          charNode.push(n);
          charStart.push(run);
          charEnd.push(run + 1);
          lastSpace = true;
        }
        run = -1;
      }
      chunks.push(data[i]);
      charNode.push(n);
      charStart.push(i);
      charEnd.push(i + 1);
      lastSpace = false;
    }
    if (run >= 0 && !lastSpace) {
      chunks.push(" ");
      charNode.push(n);
      charStart.push(run);
      charEnd.push(run + 1);
      lastSpace = true;
    }
    nodeEnd.push(charNode.length);
  };

  const walk = (node: Node, literal: boolean) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === Node.TEXT_NODE) pushText(child as Text, literal);
      else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement;
        // 图卡（SVG 文字与操作按钮）不进入正文索引，避免污染批注偏移与选区
        if (el.hasAttribute("data-no-index")) continue;
        if (el.tagName === "BR") pushSpace();
        else {
          if (BLOCK_TAGS.has(el.tagName)) pushSpace();
          walk(el, literal || el.tagName === "PRE");
        }
      }
    }
  };
  walk(root, false);

  return { text: chunks.join(""), nodes, nodeIndex, nodeStart, nodeEnd, charNode, charStart, charEnd };
}

/** 选区边界 → text 里的位置：start 取边界处或之后的第一个字符，end 取边界之前最后一个字符之后 */
function pointToIndex(index: DocIndex, container: Node, offset: number, edge: "start" | "end"): number {
  if (container.nodeType === Node.TEXT_NODE) {
    const n = index.nodeIndex.get(container as Text);
    if (n !== undefined) {
      let last = -1;
      for (let i = index.nodeStart[n]; i < index.nodeEnd[n]; i++) {
        if (index.charNode[i] !== n) continue;
        if (edge === "start") {
          if (index.charEnd[i] > offset) return i;
        } else if (index.charStart[i] < offset) last = i;
      }
      // 起点：边界在节点末尾之后取节点末尾；终点：边界之前的最后一个字符之后
      return edge === "start" ? index.nodeEnd[n] : last < 0 ? index.nodeStart[n] : last + 1;
    }
  }
  const probe = document.createRange();
  probe.setStart(container, offset);
  probe.collapse(true);
  if (edge === "start") {
    for (let n = 0; n < index.nodes.length; n++) {
      if (probe.comparePoint(index.nodes[n], 0) >= 0) return index.nodeStart[n];
    }
    return index.text.length;
  }
  for (let n = index.nodes.length - 1; n >= 0; n--) {
    const node = index.nodes[n];
    if (probe.comparePoint(node, node.length) < 0) return index.nodeEnd[n];
  }
  return 0;
}

export function findMatches(text: string, excerpt: string): number[] {
  const out: number[] = [];
  if (!excerpt) return out;
  for (let from = 0; ; from++) {
    const at = text.indexOf(excerpt, from);
    if (at < 0) break;
    out.push(at);
    from = at;
  }
  return out;
}

/** 选区 → 原文（取自归一文本，保证之后一定能按偏移高亮）；空选区返回 null */
export function captureRange(index: DocIndex, range: Range): { excerpt: string; offset: number; occurrence: number } | null {
  let start = pointToIndex(index, range.startContainer, range.startOffset, "start");
  let end = pointToIndex(index, range.endContainer, range.endOffset, "end");
  while (start < end && index.text[start] === " ") start++;
  while (end > start && index.text[end - 1] === " ") end--;
  if (end <= start) return null;
  const excerpt = index.text.slice(start, end);
  let occurrence = 0;
  for (let from = 0; ; occurrence++) {
    const at = index.text.indexOf(excerpt, from);
    if (at < 0 || at >= start) break;
    from = at + 1;
  }
  return { excerpt, offset: start, occurrence };
}

/** 原文在文档里的位置：偏移处仍是原文就用偏移，否则按出现次数找；找不到返回 null（原文已变化） */
export function locateExcerpt(index: DocIndex, excerpt: string, offset: number, occurrence: number): [number, number] | null {
  if (!excerpt) return null;
  if (offset >= 0 && index.text.startsWith(excerpt, offset)) return [offset, offset + excerpt.length];
  const at = findMatches(index.text, excerpt)[occurrence];
  return at === undefined ? null : [at, at + excerpt.length];
}

export function clearMarks(root: HTMLElement): void {
  for (const mark of root.querySelectorAll("mark.docMark")) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
  }
  root.normalize();
}

/** 复制选区时要单独成行的块级元素（表格单元格不单独成行，单元格之间补空格） */
const COPY_BLOCK_TAGS = new Set([
  "P", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "PRE", "TR",
  "DIV", "UL", "OL", "TABLE", "SECTION", "DL", "DT", "DD", "FIGURE", "HR",
]);

/** 选区落在单个文本节点里的部分（保留原始空白与换行） */
function sliceTextNode(node: Text, range: Range): string {
  if (!range.intersectsNode(node)) return "";
  const clipped = range.cloneRange();
  const bounds = document.createRange();
  bounds.selectNodeContents(node);
  if (clipped.compareBoundaryPoints(Range.START_TO_START, bounds) < 0) clipped.setStart(node, 0);
  if (clipped.compareBoundaryPoints(Range.END_TO_END, bounds) > 0) clipped.setEnd(node, node.length);
  if (clipped.collapsed) return "";
  return clipped.toString();
}

interface CopyToken {
  kind: "text" | "break";
  value?: string;
  pre?: boolean;
  hard?: boolean;
}

/**
 * 把浏览器选区转成可复制的纯文本：跳过图表等 data-no-index 卡片，
 * 块级元素之间保留换行，<br> 与代码块/纯文本预览里的原始换行和缩进原样保留；
 * 普通行内文本的连续空白折叠成一个空格（与页面渲染观感一致）。
 */
export function selectedPlainText(range: Range): string {
  if (range.collapsed) return "";
  const tokens: CopyToken[] = [];

  const walk = (node: Node, pre: boolean): boolean => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = sliceTextNode(node as Text, range);
      if (!value) return false;
      tokens.push({ kind: "text", value, pre, hard: false });
      return true;
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      const tag = el.tagName.toUpperCase();
      if (
        el.hasAttribute("data-no-index") ||
        tag === "SCRIPT" ||
        tag === "STYLE" ||
        tag === "NOSCRIPT" ||
        tag === "SVG" ||
        el.getAttribute("aria-hidden") === "true"
      ) {
        return false;
      }
      if (!range.intersectsNode(el)) return false;
      if (tag === "BR") {
        tokens.push({ kind: "break", hard: true });
        return true;
      }
      const before = tokens.length;
      if (tag === "TD" || tag === "TH") {
        const inner: CopyToken[] = [];
        const saved = tokens.length;
        let any = false;
        for (const child of Array.from(el.childNodes)) any = walk(child, pre) || any;
        inner.push(...tokens.splice(saved));
        if (!any) return false;
        tokens.push({ kind: "text", value: " ", pre: false, hard: false }, ...inner);
        return true;
      }
      const isBlock = COPY_BLOCK_TAGS.has(tag);
      if (isBlock) tokens.push({ kind: "break", hard: false });
      let any = false;
      for (const child of Array.from(el.childNodes)) {
        any = walk(child, pre || tag === "PRE") || any;
      }
      if (!any) {
        tokens.length = before;
        return false;
      }
      if (isBlock) tokens.push({ kind: "break", hard: false });
      return true;
    }
    if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
      let any = false;
      for (const child of Array.from(node.childNodes)) any = walk(child, pre) || any;
      return any;
    }
    return false;
  };
  const common = range.commonAncestorContainer;
  const commonEl = common.nodeType === Node.TEXT_NODE ? common.parentElement : (common as Element | null);
  if (commonEl?.closest?.("[data-no-index]")) return "";
  walk(common, !!commonEl?.closest?.("pre"));

  let out = "";
  let pendingBreak = false;
  const flushBreak = () => {
    if (!pendingBreak) return;
    if (out) {
      out = out.replace(/[ \t]+$/, "");
      if (out && !out.endsWith("\n")) out += "\n";
    }
    pendingBreak = false;
  };
  for (const token of tokens) {
    if (token.kind === "break") {
      if (token.hard) {
        flushBreak();
        if (out) out = `${out.replace(/[ \t]+$/, "")}\n`;
      } else if (out) {
        pendingBreak = true;
      }
      continue;
    }
    const value = token.value ?? "";
    if (!value) continue;
    if (token.pre) {
      flushBreak();
      out += value;
      continue;
    }
    let text = value.replace(/[ \t\r\n\f\v\u00a0]+/g, " ");
    if (!text) continue;
    flushBreak();
    if (!out || out.endsWith("\n")) text = text.replace(/^ +/, "");
    if (!text) continue;
    if (out.endsWith(" ") && text.startsWith(" ")) text = text.slice(1);
    out += text;
  }
  return out
    .replace(/[ \t]+$/gm, "")
    .replace(/^\n+/, "")
    .replace(/\n+$/, "");
}

export interface MarkRange {
  id: string;
  status: string;
  start: number;
  end: number;
}

/**
 * 把若干段 text 区间包进 `<mark class="docMark">`。同一段文字被多条批注覆盖时取范围最小的一条。
 * 逐文本节点一次切完，之后索引失效（下次先 clearMarks 归一再重建）。
 */
export function wrapExcerpts(root: HTMLElement, index: DocIndex, ranges: MarkRange[]): void {
  const ordered = [...ranges].sort((a, b) => b.end - b.start - (a.end - a.start));
  for (let n = 0; n < index.nodes.length; n++) {
    const from0 = index.nodeStart[n];
    const to0 = index.nodeEnd[n];
    if (to0 <= from0) continue;
    const owner = new Array<number>(to0 - from0).fill(-1);
    let touched = false;
    // 重叠时范围小的覆盖范围大的；一个节点里可以有多段、分别属于不同批注
    for (let r = 0; r < ordered.length; r++) {
      const s = Math.max(ordered[r].start, from0);
      const e = Math.min(ordered[r].end, to0);
      if (e <= s) continue;
      for (let i = s; i < e; i++) owner[i - from0] = r;
      touched = true;
    }
    if (!touched) continue;
    let rest = index.nodes[n];
    let restStart = from0;
    let i = 0;
    while (i < owner.length) {
      const r = owner[i];
      let j = i + 1;
      while (j < owner.length && owner[j] === r) j++;
      // rest 是原节点切剩下的一段：restStart 指向它在原节点里的第一个字符；i、j 是相对原节点起点的下标
      const base = index.charStart[restStart];
      const rel = index.charStart[from0 + i] - base;
      const runLength = index.charEnd[from0 + j - 1] - base - rel;
      if (rel > 0) rest = rest.splitText(rel);
      const piece = rest;
      if (runLength < rest.length) rest = rest.splitText(runLength);
      if (r >= 0) {
        const mark = document.createElement("mark");
        mark.className = "docMark";
        mark.dataset.note = ordered[r].id;
        mark.dataset.status = ordered[r].status;
        piece.parentNode?.insertBefore(mark, piece);
        mark.appendChild(piece);
      }
      restStart += j - i;
      i = j;
    }
  }
}

/** 选区起点所在的整块元素（段落、列表项、标题、引用块、代码块、表格行） */
export function blockOf(root: HTMLElement, node: Node): HTMLElement | null {
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  const block = el?.closest<HTMLElement>(BLOCK_SELECTOR) ?? null;
  return block && root.contains(block) ? block : null;
}

export function rangeOfBlock(block: HTMLElement): Range {
  const range = document.createRange();
  range.selectNodeContents(block);
  return range;
}
