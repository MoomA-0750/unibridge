import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { reportLog } from "../logs/bus.js";

// ---------------------------------------------------------------------------
// 個別のエディタ拡張についての知識を置く、唯一の場所（D17）
//
// unibridgeのコードは「どんなエディタ拡張が入っていても同じように動く仕組み」
// だけを持ち、「このツールのときはこうする」を書かない。それでも現実には
// ツール固有の知識が要るので、**コードではなくデータとして**ここに持つ。
//
// **このモジュールがツール名を知らないこと自体が仕様。** ここが知っているのは
// 「そういうディレクトリがある」ということだけで、中身の意味は知らない。
// 中身を読んで意味を与えるのは、その知識を使う側（メニューの除外リストなら
// メニュー機能、L4のレシピならレシピ実行器）。
//
// 詳しくは リポジトリ直下の tool-data/README.md
// ---------------------------------------------------------------------------

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 配布元（リポジトリ直下の `tool-data/`）。既定値が入っている */
function seedDir(): string {
  // src/tools/ からも dist/tools/ からも同じ深さでリポジトリ直下に届く
  return path.resolve(__dirname, "..", "..", "..", "..", "tool-data");
}

/**
 * 実際に読む場所。
 * `UNIBRIDGE_TOOL_DATA_DIR` で差し替えられる（テストと、複数台で共有する構成のため）
 */
export function toolDataDir(): string {
  const override = process.env.UNIBRIDGE_TOOL_DATA_DIR;
  if (override) return path.resolve(override);
  return path.join(os.homedir(), ".unibridge", "tool-data");
}

let seeded = false;

/**
 * 配布元の既定値を `~/.unibridge/tool-data/` へ複製する。
 *
 * **既にあるファイルは上書きしない。** ここはユーザーが手で直す場所なので、
 * unibridgeを更新するたびに書き戻すと、直したものが黙って消える。
 * 配布元に新しく増えたファイルだけが足される。
 *
 * 何度呼んでも安全で、2回目以降は何もしない。
 */
export function ensureToolData(): string {
  const dir = toolDataDir();
  if (seeded) return dir;
  seeded = true;

  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    reportLog("system", `[ToolData] ${dir} を作れませんでした: ${e}`, "error");
    return dir;
  }

  const seed = seedDir();
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(seed, { withFileTypes: true });
  } catch {
    // 配布元が無い構成（distだけを配った場合など）。作った空のディレクトリで続行する
    return dir;
  }

  const added: string[] = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const dest = path.join(dir, e.name);
    if (fs.existsSync(dest)) continue;
    try {
      fs.copyFileSync(path.join(seed, e.name), dest);
      added.push(e.name);
    } catch (e2) {
      reportLog("system", `[ToolData] ${e.name} を複製できませんでした: ${e2}`, "error");
    }
  }

  if (added.length > 0) {
    reportLog("system", `[ToolData] ${dir} に既定値を置きました: ${added.join(", ")}`);
  }
  return dir;
}

/**
 * データファイルを1つ読む。無ければ null（**無いのは異常ではない**。
 * ユーザーが消したかもしれないし、まだ誰も作っていないかもしれない）。
 *
 * 壊れたJSONは null にして続行する。ツール固有の知識が読めないことで
 * unibridge本体が止まってはいけない（本体はその知識が無くても動く前提で書かれている）。
 */
export function readToolData<T>(fileName: string): T | null {
  const file = path.join(ensureToolData(), fileName);
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf-8");
  } catch {
    return null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch (e) {
    reportLog("system", `[ToolData] ${fileName} を解釈できませんでした: ${e}`, "error");
    return null;
  }
}
