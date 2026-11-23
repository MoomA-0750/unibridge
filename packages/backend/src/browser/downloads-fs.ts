// =============================================================================
// 落としたもの（config.browserDir/downloads）を見て回る・展開する・プロジェクトへ写す
//
// BOOTH の配布物は zip で、中に .unitypackage と説明書・テクスチャ・PSD が入っている。
// 展開せずに中を見られる（どれが本体か分かる）ようにし、必要なら展開してから選ぶ。
// zip の中のファイル名は、Windows で作られたものは Shift_JIS のことが多い（UTF-8 の印が無い）。
// そのまま読むと文字化けするので、印が無ければ Shift_JIS として読む
// =============================================================================

import { listUnityPackage, listUnityPackagesInZip, type PackageItem } from "../files/unitypackage.js";
import { finishTask, startTask, type LocalTask } from "../tasks/registry.js";
import fs from "fs";
import path from "path";
import yauzl from "yauzl";
import { execFile } from "child_process";
import { downloadsDir } from "./session.js";
import { isInside } from "../files/paths.js";

export type DownloadEntry = {
  name: string;
  type: "directory" | "file";
  /** downloads からの相対パス（Unix スラッシュ）。zip の中は `a.zip!/中/の/パス` */
  path: string;
  ext: string | null;
  size: number | null;
  lastModified: string;
};

export class DownloadPathError extends Error {}

/** downloads の中を指しているか確かめて絶対パスにする（外は断る） */
export function resolveDownload(rel: string): string {
  // `blm:` は BOOTH Library Manager のフォルダ（読み取り専用の外の置き場）を指す印。ここは downloads の中だけ
  // （書く・消す・動かす操作が通る道）なので、BLM のパスは断る。読むだけの操作は routes/browser.ts の resolveReadable
  if (rel.startsWith("blm:")) throw new DownloadPathError(rel);
  const root = path.resolve(downloadsDir());
  const abs = path.resolve(root, rel.replace(/^\/+/, ""));
  if (!isInside(root, abs)) throw new DownloadPathError(rel);
  return abs;
}

function extOf(name: string): string | null {
  const e = path.extname(name).toLowerCase();
  return e || null;
}

export function listDownloadDir(rel: string): DownloadEntry[] {
  const abs = resolveDownload(rel);
  if (!fs.existsSync(abs)) return [];
  return fs
    .readdirSync(abs, { withFileTypes: true })
    // 落としている途中のもの・隠しファイルは出さない
    .filter((e) => !e.name.endsWith(".crdownload") && !e.name.endsWith(".part") && !e.name.startsWith("."))
    .map((e) => {
      const st = fs.statSync(path.join(abs, e.name));
      const dir = e.isDirectory();
      return {
        name: e.name,
        type: dir ? ("directory" as const) : ("file" as const),
        path: path.posix.join(rel.replace(/\\/g, "/"), e.name).replace(/^\/+/, ""),
        ext: dir ? null : extOf(e.name),
        size: dir ? null : st.size,
        lastModified: st.mtime.toISOString(),
      };
    })
    .sort((a, b) => (a.type === b.type ? b.lastModified.localeCompare(a.lastModified) : a.type === "directory" ? -1 : 1));
}

type ZipItem = { name: string; size: number; dir: boolean; mtime: Date };

/** zip の中の名前を読む（UTF-8 の印が無ければ Shift_JIS） */
function decodeName(entry: yauzl.Entry): string {
  const raw = entry.fileName as unknown as Buffer;
  const utf8 = (entry.generalPurposeBitFlag & 0x800) !== 0;
  try {
    return new TextDecoder(utf8 ? "utf-8" : "shift_jis", { fatal: true }).decode(raw);
  } catch {
    return new TextDecoder("utf-8").decode(raw);
  }
}

function readZip(abs: string): Promise<ZipItem[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(abs, { lazyEntries: true, autoClose: true, decodeStrings: false }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error("cannot open zip"));
      const out: ZipItem[] = [];
      zip.on("error", reject);
      zip.on("end", () => resolve(out));
      zip.on("entry", (entry: yauzl.Entry) => {
        const name = decodeName(entry);
        if (!name.split("/").includes("__MACOSX")) {
          out.push({ name, size: entry.uncompressedSize, dir: name.endsWith("/"), mtime: entry.getLastModDate() });
        }
        zip.readEntry();
      });
      zip.readEntry();
    });
  });
}

/** zip の中の、inner（`中/の/` のような前置き）の直下を並べる */
export async function listZip(zipRel: string, inner: string): Promise<DownloadEntry[]> {
  const items = await readZip(resolveDownload(zipRel));
  const prefix = inner.replace(/^\/+|\/+$/g, "");
  const base = prefix ? prefix + "/" : "";
  const seen = new Map<string, DownloadEntry>();
  for (const it of items) {
    if (!it.name.startsWith(base)) continue;
    const rest = it.name.slice(base.length);
    if (!rest) continue;
    const [head, ...tail] = rest.split("/");
    const isDir = tail.length > 0 || it.dir;
    if (seen.has(head)) continue;
    seen.set(head, {
      name: head,
      type: isDir ? "directory" : "file",
      path: `${zipRel}!/${base}${head}`,
      ext: isDir ? null : extOf(head),
      size: isDir ? null : it.size,
      lastModified: it.mtime.toISOString(),
    });
  }
  return [...seen.values()].sort((a, b) =>
    a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1,
  );
}

