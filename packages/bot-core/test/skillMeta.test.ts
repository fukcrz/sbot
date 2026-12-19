import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSkillMeta } from "../src/skillMeta.ts";

test("reads name and description from front matter", () => {
  const text = "---\nname: 排版助手\ndescription: 把内容排成规范文档\n---\n\n# 正文标题\n\n正文第一段。\n";
  assert.deepEqual(parseSkillMeta(text, "skill-a"), {
    id: "skill-a",
    name: "排版助手",
    description: "把内容排成规范文档",
  });
});

test("falls back to first body paragraph when front matter has no description", () => {
  const text = "---\nname: 排版助手\n---\n\n# 正文标题\n\n这是正文第一段。\n\n第二段。\n";
  assert.deepEqual(parseSkillMeta(text, "skill-a"), {
    id: "skill-a",
    name: "排版助手",
    description: "这是正文第一段。",
  });
});

test("falls back to first body paragraph without front matter", () => {
  const text = "\n# 排版助手\n\n正文第一段。\n";
  assert.deepEqual(parseSkillMeta(text, "skill-a"), {
    id: "skill-a",
    name: "排版助手",
    description: "正文第一段。",
  });
});

test("falls back to id when neither name nor heading exists", () => {
  const text = "只有正文。\n";
  assert.deepEqual(parseSkillMeta(text, "skill-a"), {
    id: "skill-a",
    name: "skill-a",
    description: "只有正文。",
  });
});

test("truncates description to 300 chars", () => {
  const meta = parseSkillMeta(`${"字".repeat(400)}\n`, "skill-a");
  assert.equal(meta.description.length, 300);
});
