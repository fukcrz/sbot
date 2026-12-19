/** SKILL.md 元数据解析：优先用 front matter 的 name/description，缺省回退到正文标题与首段。 */

export interface SkillMeta {
  id: string;
  name: string;
  description: string;
}

function parseFrontMatter(text: string): { name?: string; description?: string } {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return {};
  const end = normalized.indexOf("\n---", 4);
  if (end < 0) return {};
  const block = normalized.slice(4, end);
  const out: { name?: string; description?: string } = {};
  for (const line of block.split("\n")) {
    const match = /^\s*(name|description)\s*:\s*(.+?)\s*$/.exec(line);
    if (match) {
      const value = match[2].replace(/^["']|["']$/g, "").trim();
      if (match[1] === "name") out.name = value;
      else out.description = value;
    }
  }
  return out;
}

export function parseSkillMeta(text: string, id: string): SkillMeta {
  const normalized = text.replace(/\r\n/g, "\n");
  const front = parseFrontMatter(normalized);
  const lines = normalized.split("\n");
  const heading = lines.find((line) => line.trim().startsWith("# "));
  const name = front.name || (heading ? heading.replace(/^#\s*/, "").trim() : id) || id;
  let description = front.description ?? "";
  if (!description) {
    let inFront = lines[0]?.trim() === "---";
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (inFront) {
        if (trimmed === "---" && i > 0) inFront = false;
        continue;
      }
      if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith("---")) continue;
      description = trimmed;
      break;
    }
  }
  return { id, name, description: description.slice(0, 300) };
}
