import crypto from "crypto";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { normalizeAssetPath } from "./paths.js";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { zipExtractRoot } from "./zip-packages.js";

// ---------------------------------------------------------------------------
// 別のプロジェクトのアセットを、今のプロジェクトへ持ってくる（Claude の copy_from_project）。
//
// ★Claude から「別のプロジェクトを参照して何かを持ってくる」ことができなかった（2026-11-15、本人の要望）。
//   ファイルを写すだけだと、写した先の .meta の GUID がほかのアセットとぶつかったとき Unity が振り直し、
//   参照が切れる。そこで、選んだもの（と、それが参照する同じプロジェクトの中のアセット）を
//   GUID ごと .unitypackage に詰め、今までの取り込み（package-import）で入れる。Unity の
//   「Export Package → Import Package」と同じ結果になり、元のプロジェクトの Unity は起こさない。
//
// 今のプロジェクトにもう同じ GUID のアセットがあるもの（同じパッケージ・同じ素材）は持ってこない
// （取り込むと、そちらを上書きしてしまう）。同じパスに別の GUID のものがあるものも持ってこない。
// どちらも返して、呼ぶ側に知らせる
// ---------------------------------------------------------------------------

const GUID_LINE = /^guid:\s*([0-9a-f]{32})\s*$/m;
const GUID_REF = /guid:\s*([0-9a-f]{32})/g;
/** 中の参照（guid: ...）を読むアセット（Unity の YAML のもの） */
const YAML_EXT = new Set([
  ".prefab", ".unity", ".mat", ".asset", ".controller", ".overridecontroller", ".anim", ".mask",
  ".playable", ".physicmaterial", ".physicsmaterial2d", ".lighting", ".signal", ".spriteatlas",
  ".terrainlayer", ".mixer", ".brush", ".flare", ".rendertexture", ".cubemap", ".guiskin", ".fontsettings",
]);

export type CopyItem = { guid: string; path: string; folder: boolean; size: number };

export type CopyPlan = {
  /** 持ってくるもの（フォルダも含む。親フォルダは GUID を保つために入れる） */
  items: CopyItem[];
  /** 今のプロジェクトにもう同じ GUID があるので持ってこないもの（今のプロジェクトでのパス） */
  alreadyPresent: { path: string; existingPath: string }[];
  /** 同じパスに別の GUID のものがあるので持ってこないもの */
  conflicts: string[];
  /** 参照しているが、元のプロジェクトの Assets に無いもの（パッケージの中など）の数 */
  outsideRefs: number;
  /** 頼まれたが元のプロジェクトに無いパス */
  missing: string[];
  totalBytes: number;
};

/**
 * Assets の下の .meta から GUID → パス（`Assets/...`）を作る。
 * ★ 2026-11-15: 両方のプロジェクトの .meta を、呼ぶたびに同期で全部読んでいた（dryRun で 1 回、本番でもう 1 回。
 *   その間 backend の要求が全部止まる）。非同期で読み、プロジェクトごとに短い間だけ控える
 *   （Assets の更新時刻が変わったら読み直す。深いところの変化は控えの時間が切れれば拾う）
 */
const GUID_MAP_TTL_MS = 30_000;
const guidMaps = new Map<string, { at: number; sig: string; map: Promise<Map<string, string>> }>();

async function assetsSignature(projectRoot: string): Promise<string> {
  try {
    const st = await fs.promises.stat(path.join(projectRoot, "Assets"));
    return String(st.mtimeMs);
  } catch {
    return "none";
  }
}

async function guidMap(projectRoot: string): Promise<Map<string, string>> {
  const key = path.resolve(projectRoot);
  const sig = await assetsSignature(key);
  const hit = guidMaps.get(key);
  if (hit && hit.sig === sig && Date.now() - hit.at < GUID_MAP_TTL_MS) return hit.map;
  const map = buildGuidMap(key);
  guidMaps.set(key, { at: Date.now(), sig, map });
  map.catch(() => guidMaps.delete(key));
  return map;
}

