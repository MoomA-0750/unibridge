// Claude の道具の使い方（packages/backend/assistant/guide.md）の分け方を確かめる。
//   cd packages/backend && npx tsx ../../dev/checks/assistant-guide.check.mts
// 落ちれば例外で止まる。印の打ち間違い（閉じ忘れ・<!-- outside--> など）で、外向けの文がパネルの指示に混ざる・黙って消えるのを防ぐ
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const guideFile = path.join(root, "packages/backend/assistant/guide.md");
const text = fs.readFileSync(guideFile, "utf8");

// 印は4つだけで、開いたら同じ種類で閉じる（入れ子にしない）
let open: string | null = null;
for (const [i, line] of text.split(/\r?\n/).entries()) {
  const m = /^<!-- (\/?)(panel|outside) -->$/.exec(line);
  if (m) {
    if (m[1]) assert.equal(open, m[2], `${i + 1} 行: 開いていない ${m[2]} を閉じた`);
    else assert.equal(open, null, `${i + 1} 行: ${open} の中で ${m[2]} を開いた`);
    open = m[1] ? null : m[2];
  } else if (/<!--/.test(line)) {
    assert.match(line, /^<!--.*-->$/, `${i + 1} 行: 注記は1行で書く`);
    assert.doesNotMatch(line, /^<!--\s*\/?\s*(panel|outside)\s*-->$/, `${i + 1} 行: 印の書き方が違う（<!-- panel --> の形で）`);
  }
}
assert.equal(open, null, `${open} を閉じていない`);

const { panelGuide } = await import("../../packages/backend/src/assistant/claude.ts");
const panel: string = panelGuide();
assert.doesNotMatch(panel, /<!--/, "パネルに注記が残った");
assert.match(panel, /Skill の道具/);
assert.match(panel, /unibridge-choices/);
assert.doesNotMatch(panel, /get_guide/, "外向けの文がパネルに混ざった");
// BOM が付いても同じ
assert.equal(panelGuide("﻿" + text), panel);

// 外（MCP の get_guide）
const mcp = path.join(root, "packages/backend/assistant/unibridge-mcp.mjs");
const call = (env: Record<string, string>, lines: object[]) => {
  const r = spawnSync(process.execPath, [mcp], {
    input: lines.map((l) => JSON.stringify(l)).join("\n") + "\n",
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", ...env },
    timeout: 10_000,
  });
  return r.stdout.trim().split("\n").map((l) => JSON.parse(l));
};
const reqs = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
  { jsonrpc: "2.0", id: 2, method: "tools/list" },
  { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_guide", arguments: {} } },
  { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "get_guide", arguments: { topic: "unibridge:expressions" } } },
];
const byId = (rs: any[]) => Object.fromEntries(rs.map((r) => [r.id, r]));
const outside = byId(call({}, reqs));
assert.ok(outside[1].result.instructions, "外では instructions を返す");
assert.equal(outside[2].result.tools.filter((t: any) => t._meta).length, 0, "外では alwaysLoad を付けない");
const og: string = outside[3].result.content[0].text;
assert.match(og, /get_guide/);
for (const s of ["unibridge-choices", "showToUser", "Skill の道具", "<!--"]) assert.ok(!og.includes(s), `外の使い方に ${s}`);
assert.match(outside[4].result.content[0].text, /パネルの外では/);
assert.doesNotMatch(outside[4].result.content[0].text, /^---/);

const inPanel = byId(call({ UNIBRIDGE_PERMISSION_UI: "1", UNIBRIDGE_ALWAYS_LOAD: "1" }, reqs.slice(0, 3)));
assert.equal(inPanel[1].result.instructions, undefined, "パネルでは instructions を返さない");
const pt = inPanel[2].result.tools;
assert.equal(pt.filter((t: any) => t._meta?.["anthropic/alwaysLoad"]).length, 16);
assert.ok(!pt.some((t: any) => t.name === "get_guide"), "get_guide は外だけ");
assert.ok(inPanel[3].error, "パネルで get_guide は呼べない");
console.log("ok");
process.exit(0);
