// =============================================================================
// 外の画像の控え（X・BOOTH のサムネイル）
//
// ★ 2026-11-15: X と BOOTH が同じ「控えは 2000 枚まで」を別々に書き、保存のたびにフォルダを全部読んで
//   1 枚ずつ stat していた。拡張子も X は URL の ?format= をそのまま使い、`format=/../../git-accounts.json`
//   で控えのフォルダの外を読み書きできた。拡張子を決まったものに絞り、置き場がフォルダの中か確かめる
// =============================================================================

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { isInside } from "./paths.js";

const IMAGE_EXT = /^(png|webp|jpg|jpeg|gif)$/;
const IMAGE_FILE = /\.(png|webp|jpg|gif)$/i;
const MAX_FILES = 2000;
/** 何回保存するごとに数え直すか */
const PRUNE_EVERY = 50;

const saves = new Map<string, number>();

/** 拡張子を決まったものだけにする（それ以外は jpg） */
export function imageExt(raw: string | null | undefined): "png" | "webp" | "jpg" | "gif" {
  const e = (raw ?? "").toLowerCase();
  if (!IMAGE_EXT.test(e)) return "jpg";
  return e === "jpeg" ? "jpg" : (e as "png" | "webp" | "jpg" | "gif");
}

export function imageType(ext: string): string {
  return ext === "jpg" ? "image/jpeg" : `image/${ext}`;
}

/** 控えの置き場（key の sha1 + 拡張子）。フォルダの外を指したら投げる */
export function imageCachePath(dir: string, key: string, ext: string): string {
  const file = path.join(dir, crypto.createHash("sha1").update(key).digest("hex") + "." + imageExt(ext));
  if (!isInside(dir, file, false)) throw new Error("bad image cache path");
  return file;
}

/** 控えに書く。PRUNE_EVERY 回に 1 回、画像の数が MAX_FILES を超えていれば古いものから消す */
export async function saveCachedImage(dir: string, file: string, body: Buffer): Promise<void> {
  if (!isInside(dir, file, false)) throw new Error("bad image cache path");
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(file, body);
  const n = (saves.get(dir) ?? 0) + 1;
  saves.set(dir, n);
  if (n % PRUNE_EVERY === 1) void pruneImages(dir).catch(() => {});
}

async function pruneImages(dir: string): Promise<void> {
  const names = (await fs.promises.readdir(dir)).filter((f) => IMAGE_FILE.test(f));
  if (names.length <= MAX_FILES) return;
  const stats = await Promise.all(
    names.map(async (f) => ({ f, t: (await fs.promises.stat(path.join(dir, f)).catch(() => null))?.mtimeMs ?? 0 })),
  );
  stats.sort((a, b) => a.t - b.t);
  for (const { f } of stats.slice(0, names.length - MAX_FILES)) await fs.promises.rm(path.join(dir, f), { force: true });
}
