#!/usr/bin/env node
/**
 * 画面の日本語（Web の packages/frontend/lib/i18n/ja.ts と Windows アプリの app/Strings.ja.resx）に、決まりで使わない語が戻っていないかを検査する。
 * 決まりと用語の表は docs/ui-wording.md。
 *
 * 見るのは値の文字列だけ（コメントとキー名は見ない）。
 * 語によっては正しい使い方もある（「版」は「版権」など）ので、表の語は誤検知の少ない形で持つ。
 *
 * 使い方:  node scripts/check-ui-wording.mjs
 * 終了コード: 0 = 違反なし / 1 = 違反あり
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = path.join(root, "packages/frontend/lib/i18n/ja.ts");

/** [見つける形, 使う語] */
const BANNED = [
  [/落と(す|し|さ|せ)/, "ダウンロード"],
  [/(?<![出初])版(?!権)/, "バージョン"],
  [/(?<!小)窓/, "ウィンドウ"],
  [/下調べ/, "事前チェック"],
  [/進み具合/, "進行状況"],
  [/起こし直/, "再起動"],
  [/走らせ/, "実行"],
  [/(する|した|できる)？/, "丁寧語（〜しますか？）"],
];

const src = fs.readFileSync(file, "utf8");
const problems = [];
// Windows アプリの日本語（<value> の中だけを見る）
const resx = fs.readFileSync(path.join(root, "app/Strings.ja.resx"), "utf8");
for (const m of resx.matchAll(/<data name="([^"]+)"[^>]*>\s*<value>([\s\S]*?)<\/value>/g)) {
  for (const [re, use] of BANNED) {
    if (re.test(m[2])) problems.push(`Strings.ja.resx ${m[1]}: 「${m[2].match(re)[0]}」→ ${use}: ${m[2]}`);
  }
}
src.split("\n").forEach((line, i) => {
  const code = line.replace(/^\s*\/\/.*$/, "");
  if (/"assistant\.example\d*"/.test(code)) return; // 利用者が打つ例文（常体のままでよい）
  for (const m of code.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
    const text = m[1];
    if (/^[\w.+\-]+$/.test(text)) continue; // キー名
    for (const [re, use] of BANNED) {
      if (re.test(text)) problems.push(`ja.ts:${i + 1}: 「${text.match(re)[0]}」→ ${use}: ${text}`);
    }
  }
});

if (problems.length) {
  console.error(`画面の日本語に、決まり（docs/ui-wording.md）で使わない語があります（${problems.length}件）:`);
  for (const p of problems) console.error("  " + p);
  process.exit(1);
}
console.log("check-ui-wording: OK");
