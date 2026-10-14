import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { downloadsDir } from "./session.js";

// ---------------------------------------------------------------------------
// ファイルパネルの操作（新規フォルダ・名前を変更・削除・コピー・移動）。Unity の外のファイルを扱う
// （落としたもの・開いていないプロジェクト）。開いているプロジェクトの Assets の中は Unity の中で
// 操作する（files.ts の asset-op）ので、ここでは断る。
// - プロジェクトのアセットは .meta も一緒に動かす（名前を変えても GUID と設定が残る）
// - 同じプロジェクトの中で写すときは .meta を写さない（GUID が重なる。Unity が新しく付ける）
// - 削除は OS のゴミ箱へ（戻せる）
// ---------------------------------------------------------------------------

const run = promisify(execFile);

export type FsLoc = { kind: "download" } | { kind: "project"; project: string; root: string };

export class FsOpError extends Error {
  constructor(
    message: string,
    readonly code: "not_found" | "bad_path" | "use_asset_op" | "exists",
  ) {
    super(message);
  }
}

export function rootOf(loc: FsLoc): string {
  return path.resolve(loc.kind === "download" ? downloadsDir() : loc.root);
}

/** 場所の中を指しているか確かめて絶対パスにする（根そのものは allowRoot のときだけ） */
export function resolveIn(loc: FsLoc, rel: string, allowRoot = false): string {
  const root = rootOf(loc);
  const abs = path.resolve(root, rel.replace(/^\/+/, ""));
  if (abs === root ? !allowRoot : !abs.startsWith(root + path.sep)) throw new FsOpError(`Outside the location: ${rel}`, "bad_path");
  if (abs.endsWith(".meta")) throw new FsOpError(`.meta files are moved with their asset: ${rel}`, "bad_path");
  return abs;
}

const relOf = (loc: FsLoc, abs: string) => path.relative(rootOf(loc), abs).replace(/\\/g, "/");

function unique(dir: string, name: string): string {
  const isDir = !path.extname(name);
  const ext = isDir ? "" : path.extname(name);
  const stem = path.basename(name, ext);
  let out = path.join(dir, name);
  for (let i = 1; fs.existsSync(out); i++) out = path.join(dir, `${stem} (${i})${ext}`);
  return out;
}

function checkName(name: string) {
  if (!name || name === "." || name === ".." || /[\\/]/.test(name)) throw new FsOpError(`Bad name: ${name}`, "bad_path");
}

const hasMeta = (loc: FsLoc) => loc.kind === "project";

async function trash(abs: string) {
  try {
    await run("gio", ["trash", abs]);
  } catch {
    // ゴミ箱が使えない環境では消す
    await fs.promises.rm(abs, { recursive: true, force: true });
  }
}

export async function mkdir(loc: FsLoc, dir: string, name: string): Promise<string> {
  checkName(name);
  const d = resolveIn(loc, dir, true);
  const out = unique(d, name);
  await fs.promises.mkdir(out);
  return relOf(loc, out);
}

export async function rename(loc: FsLoc, rel: string, name: string): Promise<string> {
  checkName(name);
  const src = resolveIn(loc, rel);
  if (!fs.existsSync(src)) throw new FsOpError(`No such file: ${rel}`, "not_found");
  const out = path.join(path.dirname(src), name);
  if (fs.existsSync(out)) throw new FsOpError(`Already exists: ${name}`, "exists");
  await fs.promises.rename(src, out);
  if (hasMeta(loc) && fs.existsSync(src + ".meta")) await fs.promises.rename(src + ".meta", out + ".meta");
  return relOf(loc, out);
}

export async function remove(loc: FsLoc, rel: string): Promise<void> {
  const src = resolveIn(loc, rel);
  if (!fs.existsSync(src)) throw new FsOpError(`No such file: ${rel}`, "not_found");
  await trash(src);
  if (hasMeta(loc) && fs.existsSync(src + ".meta")) await trash(src + ".meta");
}

/** from の場所の rel を、to の場所の dir へ写す・動かす。返すのは to の中のパス */
export async function transfer(op: "copy" | "move", from: FsLoc, rel: string, to: FsLoc, dir: string): Promise<string> {
  const src = resolveIn(from, rel);
  if (!fs.existsSync(src)) throw new FsOpError(`No such file: ${rel}`, "not_found");
  const d = resolveIn(to, dir, true);
  if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) throw new FsOpError(`Not a folder: ${dir}`, "not_found");
  if (d === src || d.startsWith(src + path.sep)) throw new FsOpError("Cannot put a folder inside itself", "bad_path");
  if (op === "move" && path.dirname(src) === d) return relOf(to, src);
  const out = unique(d, path.basename(src));
  const sameProject = from.kind === "project" && to.kind === "project" && rootOf(from) === rootOf(to);
  // .meta: プロジェクトからプロジェクトへ動かすなら一緒に、別のプロジェクトへ写すなら一緒に（GUID を保つ）、
  // 同じプロジェクトの中で写すなら写さない（GUID が重なる）
  const meta = hasMeta(from) && hasMeta(to) && fs.existsSync(src + ".meta") && (op === "move" || !sameProject);
  if (op === "move") {
    try {
      await fs.promises.rename(src, out);
    } catch {
      await fs.promises.cp(src, out, { recursive: true });
      await fs.promises.rm(src, { recursive: true, force: true });
    }
    if (meta) await fs.promises.rename(src + ".meta", out + ".meta").catch(async () => {
      await fs.promises.copyFile(src + ".meta", out + ".meta");
      await fs.promises.rm(src + ".meta", { force: true });
    });
  } else {
    await fs.promises.cp(src, out, { recursive: true });
    if (meta) await fs.promises.copyFile(src + ".meta", out + ".meta");
    // 同じプロジェクトの中で写したフォルダは、中の .meta も消す（GUID が重なる）
    if (sameProject && fs.statSync(out).isDirectory()) await dropMetas(out);
  }
  return relOf(to, out);
}

async function dropMetas(dir: string) {
  for (const e of await fs.promises.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await dropMetas(p);
    else if (e.name.endsWith(".meta")) await fs.promises.rm(p, { force: true });
  }
}
