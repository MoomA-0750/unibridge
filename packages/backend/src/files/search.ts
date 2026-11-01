import fs from "fs";
import path from "path";

// ---------------------------------------------------------------------------
// 名前で探す（「ファイル」パネルの検索欄。Unity の Project の検索と同じく、見ているフォルダの下を全部見る）
//
// - 空白で区切った語を、すべて名前に含むものを返す（大文字・小文字、全角・半角は区別しない）
// - .meta・隠しファイル、Unity が作るだけのフォルダ（Library など）は見ない
// - 見つかりすぎたら打ち切る（truncated）。打つたびに探すので、見るファイルの数にも上限を置く
// ---------------------------------------------------------------------------

export type SearchEntry = {
  name: string;
  type: "directory" | "file";
  path: string;
  ext: string | null;
  size: number | null;
  lastModified: string;
};

export type SearchResult = { entries: SearchEntry[]; truncated: boolean };

const MAX_RESULTS = 300;
/** 1回に見る数（ファイルとフォルダ）。大きなプロジェクトでも打つたびに返せる量 */
const MAX_VISITS = 200_000;
/** どこにあっても下を見ないフォルダ */
const SKIP_DIRS = new Set(["Library", "Temp", "Logs", "obj", "node_modules", "UserSettings"]);

function normalize(s: string): string {
  return s.normalize("NFKC").toLowerCase();
}

/**
 * root の下の base（root からの相対パス）より下を探す。path は root からの相対で返す。
 * base が root の外を指していたら例外（呼ぶ側で 400・404 にする）
 */
export async function searchByName(root: string, base: string, query: string): Promise<SearchResult> {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  const top = path.resolve(root);
  const start = path.resolve(top, base.replace(/^\/+/, ""));
  if (start !== top && !start.startsWith(top + path.sep)) throw new Error("Path traversal detected");
  const entries: SearchEntry[] = [];
  if (terms.length === 0) return { entries, truncated: false };
  let visits = 0;
  let truncated = false;
  // 浅い所から順に（近くにある物が先に出る）
  const queue = [start];
  while (queue.length > 0) {
    const dir = queue.shift()!;
    let list: fs.Dirent[];
    try {
      list = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue; // 読めないフォルダは飛ばす
    }
    list.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of list) {
      if (++visits > MAX_VISITS) return { entries, truncated: true };
      if (e.name.startsWith(".") || e.name.endsWith(".meta")) continue;
      const abs = path.join(dir, e.name);
      const isDir = e.isDirectory();
      if (isDir && !SKIP_DIRS.has(e.name)) queue.push(abs);
      const name = normalize(e.name);
      if (!terms.every((t) => name.includes(t))) continue;
      if (entries.length >= MAX_RESULTS) {
        truncated = true;
        continue;
      }
      let st: fs.Stats | null = null;
      try {
        st = await fs.promises.stat(abs);
      } catch {
        // 消えた・読めない物は大きさと日付を空にして出す
      }
      entries.push({
        name: e.name,
        type: isDir ? "directory" : "file",
        path: path.relative(top, abs).replace(/\\/g, "/"),
        ext: isDir ? null : path.extname(e.name) || null,
        size: isDir ? null : (st?.size ?? null),
        lastModified: (st?.mtime ?? new Date(0)).toISOString(),
      });
    }
    if (truncated && entries.length >= MAX_RESULTS) break;
  }
  return { entries, truncated };
}