/**
 * zip を同じ場所の同じ名前のフォルダへ展開する（同名があれば番号を付ける）。
 * **zip の中の名前でフォルダの外へ出させない**（`../` を含みうる）
 */
export async function extractZip(zipRel: string): Promise<string> {
  const abs = resolveDownload(zipRel);
  // ★進み具合を「裏の仕事」に出す（大きな zip は数十秒かかるのに、終わるまで何も見えなかった）
  const task = startTask("extract", path.basename(abs));
  try {
    const out = await extractZipInto(abs, task);
    finishTask(task, { result: out });
    return out;
  } catch (e) {
    finishTask(task, { error: e });
    throw e;
  }
}

async function extractZipInto(abs: string, task: LocalTask): Promise<string> {
  const dir0 = abs.replace(/\.zip$/i, "");
  let dir = dir0;
  for (let i = 1; fs.existsSync(dir); i++) dir = `${dir0} (${i})`;
  fs.mkdirSync(dir, { recursive: true });
  const root = path.resolve(dir);

  await new Promise<void>((resolve, reject) => {
    yauzl.open(abs, { lazyEntries: true, autoClose: true, decodeStrings: false }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error("cannot open zip"));
      // 進み具合は件数で数える（全体の大きさは、中の一覧を読み終えるまで分からない）
      task.total = zip.entryCount;
      task.done = 0;
      const step = () => {
        task.done = (task.done ?? 0) + 1;
        task.progress = task.done / Math.max(1, zip.entryCount);
      };
      zip.on("error", reject);
      zip.on("end", () => resolve());
      zip.on("entry", (entry: yauzl.Entry) => {
        const name = decodeName(entry);
        const dest = path.resolve(root, name);
        if (name.split("/").includes("__MACOSX") || (dest !== root && !dest.startsWith(root + path.sep))) {
          step();
          zip.readEntry();
          return;
        }
        if (name.endsWith("/")) {
          fs.mkdirSync(dest, { recursive: true });
          step();
          zip.readEntry();
          return;
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) return reject(e ?? new Error("cannot read zip entry"));
          const file = fs.createWriteStream(dest);
          stream.on("error", reject);
          file.on("error", reject);
          file.on("finish", () => {
            step();
            zip.readEntry();
          });
          stream.pipe(file);
        });
      });
      zip.readEntry();
    });
  });
  return path.relative(path.resolve(downloadsDir()), root).replace(/\\/g, "/");
}

/** プロジェクトの中を指しているか確かめて絶対パスにする（外は断る） */
export function resolveInProject(projectRoot: string, rel: string): string {
  const root = path.resolve(projectRoot);
  const abs = path.resolve(root, rel.replace(/^\/+/, ""));
  if (!isInside(root, abs)) throw new DownloadPathError(rel);
  return abs;
}

/** プロジェクトの中のフォルダを並べる（追加先を選ぶ・中を見る） */
export function listProjectDir(projectRoot: string, rel: string): DownloadEntry[] {
  const abs = resolveInProject(projectRoot, rel);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new DownloadPathError(rel);
  return fs
    .readdirSync(abs, { withFileTypes: true })
    // .meta は Unity の付録。隠しファイルと一緒に出さない
    .filter((e) => !e.name.startsWith(".") && !e.name.endsWith(".meta"))
    .map((e) => {
      const st = fs.statSync(path.join(abs, e.name));
      const dir = e.isDirectory();
      return {
        name: e.name,
        type: dir ? ("directory" as const) : ("file" as const),
        path: path.relative(path.resolve(projectRoot), path.join(abs, e.name)).replace(/\\/g, "/"),
        ext: dir ? null : extOf(e.name),
        size: dir ? null : st.size,
        lastModified: st.mtime.toISOString(),
      };
    })
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1));
}

/**
 * ファイルかフォルダをプロジェクトの中のフォルダ（dest、既定は直下）に写す（同名があれば番号を付ける）。
 * 返すのはプロジェクトの中のパス
 */
export async function placeInProject(rel: string, projectRoot: string, dest = ""): Promise<string> {
  const src = resolveDownload(rel);
  if (!fs.existsSync(src) || src === path.resolve(downloadsDir())) throw new DownloadPathError(rel);
  const dir = resolveInProject(projectRoot, dest);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new DownloadPathError(dest);
  const ext = fs.statSync(src).isDirectory() ? "" : path.extname(src);
  const stem = path.basename(src, ext);
  let out = path.join(dir, path.basename(src));
  for (let i = 1; fs.existsSync(out); i++) out = path.join(dir, `${stem} (${i})${ext}`);
  await fs.promises.cp(src, out, { recursive: true });
  return path.relative(projectRoot, out).replace(/\\/g, "/");
}