async function buildGuidMap(projectRoot: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const walk = async (absDir: string, rel: string): Promise<void> => {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    const subdirs: Promise<void>[] = [];
    const metas: Promise<void>[] = [];
    for (const e of entries) {
      const childRel = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        // Unity が読まないフォルダ（名前が . で始まる・~ で終わる）は飛ばす
        if (!e.name.startsWith(".") && !e.name.endsWith("~")) subdirs.push(walk(path.join(absDir, e.name), childRel));
        continue;
      }
      if (!e.name.endsWith(".meta")) continue;
      metas.push(
        readGuid(path.join(absDir, e.name)).then((guid) => {
          if (guid) map.set(guid, childRel.slice(0, -".meta".length));
        }),
      );
    }
    await Promise.all(metas);
    await Promise.all(subdirs);
  };
  await walk(path.join(projectRoot, "Assets"), "Assets");
  return map;
}

async function readGuid(metaAbs: string): Promise<string | null> {
  let fh: fs.promises.FileHandle | null = null;
  try {
    fh = await fs.promises.open(metaAbs, "r");
    const buf = Buffer.alloc(400);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return GUID_LINE.exec(buf.toString("utf-8", 0, bytesRead))?.[1] ?? null;
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** `Assets/...` を正規化する（Assets の外・.meta・.. は null）。files/paths.ts と同じもの */
export { normalizeAssetPath };

/** 持ってくるものを決める（まだ何も書かない） */
export async function planCopy(fromRoot: string, toRoot: string, paths: string[], withDependencies: boolean): Promise<CopyPlan> {
  const [fromMap, toMap] = await Promise.all([guidMap(fromRoot), guidMap(toRoot)]);
  const byPath = new Map([...fromMap].map(([g, p]) => [p, g]));
  const picked = new Map<string, string>(); // guid → path
  const missing: string[] = [];
  let outsideRefs = 0;
  const outsideSeen = new Set<string>();
  const queue: string[] = [];

  const add = (rel: string) => {
    const guid = byPath.get(rel);
    if (!guid || picked.has(guid)) return;
    picked.set(guid, rel);
    queue.push(rel);
  };
  const addTree = (rel: string) => {
    add(rel);
    const abs = path.join(fromRoot, rel);
    if (fs.statSync(abs).isDirectory()) {
      for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
        if (e.name.endsWith(".meta") || e.name.startsWith(".") || e.name.endsWith("~")) continue;
        addTree(`${rel}/${e.name}`);
      }
    }
  };

  for (const raw of paths) {
    const rel = normalizeAssetPath(raw);
    if (!rel || rel === "Assets" || !fs.existsSync(path.join(fromRoot, rel)) || !byPath.has(rel)) {
      missing.push(raw);
      continue;
    }
    addTree(rel);
  }

  // 参照をたどる（同じプロジェクトの Assets にあるものだけ）
  if (withDependencies) {
    while (queue.length) {
      const rel = queue.shift()!;
      const abs = path.join(fromRoot, rel);
      if (!YAML_EXT.has(path.extname(rel).toLowerCase())) continue;
      let text: string;
      try {
        if (!fs.statSync(abs).isFile()) continue;
        text = fs.readFileSync(abs, "utf-8");
      } catch {
        continue;
      }
      if (!text.startsWith("%YAML")) continue;
      for (const m of text.matchAll(GUID_REF)) {
        const g = m[1];
        // 全部 0 や f の GUID は Unity の組み込み（Default-Material など）
        if (/^0+$/.test(g) || /^0{16}[ef]0{15}$/.test(g)) continue;
        const dep = fromMap.get(g);
        if (dep) add(dep);
        else if (!outsideSeen.has(g)) {
          outsideSeen.add(g);
          outsideRefs++;
        }
      }
    }
  }

  // 親フォルダも入れる（フォルダの .meta が無いと、取り込んだ先でフォルダの GUID が変わる）
  for (const rel of [...picked.values()]) {
    let p = path.posix.dirname(rel);
    while (p !== "Assets" && p !== "." && p) {
      const g = byPath.get(p);
      if (g && !picked.has(g)) picked.set(g, p);
      p = path.posix.dirname(p);
    }
  }

  const items: CopyItem[] = [];
  const alreadyPresent: CopyPlan["alreadyPresent"] = [];
  const conflicts: string[] = [];
  let totalBytes = 0;
  for (const [guid, rel] of [...picked].sort((a, b) => a[1].localeCompare(b[1]))) {
    const abs = path.join(fromRoot, rel);
    const folder = fs.statSync(abs).isDirectory();
    const existing = toMap.get(guid);
    if (existing) {
      // フォルダは同じものが既にあってよい（中身だけ入る）
      if (!folder) alreadyPresent.push({ path: rel, existingPath: existing });
      continue;
    }
    if (fs.existsSync(path.join(toRoot, rel))) {
      // 同じ名前のフォルダが既にあれば、中身だけそこに入る（フォルダの GUID が違っても困らない）
      if (!folder) conflicts.push(rel);
      continue;
    }
    const size = folder ? 0 : fs.statSync(abs).size;
    totalBytes += size;
    items.push({ guid, path: rel, folder, size });
  }
  return { items, alreadyPresent, conflicts, outsideRefs, missing, totalBytes };
}

// --- .unitypackage（tar.gz）を書く --------------------------------------------

function tarHeader(name: string, size: number): Buffer {
  const h = Buffer.alloc(512, 0);
  h.write(name, 0, 100, "utf-8");
  h.write("0000644\0", 100, "ascii");
  h.write("0000000\0", 108, "ascii");
  h.write("0000000\0", 116, "ascii");
  h.write(size.toString(8).padStart(11, "0") + "\0", 124, "ascii");
  h.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, "0") + "\0", 136, "ascii");
  h.write("        ", 148, "ascii");
  h.write("0", 156, "ascii");
  h.write("ustar\0", 257, "ascii");
  h.write("00", 263, "ascii");
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
  return h;
}

