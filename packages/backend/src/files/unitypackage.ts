import crypto from "crypto";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import type { Readable } from "stream";
import { pipeline } from "stream/promises";
import yauzl from "yauzl";

// ---------------------------------------------------------------------------
// .unitypackage（tar.gz）の中身を読む・選んだものだけに絞る。
//
// 1件は `<guid>/asset`・`<guid>/asset.meta`・`<guid>/pathname` の組（名前の頭に `./` が付くこともある）。
// フォルダは `asset` を持たない。Unity の取り込みの画面と同じく、取り込む前に中身を見て選べるようにする。
// 選んだものだけ取り込むときは、選んだ GUID のディレクトリだけを入れた .unitypackage を作り直して渡す
// （Unity の非対話の取り込みは、全部を取り込むことしかできない）
// ---------------------------------------------------------------------------

export type PackageItem = {
  guid: string;
  /** Unity の中のパス（`Assets/...`） */
  path: string;
  folder: boolean;
  /** 中身の大きさ（フォルダは null） */
  size: number | null;
  /** 中身の MD5（フォルダは null）。プロジェクトにあるものと同じかを見る */
  md5: string | null;
};

type TarEntry = { name: string; size: number; header: Buffer; /** want が "hash" と言ったときの中身の MD5 */ md5?: string };

/** tar のヘッダーから名前（ustar の prefix を含む）と大きさを読む */
function parseHeader(h: Buffer): { name: string; size: number; type: string } | null {
  if (h.every((b) => b === 0)) return null;
  const str = (start: number, len: number) => {
    const end = h.indexOf(0, start);
    return h.toString("utf8", start, end < 0 || end > start + len ? start + len : end);
  };
  let name = str(0, 100);
  const prefix = h.toString("ascii", 257, 263).startsWith("ustar") ? str(345, 155) : "";
  if (prefix) name = `${prefix}/${name}`;
  const sizeText = str(124, 12).trim();
  // 大きいファイルは base-256（先頭のビットが立つ）
  let size: number;
  if (h[124] & 0x80) {
    size = 0;
    for (let i = 125; i < 136; i++) size = size * 256 + h[i];
  } else {
    size = sizeText ? parseInt(sizeText, 8) : 0;
  }
  return { name, size, type: String.fromCharCode(h[156] || 48) };
}

/**
 * tar を先頭から読み、1件ごとに onEntry を呼ぶ。中身は onEntry が欲しいと言ったものだけ集める
 * （want が true なら Buffer、false なら読み飛ばす）。
 * `L`（GNU の長い名前）は次の件の名前として使う
 */
async function walkTar(
  source: Readable,
  /** true: 中身を Buffer で渡す / "hash": 中身は持たず MD5 だけ求める / false: 読み飛ばす */
  want: (name: string) => boolean | "hash",
  onEntry: (e: TarEntry, body: Buffer | null, raw: Buffer[]) => void | Promise<void>,
): Promise<void> {
  let buf: Buffer = Buffer.alloc(0);
  let longName: string | null = null;
  let cur: {
    entry: TarEntry;
    remaining: number;
    padded: number;
    keep: boolean;
    chunks: Buffer[];
    raw: Buffer[];
    hash?: crypto.Hash;
    hashLeft: number;
  } | null = null;
  let done = false;

  for await (const chunk of source as AsyncIterable<Buffer>) {
    if (done) continue;
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      if (!cur) {
        if (buf.length < 512) break;
        const h = buf.subarray(0, 512);
        buf = buf.subarray(512);
        const parsed = parseHeader(h);
        if (!parsed) {
          done = true;
          break;
        }
        const padded = Math.ceil(parsed.size / 512) * 512;
        if (parsed.type === "L") {
          // 次の件の長い名前。中身を名前として読む
          cur = { entry: { name: "\0longname", size: parsed.size, header: Buffer.from(h) }, remaining: padded, padded, keep: true, chunks: [], raw: [], hashLeft: 0 };
          continue;
        }
        const name: string = longName ?? parsed.name;
        longName = null;
        const w = want(name);
        const keep = w === true;
        cur = {
          entry: { name, size: parsed.size, header: Buffer.from(h) },
          remaining: padded,
          padded,
          keep,
          chunks: [],
          raw: [],
          hash: w === "hash" ? crypto.createHash("md5") : undefined,
          hashLeft: parsed.size,
        };
        if (padded === 0) {
          if (cur.hash) cur.entry.md5 = cur.hash.digest("hex");
          await onEntry(cur.entry, keep ? Buffer.alloc(0) : null, []);
          cur = null;
        }
        continue;
      }
      if (buf.length === 0) break;
      const take = Math.min(cur.remaining, buf.length);
      if (cur.keep) cur.chunks.push(buf.subarray(0, take));
      if (cur.hash && cur.hashLeft > 0) {
        const n = Math.min(cur.hashLeft, take);
        cur.hash.update(buf.subarray(0, n));
        cur.hashLeft -= n;
      }
      buf = buf.subarray(take);
      cur.remaining -= take;
      if (cur.remaining === 0) {
        if (cur.entry.name === "\0longname") {
          longName = Buffer.concat(cur.chunks).subarray(0, cur.entry.size).toString("utf8").replace(/\0+$/, "");
        } else {
          if (cur.hash) cur.entry.md5 = cur.hash.digest("hex");
          const body = cur.keep ? Buffer.concat(cur.chunks) : null;
          await onEntry(cur.entry, body ? body.subarray(0, cur.entry.size) : null, body ? [body] : []);
        }
        cur = null;
      }
    }
  }
}

