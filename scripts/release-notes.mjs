// 发版说明：取上一个标签到当前提交之间的提交标题，生成 Release 说明。
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SILENT_TYPES = new Set(["chore", "docs", "test", "style", "build", "ci"]);
const TYPED_SUBJECT = /^([a-z]+)(?:\([^)]*\))?:\s+/;

function git(args) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true }).trim();
  } catch {
    return "";
  }
}

function noteLine(subject) {
  const text = subject.trim();
  if (text === "" || /^chore\(release\)/.test(text)) return undefined;
  const typed = TYPED_SUBJECT.exec(text);
  if (typed === null) return text;
  if (SILENT_TYPES.has(typed[1])) return undefined;
  const description = text.slice(typed[0].length).trim();
  return description === "" ? text : description;
}

const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const outFile = outIndex === -1 ? undefined : path.resolve(process.cwd(), args[outIndex + 1]);
const previousTag = git(["describe", "--tags", "--abbrev=0", "HEAD^"]);
const range = previousTag === "" ? "HEAD" : `${previousTag}..HEAD`;
const subjects = git(["log", "--no-merges", "--pretty=%s", range]).split("\n").filter(Boolean);
const lines = [];
for (const subject of subjects) {
  const line = noteLine(subject);
  if (line === undefined || lines.includes(line)) continue;
  lines.push(line);
}
const body = lines.map((line) => `· ${line}`).join("\n");
if (outFile === undefined) {
  process.stdout.write(body === "" ? "" : `${body}\n`);
} else {
  writeFileSync(outFile, body === "" ? "" : `${body}\n`);
}
