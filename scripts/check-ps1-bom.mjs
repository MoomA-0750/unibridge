#!/usr/bin/env node
/**
 * PowerShell のスクリプト（.ps1）に、ASCII 以外の字があるのに BOM が無いものを見つける。
 *
 * Windows PowerShell 5.1（`powershell`）は BOM の無い .ps1 を UTF-8 ではなく
 * その機械の既定の文字コード（日本語の Windows なら Shift_JIS）で読む。日本語のコメントや
 * 文字列があると読み違えて、引用符の対応が崩れ、構文エラーで止まる（2026-11-16、front.ps1）。
 * `pwsh`（7 以降）は BOM が無くても UTF-8 で読むが、Windows に標準で入っているのは 5.1 だけなので、
 * どちらで動かしても読めるよう BOM を付ける側にそろえる。
 *
 * 使い方:  node scripts/check-ps1-bom.mjs
 * 終了コード: 0 = 問題なし / 1 = BOM の無いものがある
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKIP = new Set(["node_modules", ".next", ".git", "dist", "build"]);

function* walk(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (SKIP.has(e.name) || e.name.startsWith(".next")) continue;
      yield* walk(path.join(dir, e.name));
    } else if (e.name.toLowerCase().endsWith(".ps1")) {
      yield path.join(dir, e.name);
    }
  }
}

const bad = [];
for (const file of walk(root)) {
  const b = fs.readFileSync(file);
  const bom = b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf;
  if (!bom && b.some((x) => x > 0x7f)) bad.push(path.relative(root, file));
}

if (bad.length === 0) {
  console.log("[check-ps1-bom] OK - ASCII 以外の字を含む .ps1 には全部 BOM があります");
  process.exit(0);
}
console.error(
  "[check-ps1-bom] BOM の無い .ps1 に ASCII 以外の字があります。Windows PowerShell 5.1 が読み違えて構文エラーになります。\n" +
    "UTF-8（BOM 付き）で保存し直してください:\n"
);
for (const f of bad) console.error(`  ${f}`);
process.exit(1);
