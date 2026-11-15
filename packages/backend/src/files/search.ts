import fs from "fs";
import path from "path";
import { isInside } from "./paths.js";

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
 * Unity の Project の検索と同じ「t:型」で絞るときの、型ごとの拡張子（小文字・点なし）。
 * Unity の型名とよく使う別名を受ける（大文字・小文字は区別しない）
 */
const TYPE_EXTS: Record<string, string[]> = {
  material: ["mat"],
  prefab: ["prefab"],
  scene: ["unity"],
  sceneasset: ["unity"],
  texture: ["png", "jpg", "jpeg", "psd", "tga", "tif", "tiff", "exr", "hdr", "bmp", "gif"],
  texture2d: ["png", "jpg", "jpeg", "psd", "tga", "tif", "tiff", "exr", "hdr", "bmp", "gif"],
  animationclip: ["anim"],
  anim: ["anim"],
  animatorcontroller: ["controller"],
  controller: ["controller"],
  animatoroverridecontroller: ["overridecontroller"],
  avatarmask: ["mask"],
  shader: ["shader", "shadergraph"],
  script: ["cs"],
  monoscript: ["cs"],
  model: ["fbx", "obj", "blend", "dae", "3ds", "dxf"],
  mesh: ["fbx", "obj", "blend", "dae", "3ds", "dxf", "asset"],
  gameobject: ["prefab", "fbx", "obj", "blend"],
  audioclip: ["wav", "mp3", "ogg", "aif", "aiff", "flac"],
  font: ["ttf", "otf"],
  scriptableobject: ["asset"],
  asset: ["asset"],
  physicmaterial: ["physicmaterial"],
  playableasset: ["playable"],
  timelineasset: ["playable"],
  textasset: ["txt", "json", "xml", "bytes", "csv", "md"],
  unitypackage: ["unitypackage"],
};

/** 「t:型」で絞る拡張子。知らない型は null（何にも合わない） */
export function extsOfType(type: string): string[] | null {
  return TYPE_EXTS[normalize(type)] ?? null;
}

/** .meta に書かれたラベル（Unity の Asset Labels。`labels:` の下の `- 名前`） */
async function labelsOf(abs: string): Promise<string[]> {
  try {
    const meta = await fs.promises.readFile(`${abs}.meta`, "utf-8");
    const m = /^labels:\r?\n((?:\s*-\s*.+\r?\n?)+)/m.exec(meta);
    if (!m) return [];
    return m[1]
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*-\s*/, "").trim())
      .filter(Boolean)
      .map(normalize);
  } catch {
    return [];
  }
}

/**
 * root の下の base（root からの相対パス）より下を探す。path は root からの相対で返す。
 * base が root の外を指していたら例外（呼ぶ側で 400・404 にする）
 */
export async function searchByName(root: string, base: string, query: string): Promise<SearchResult> {
  const all = normalize(query).split(/\s+/).filter(Boolean);
  // Unity と同じ「t:型」「l:ラベル」。ほかの語は名前に含むもの
  const typeTerms = all.filter((t) => t.startsWith("t:") && t.length > 2).map((t) => t.slice(2));
  const labelTerms = all.filter((t) => t.startsWith("l:") && t.length > 2).map((t) => t.slice(2));
  const terms = all.filter((t) => !(t.startsWith("t:") && t.length > 2) && !(t.startsWith("l:") && t.length > 2));
  const typeExts = typeTerms.length
    ? new Set(typeTerms.flatMap((t) => extsOfType(t) ?? []))
    : null;
  const top = path.resolve(root);
  const start = path.resolve(top, base.replace(/^\/+/, ""));
  if (!isInside(top, start)) throw new Error("Path traversal detected");
  const entries: SearchEntry[] = [];
  if (terms.length === 0 && typeTerms.length === 0 && labelTerms.length === 0) return { entries, truncated: false };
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
      // 型・ラベルで絞るときはファイルだけ（Unity と同じく、型の合う物・ラベルをすべて持つ物）
      if (typeExts) {
        if (isDir) continue;
        const ext = path.extname(e.name).slice(1).toLowerCase();
        if (!typeExts.has(ext)) continue;
      }
      if (labelTerms.length) {
        if (isDir) continue;
        const labels = await labelsOf(abs);
        if (!labelTerms.every((l) => labels.includes(l))) continue;
      }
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