async function* tarEntries(fromRoot: string, items: CopyItem[]): AsyncGenerator<Buffer> {
  const pad = (n: number) => (n % 512 === 0 ? null : Buffer.alloc(512 - (n % 512), 0));
  const file = async function* (name: string, abs: string) {
    const size = fs.statSync(abs).size;
    yield tarHeader(name, size);
    for await (const chunk of fs.createReadStream(abs)) yield chunk as Buffer;
    const p = pad(size);
    if (p) yield p;
  };
  const data = function* (name: string, body: Buffer) {
    yield tarHeader(name, body.length);
    yield body;
    const p = pad(body.length);
    if (p) yield p;
  };
  for (const it of items) {
    const abs = path.join(fromRoot, it.path);
    if (!it.folder) yield* file(`${it.guid}/asset`, abs);
    yield* file(`${it.guid}/asset.meta`, `${abs}.meta`);
    yield* data(`${it.guid}/pathname`, Buffer.from(it.path, "utf-8"));
  }
  yield Buffer.alloc(1024, 0);
}

/** 決めたものを .unitypackage にする（取り込みの一時置き場に置く。取り込みが終わったら worker が消す） */
export async function writeCopyPackage(fromRoot: string, items: CopyItem[], label: string): Promise<string> {
  const dir = path.join(zipExtractRoot(), crypto.randomUUID());
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `${label.replace(/[^A-Za-z0-9._-]/g, "-")}.unitypackage`);
  await pipeline(Readable.from(tarEntries(fromRoot, items)), zlib.createGzip(), fs.createWriteStream(dest));
  return dest;
}