/** `./<guid>/asset` → { guid, part: "asset" } */
function splitName(name: string): { guid: string; part: string } | null {
  const n = name.replace(/^\.\//, "");
  const i = n.indexOf("/");
  if (i < 0) return null;
  return { guid: n.slice(0, i), part: n.slice(i + 1) };
}

/** .unitypackage の中身（gzip の流れ）を読む */
async function readItems(gz: Readable, hash = true): Promise<PackageItem[]> {
  const items = new Map<string, { path?: string; size: number | null; hasAsset: boolean; md5: string | null }>();
  const of = (guid: string) => {
    let it = items.get(guid);
    if (!it) items.set(guid, (it = { size: null, hasAsset: false, md5: null }));
    return it;
  };
  await walkTar(
    gz.pipe(zlib.createGunzip()),
    (name) => {
      const part = splitName(name)?.part;
      return part === "pathname" ? true : part === "asset" ? (hash ? "hash" : false) : false;
    },
    (e, body) => {
      const s = splitName(e.name);
      if (!s || !s.guid) return;
      if (s.part === "pathname" && body) of(s.guid).path = body.toString("utf8").split("\n")[0].trim();
      if (s.part === "asset") {
        const it = of(s.guid);
        it.hasAsset = true;
        it.size = e.size;
        it.md5 = e.md5 ?? null;
      }
    },
  );
  return [...items.entries()]
    .filter(([, v]) => !!v.path)
    .map(([guid, v]) => ({ guid, path: v.path!, folder: !v.hasAsset, size: v.hasAsset ? v.size : null, md5: v.hasAsset ? v.md5 : null }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** hash=false なら中身の MD5 を求めない（速い。md5 は null になる） */
export function listUnityPackage(abs: string, hash = true): Promise<PackageItem[]> {
  return readItems(fs.createReadStream(abs), hash);
}

/** zip の中の .unitypackage を、zip の中の順にすべて読む（取り出さずに） */
export function listUnityPackagesInZip(zipAbs: string, hash = true): Promise<{ name: string; items: PackageItem[] }[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipAbs, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error("cannot open zip"));
      const out: { name: string; items: PackageItem[] }[] = [];
      zip.on("error", reject);
      zip.on("end", () => resolve(out));
      zip.on("entry", (entry: yauzl.Entry) => {
        const name = entry.fileName;
        const isPackage =
          !name.endsWith("/") && name.toLowerCase().endsWith(".unitypackage") && !name.split("/").includes("__MACOSX");
        if (!isPackage) {
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) return reject(e ?? new Error("cannot read zip entry"));
          readItems(stream, hash)
            .then((items) => {
              out.push({ name: path.posix.basename(name), items });
              zip.readEntry();
            })
            .catch(reject);
        });
      });
      zip.readEntry();
    });
  });
}

/** 選んだ GUID のものだけを入れた .unitypackage を dest に作る */
export async function filterUnityPackage(srcAbs: string, guids: Set<string>, destAbs: string): Promise<void> {
  const gzip = zlib.createGzip();
  const file = fs.createWriteStream(destAbs);
  const writing = pipeline(gzip, file);
  // 書き出しの失敗は pipeline（writing）が持つ。ここでは詰まったら待つだけ
  const write = (b: Buffer) =>
    new Promise<void>((resolve) => {
      if (gzip.write(b)) resolve();
      else gzip.once("drain", resolve);
    });
  await walkTar(
    fs.createReadStream(srcAbs).pipe(zlib.createGunzip()),
    (name) => {
      const s = splitName(name);
      return !!s && guids.has(s.guid);
    },
    async (e, body) => {
      if (!body) return;
      const s = splitName(e.name);
      if (!s || !guids.has(s.guid)) return;
      // 元のヘッダーをそのまま使う（名前・大きさは変えない）
      await write(e.header);
      if (body.length) {
        await write(body);
        const pad = (512 - (body.length % 512)) % 512;
        if (pad) await write(Buffer.alloc(pad));
      }
    },
  );
  // tar の終わり（0 で埋めた 2 ブロック）
  await write(Buffer.alloc(1024));
  gzip.end();
  await writing;
}
