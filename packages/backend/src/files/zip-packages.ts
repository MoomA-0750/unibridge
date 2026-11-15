import fs from "fs";
import path from "path";
import crypto from "crypto";
import yauzl from "yauzl";
import { config } from "../config.js";
import { isInside } from "./paths.js";

// ---------------------------------------------------------------------------
// zip の中の .unitypackage を取り出す。
//
// BOOTH の配布物は zip で、中に .unitypackage（と PNG・PSD など）が入っている。
// スマホで落とすと手元にあるのは zip で、**展開せずに上げられないと先に進めない**
// （2026-10-05、B16 Violet Chain Preppy / Milk Tea Twintails で踏んだ）。
//
// 取り出し先はプロジェクトの外（`uploadsTempDir`）。プロジェクトに置くと
// Unity がアセットとして拾い、`.meta` が生える。取り込みが終わったら worker が消す。
// ---------------------------------------------------------------------------

export type ExtractedPackage = {
  /** zip の中での名前（表示用。Windows で作った zip は文字化けすることがある） */
  entryName: string;
  /** 取り出した先の絶対パス */
  path: string;
};

/** 取り出したファイルを置くディレクトリ。worker がここの下のものだけ後で消す */
export function zipExtractRoot(): string {
  return path.join(config.uploadsTempDir, "from-zip");
}

/**
 * zip の中の .unitypackage を**zip の中の順に**取り出す。
 * 1つも無ければ空配列（呼ぶ側が理由を返す）
 */
export function extractUnityPackagesFromZip(zipPath: string): Promise<ExtractedPackage[]> {
  const dir = path.join(zipExtractRoot(), crypto.randomUUID());
  fs.mkdirSync(dir, { recursive: true });

  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error("cannot open zip"));
      const out: ExtractedPackage[] = [];

      zip.on("error", reject);
      zip.on("end", () => resolve(out));
      zip.on("entry", (entry: yauzl.Entry) => {
        const name = entry.fileName;
        const isPackage =
          !name.endsWith("/") &&
          name.toLowerCase().endsWith(".unitypackage") &&
          // macOS が作る付録（リソースフォーク）は中身ではない
          !name.split("/").includes("__MACOSX");
        if (!isPackage) {
          zip.readEntry();
          return;
        }
        // **zip の中の名前をそのままパスにしない**（`../` を含みうる）
        const dest = path.join(dir, `${out.length}.unitypackage`);
        zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) return reject(e ?? new Error("cannot read zip entry"));
          const file = fs.createWriteStream(dest);
          stream.on("error", reject);
          file.on("error", reject);
          file.on("finish", () => {
            out.push({ entryName: path.posix.basename(name), path: dest });
            zip.readEntry();
          });
          stream.pipe(file);
        });
      });
      zip.readEntry();
    });
  });
}

/** 取り込みが終わった取り出し物を消す。`zipExtractRoot` の下のものだけ */
export function removeExtractedPackage(packagePath: string): void {
  const root = path.resolve(zipExtractRoot());
  const abs = path.resolve(packagePath);
  if (!isInside(root, abs, false)) return;
  fs.rmSync(abs, { force: true });
  try {
    fs.rmdirSync(path.dirname(abs)); // 空になったら消える。残っていれば何もしない
  } catch {
    // 同じ zip の残りがまだある
  }
}