/** 写したものにスクリプト（コンパイルが要るもの）が入っているか */
export function containsScripts(abs: string): boolean {
  const SCRIPT = /\.(cs|dll|asmdef|asmref)$/i;
  try {
    const st = fs.statSync(abs);
    if (!st.isDirectory()) return SCRIPT.test(abs);
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (containsScripts(path.join(abs, e.name))) return true;
    }
  } catch {
    // 読めないものは無いものとする
  }
  return false;
}

/**
 * ほかのプロジェクトのファイルかフォルダを、プロジェクトの中のフォルダ（dest）へ写す（同名があれば番号を付ける）。
 * Unity のアセットは .meta も一緒に写す（GUID と設定を保つ。Unity の書き出しと同じ）
 */
export async function copyBetweenProjects(fromRoot: string, rel: string, toRoot: string, dest: string): Promise<string> {
  const src = resolveInProject(fromRoot, rel);
  if (!fs.existsSync(src) || src === path.resolve(fromRoot)) throw new DownloadPathError(rel);
  const dir = resolveInProject(toRoot, dest);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new DownloadPathError(dest);
  const ext = fs.statSync(src).isDirectory() ? "" : path.extname(src);
  const stem = path.basename(src, ext);
  let out = path.join(dir, path.basename(src));
  for (let i = 1; fs.existsSync(out); i++) out = path.join(dir, `${stem} (${i})${ext}`);
  await fs.promises.cp(src, out, { recursive: true });
  if (fs.existsSync(src + ".meta")) await fs.promises.copyFile(src + ".meta", out + ".meta");
  return path.relative(toRoot, out).replace(/\\/g, "/");
}

export async function removeDownload(rel: string): Promise<void> {
  const abs = resolveDownload(rel);
  if (abs === path.resolve(downloadsDir())) throw new DownloadPathError(rel);
  // OS のゴミ箱へ（戻せる）。使えない環境では消す
  try {
    await new Promise<void>((resolve, reject) =>
      execFile("gio", ["trash", abs], (err) => (err ? reject(err) : resolve())),
    );
  } catch {
    await fs.promises.rm(abs, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// .unitypackage の中を、取り出さずに見る（`a.unitypackage!/Assets/...`、zip の中の
// `a.zip!/b.unitypackage!/Assets/...` も）。中身は取り込みの画面と同じ読み方（`files/unitypackage.ts`）。
// 大きな包みは読むのに数秒かかるので、ファイルの更新時刻と大きさが同じ間は読んだ結果を使う
// ---------------------------------------------------------------------------

const packageCache = new Map<string, { key: string; items: PackageItem[] }>();

async function packageItems(pkgRel: string): Promise<PackageItem[]> {
  const zipAt = pkgRel.toLowerCase().indexOf(".zip!/");
  const fileRel = zipAt < 0 ? pkgRel : pkgRel.slice(0, zipAt + 4);
  const abs = resolveDownload(fileRel);
  const st = await fs.promises.stat(abs);
  const key = `${st.mtimeMs}:${st.size}`;
  const seen = packageCache.get(pkgRel);
  if (seen?.key === key) return seen.items;
  let items: PackageItem[];
  if (zipAt < 0) {
    items = await listUnityPackage(abs);
  } else {
    // zip の中の包み。名前（zip の中の道筋の最後）で探す
    const innerName = path.posix.basename(pkgRel.slice(zipAt + 6));
    const found = (await listUnityPackagesInZip(abs)).find((p) => p.name === innerName);
    if (!found) throw new DownloadPathError(pkgRel);
    items = found.items;
  }
  packageCache.set(pkgRel, { key, items });
  return items;
}

/** .unitypackage の中の、inner（`Assets/中/の` のような前置き）の直下を並べる */
export async function listUnityPackageDir(pkgRel: string, inner: string): Promise<DownloadEntry[]> {
  const items = await packageItems(pkgRel);
  const prefix = inner.replace(/^\/+|\/+$/g, "");
  const base = prefix ? prefix + "/" : "";
  const seen = new Map<string, DownloadEntry>();
  for (const it of items) {
    if (!it.path.startsWith(base)) continue;
    const rest = it.path.slice(base.length);
    if (!rest) continue;
    const [head, ...tail] = rest.split("/");
    const isDir = tail.length > 0 || it.folder;
    const prev = seen.get(head);
    // フォルダの項目が後から来ることがある（中のファイルが先）。フォルダとして扱う
    if (prev && (prev.type === "directory" || !isDir)) continue;
    seen.set(head, {
      name: head,
      type: isDir ? "directory" : "file",
      path: `${pkgRel}!/${base}${head}`,
      ext: isDir ? null : extOf(head),
      size: isDir ? null : it.size,
      // 包みの中には日時が無い。包みのものを使う
      lastModified: new Date(0).toISOString(),
    });
  }
  return [...seen.values()].sort((a, b) =>
    a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1,
  );
}
