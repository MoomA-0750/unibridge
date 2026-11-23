import fs from "fs";
import path from "path";

// ---------------------------------------------------------------------------
// プロジェクトの .meta から GUID → パス（プロジェクトの根からの相対、/ 区切り）。
// 取り込む前の中身の画面（files/package-contents.ts）と、ライブラリの突き合わせ
// （booth/library-scan.ts）が使う。.meta は先頭 256 バイトだけ読み、同時に PARALLEL 件まで並べて読む
// ---------------------------------------------------------------------------

const PARALLEL = 32;

export type GuidIndexOptions = {
  /** 見る根（プロジェクトの根からの相対）。既定は Assets のみ */
  roots?: string[];
  /** フォルダの .meta（folderAsset: yes）の GUID をここへ入れる */
  folders?: Set<string>;
  onProgress?: (metaCount: number) => void;
};

export async function buildGuidMap(root: string, opts: GuidIndexOptions = {}): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const metas: string[] = [];
  const walk = async (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const dirs: string[] = [];
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) dirs.push(abs);
      else if (e.name.endsWith(".meta")) metas.push(abs);
    }
    for (const d of dirs) await walk(d);
  };
  for (const r of opts.roots ?? ["Assets"]) await walk(path.join(root, r));

  let next = 0;
  let done = 0;
  const worker = async () => {
    const head = Buffer.alloc(256);
    for (;;) {
      const i = next++;
      if (i >= metas.length) return;
      const abs = metas[i];
      try {
        const fd = await fs.promises.open(abs, "r");
        try {
          const { bytesRead } = await fd.read(head, 0, 256, 0);
          const m = /guid: ([0-9a-f]{32})/.exec(head.toString("utf8", 0, bytesRead));
          if (m) {
            map.set(m[1], path.relative(root, abs.slice(0, -5)).replace(/\\/g, "/"));
            if (opts.folders && /folderAsset: yes/.test(head.toString("utf8", 0, bytesRead))) opts.folders.add(m[1]);
          }
        } finally {
          await fd.close();
        }
      } catch {
        // 読めない .meta は飛ばす
      }
      if (++done % 500 === 0) opts.onProgress?.(done);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, Math.max(1, metas.length)) }, worker));
  opts.onProgress?.(done);
  return map;
}
