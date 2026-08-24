// L4: レシピの読み込みと4分類を、**Unityを1度も起こさずに**測る。使い捨て。
//
// 測りたいのは次の5つ:
//   1. 正しいレシピが `ok` になるか
//   2. 未知の `schemaVersion` が `invalid` になり、**版だけを理由に出す**か
//      （別の版のフィールドへの文句が数十行並んで本当の理由が埋もれないか）
//   3. 壊れたJSONが `parse-error` になり、**行と列**が出るか
//   4. 形が違うもの（申告が中身より狭い・後ろのステップを指す）が `invalid` になるか
//   5. ★カタログが無い時に「型が見つかりません」と**言わない**か（`unverified`）
import fs from "fs";
import os from "os";
import path from "path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4-tool-data-"));
process.env.UNIBRIDGE_TOOL_DATA_DIR = dir;
// カタログの置き場も空のところへ向ける（5番のため。**本物を汚さない**）
const shots = fs.mkdtempSync(path.join(os.tmpdir(), "l4-shots-"));
process.env.SCREENSHOT_DIR = shots;

const adapters = path.join(dir, "adapters");
fs.mkdirSync(adapters, { recursive: true });

const TYPE_A = "Some.Ns.TypeA, Some.Asm";

function put(name: string, body: string) {
  fs.writeFileSync(path.join(adapters, `${name}.json`), body, "utf-8");
}

put("good", JSON.stringify({
  schemaVersion: 1,
  name: "足して2つ入れる",
  description: "",
  writes: "scene",
  steps: [
    { op: "add-component", typeId: TYPE_A },
    { op: "set-property", componentFromStep: 0, path: "flag", type: "Boolean", value: "true" },
  ],
}, null, 2));

put("future-version", JSON.stringify({
  schemaVersion: 99,
  name: "未来の版",
  writes: "scene",
  // 今の版では通らない形をわざと混ぜる（版の理由だけが出てほしい）
  steps: [{ op: "teleport", to: "somewhere" }],
}, null, 2));

// **わざと壊す**（3行目の末尾のカンマを落とす）
put("broken", '{\n  "schemaVersion": 1,\n  "name": "壊れている"\n  "writes": "scene"\n}');

put("narrow-writes", JSON.stringify({
  schemaVersion: 1,
  name: "申告が狭い",
  writes: "none",
  steps: [{ op: "add-component", typeId: TYPE_A }],
}, null, 2));

put("forward-ref", JSON.stringify({
  schemaVersion: 1,
  name: "後ろを指している",
  writes: "scene",
  steps: [
    { op: "set-property", componentFromStep: 1, path: "flag", type: "Boolean", value: "true" },
    { op: "add-component", typeId: TYPE_A },
  ],
}, null, 2));

put("simple-name", JSON.stringify({
  schemaVersion: 1,
  name: "単純名で指している",
  writes: "scene",
  steps: [{ op: "add-component", typeId: "TypeA" }],
}, null, 2));

const { listToolAdapters } = await import("../src/tools/adapters.js");

function show(title: string) {
  console.log(`\n==== ${title} ====`);
  for (const a of listToolAdapters().adapters) {
    const bits = [`${a.id}: ${a.state}`];
    if (a.foundSchemaVersion) bits.push(`版=${a.foundSchemaVersion}`);
    if (a.errorLine) bits.push(`行${a.errorLine}:${a.errorColumn}`);
    if (a.issues.length) bits.push(a.issues.map((i) => `${i.path}: ${i.message}`).join(" / "));
    if (a.refs.length) bits.push(a.refs.map((r) => `${r.id}=${r.state}`).join(", "));
    if (a.unverifiedCount) bits.push(`未確認${a.unverifiedCount}件`);
    console.log("  " + bits.join(" | "));
  }
}

show("1. カタログがまだ無い状態（未確認になるはず）");

// カタログを置いてから測り直す。TYPE_A は載せる（good が ok になるはず）が、
// simple-name の "TypeA" は載せない
fs.writeFileSync(
  path.join(shots, "component-types.json"),
  JSON.stringify({ ok: true, types: [{ id: TYPE_A }], excluded: [], totalScanned: 1 }),
  "utf-8"
);
show("2. カタログを置いた後");

// 3. 実行の入口が、`ok` でないレシピを断るか
const { getToolAdapter } = await import("../src/tools/adapters.js");
console.log("\n==== 3. 実行の入口 ====");
for (const id of ["good", "broken", "narrow-writes", "../../known-tools"]) {
  const a = getToolAdapter(id);
  console.log(`  ${id} → ${a ? a.state : "見つからない（パスとして拒否）"}`);
}

console.log(`\n（一時ディレクトリ: ${dir} / ${shots}）`);
