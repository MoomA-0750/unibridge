import fs from "fs";
import path from "path";

// ---------------------------------------------------------------------------
// Assets の中のシーン（.unity）とプレハブ（.prefab）を1回の走査で集める
//
// **以前はシーン一覧とプレハブ一覧が別々に、同期 I/O で Assets 全体をたどっていた。**
// 画面は Hierarchy を取り直すたびに両方を呼ぶので、そのたびに2回たどり、その間 backend が
// 止まっていた（tofu の 3740 ファイルで各約60ms）。非同期で1回たどり、続けて来た要求は
// 同じ結果を使う（ファイルが増えたことは画面が取り直しで知るので、長くは持たない）
// ---------------------------------------------------------------------------

export type AssetEntry = {
  /** プロジェクトからの相対パス（Unity に渡す形式） e.g. "Assets/scene/ama.unity" */
  assetPath: string;
  /** 拡張子を除いたファイル名 */
  name: string;
  /** 最終更新日時（ISO 8601） */
  lastModified: string;
  /** バイト数 */
  size: number;
};

export type AssetScan = { scenes: AssetEntry[]; prefabs: AssetEntry[] };

const SKIP_DIRS = new Set(["Library", "Temp", "Logs", "obj", ".git", "node_modules"]);
const MAX_DEPTH = 8;
/** 同じ結果を使い回す時間 */
const CACHE_MS = 2000;

let cache: { root: string; at: number; value: Promise<AssetScan> } | null = null;

async function walk(dir: string, projectRoot: string, depth: number, out: AssetScan): Promise<void> {
  if (depth > MAX_DEPTH) return;
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  const subdirs: Promise<void>[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) subdirs.push(walk(fullPath, projectRoot, depth + 1, out));
      continue;
    }
    if (!entry.isFile()) continue;
    const list = entry.name.endsWith(".unity")
      ? out.scenes
      : entry.name.endsWith(".prefab")
        ? out.prefabs
        : null;
    if (!list) continue;
    try {
      const stat = await fs.promises.stat(fullPath);
      list.push({
        assetPath: path.relative(projectRoot, fullPath).replace(/\\/g, "/"),
        name: entry.name.replace(/\.(unity|prefab)$/, ""),
        lastModified: stat.mtime.toISOString(),
        size: stat.size,
      });
    } catch {
      // 走査の途中で消えた
    }
  }
  await Promise.all(subdirs);
}

/** `Assets` の中のシーンとプレハブ（新しい順） */
export function scanAssets(projectRoot: string): Promise<AssetScan> {
  const now = Date.now();
  if (cache && cache.root === projectRoot && now - cache.at < CACHE_MS) return cache.value;
  const value = (async () => {
    const out: AssetScan = { scenes: [], prefabs: [] };
    await walk(path.join(projectRoot, "Assets"), projectRoot, 0, out);
    const newest = (a: AssetEntry, b: AssetEntry) => b.lastModified.localeCompare(a.lastModified);
    out.scenes.sort(newest);
    out.prefabs.sort(newest);
    return out;
  })();
  const entry = { root: projectRoot, at: now, value };
  cache = entry;
  // 走査が終わってから CACHE_MS だけ持つ。失敗したら持たない
  value.then(
    () => {
      entry.at = Date.now();
    },
    () => {
      if (cache === entry) cache = null;
    },
  );
  return value;
}

/** ファイルを書き換えた直後など、次の要求で必ずたどり直させる */
export function forgetAssetScan(): void {
  cache = null;
}
