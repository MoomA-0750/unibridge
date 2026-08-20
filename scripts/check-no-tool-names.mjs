#!/usr/bin/env node
/**
 * 特定のエディタ拡張の名前が、製品コードにベタ書きされていないかを検査する（D18）。
 *
 * この方針の出所はユーザーの言葉そのもの:
 *
 *   「独自実装するものは特定のツールだけに対応するものではなく
 *     グローバルに効く部分にして、無理なら全く別の形態を考える
 *     （例えば個別ツールに対応させる実装を拡張機能的に入れられるようにするとか）」
 *
 * 守るのが難しいのは、破るのが**その場では常に楽**だから。「NDMFのときだけ
 * こうする」と1行書けば目の前の問題は消える。消えるので、レビューでも
 * 「動いているから」で通ってしまう。だから人間の意志ではなく検査で止める。
 *
 * 個別ツールへの対応が本当に要るなら、コードに条件分岐を足すのではなく
 * `~/.unibridge/tool-data/` のデータ（D17）として外に出す。データなら
 * ユーザーが足せるし、unibridgeの版と独立に更新できる。
 *
 * **禁じるのは「振る舞い」であって「言及」ではない。**
 * 実測で分かったことをコメントに書く（「NDMFのbakeがこの経路で消える」等）のは
 * むしろ必要で、消すとコードが読めなくなる。だからコメント行は検査しない。
 * 見たいのは `if (typeName.StartsWith("nadena.dev"))` や
 * `ExecuteMenuItem("Tools/NDM Framework/...")` のような、**そのツールが在ることを
 * 前提に動く**コードのほうなので、コメントを除いた行だけを対象にする。
 *
 * 使い方:  node scripts/check-no-tool-names.mjs
 * 終了コード: 0 = 違反なし / 1 = 違反あり
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * 検査対象。**製品コードだけ**。
 * dev/ は設計文書、probe/ は実測用の使い捨てで、どちらも名指しして構わない
 */
const SCAN_DIRS = ["packages", "unity-editor", "scripts"];
const SCAN_EXTS = new Set([".ts", ".tsx", ".cs", ".mjs", ".js"]);

const SKIP_DIR_NAMES = new Set([
  "node_modules",
  ".next",
  "dist",
  "build",
  ".git",
  "dev", // 設計文書。ここでは名指ししてよい
]);

/** このファイル自身は、禁止語そのものを持つので当然除外する */
const SKIP_FILES = new Set([path.resolve(root, "scripts/check-no-tool-names.mjs")]);

/**
 * 禁止する語は **`tool-data/known-tools.json` から読む**（D18）。
 *
 * ここに直接書かないのは、この検査スクリプト自身が「特定ツールの知識を
 * コードに持つ」ことになってしまうから。ツールを足すときに触るのは
 * データ1箇所だけ、という形を検査器の側でも守る。
 *
 * 読むのは**配布元**（リポジトリの `tool-data/`）で、`~/.unibridge/tool-data/`
 * ではない。CIや他人のクローンでも同じ結果が出る必要があるため
 */
function loadForbidden() {
  const file = path.join(root, "tool-data", "known-tools.json");
  const data = JSON.parse(fs.readFileSync(file, "utf-8"));
  const out = [];
  for (const tool of data.tools ?? []) {
    for (const pattern of tool.patterns ?? []) {
      out.push({ re: new RegExp(pattern, "i"), label: tool.label ?? tool.id });
    }
  }
  if (out.length === 0) {
    throw new Error(`${file} からパターンを1つも読めませんでした`);
  }
  return out;
}

const FORBIDDEN = loadForbidden();

/**
 * 例外。ここに足すときは**理由を必ず書く**。
 * 「動かすために要る」は理由ではない（それは常に真なので何も選別しない）。
 */
const ALLOW = [
  {
    file: "packages/frontend/lib/i18n/ja.ts",
    why:
      "ユーザー向けの説明文。「QuestではlilToon等のシェーダーは通らない」のような" +
      "案内は、具体名を出さないと役に立たない。**分岐の条件には使っていない**",
  },
  {
    file: "packages/frontend/lib/i18n/en.ts",
    why: "同上（ja.ts の対訳）",
  },
];

/**
 * コメントだけの行か。
 *
 * 行全体がコメントの場合だけを落とす。`doThing(); // NDMFのため` のように
 * コードの後ろに付いた場合は**落とさない**（コード側が本体なので）。
 * ブロックコメントの途中行（` * ...`）も落とす
 */
function isCommentOnly(line) {
  const t = line.trim();
  return t.startsWith("//") || t.startsWith("*") || t.startsWith("/*");
}

function* walk(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIR_NAMES.has(e.name)) continue;
      yield* walk(full);
    } else if (SCAN_EXTS.has(path.extname(e.name))) {
      yield full;
    }
  }
}

const violations = [];

for (const dir of SCAN_DIRS) {
  for (const file of walk(path.join(root, dir))) {
    if (SKIP_FILES.has(path.resolve(file))) continue;
    const rel = path.relative(root, file);
    if (ALLOW.some((a) => a.file === rel)) continue;

    const lines = fs.readFileSync(file, "utf-8").split(/\r?\n/);
    lines.forEach((line, i) => {
      if (isCommentOnly(line)) return;
      // 同じツールが複数のパターンで当たっても1件として数える
      const hit = new Set();
      for (const f of FORBIDDEN) {
        if (f.re.test(line) && !hit.has(f.label)) {
          hit.add(f.label);
          violations.push({ rel, line: i + 1, label: f.label, text: line.trim() });
        }
      }
    });
  }
}

if (violations.length === 0) {
  console.log("[check-no-tool-names] OK - 製品コードに特定ツール名のベタ書きはありません");
  process.exit(0);
}

console.error(
  `[check-no-tool-names] 特定ツールの名前が製品コードに ${violations.length} 件あります。\n` +
    "個別ツールへの対応はコードの分岐ではなく ~/.unibridge/tool-data/ のデータで表現してください。\n"
);
for (const v of violations) {
  console.error(`  ${v.rel}:${v.line}  [${v.label}]`);
  console.error(`      ${v.text.slice(0, 160)}`);
}
process.exit(1);
