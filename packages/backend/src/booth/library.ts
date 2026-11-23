// =============================================================================
// ライブラリ（BOOTH で買った物の管理）: 控え（library-store.ts）と BOOTH・ダウンロード・取り込みをつなぐ
// =============================================================================

import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { reportLog } from "../logs/bus.js";
import { downloadsDir } from "../browser/session.js";
import { blmRelOf, blmStatus, type BlmStatus } from "./blm-reader.js";
import {
  LibraryStore,
  buildLibraryState,
  type DownloadFile,
  type LibraryState,
} from "./library-store.js";

let store: LibraryStore | null = null;
export function libraryStore(): LibraryStore {
  return (store ??= new LibraryStore(path.join(config.configDir, "library")));
}

/** downloads の直下（ファイルと、展開したフォルダ） */
export function listDownloadFiles(): DownloadFile[] {
  try {
    return fs
      .readdirSync(downloadsDir(), { withFileTypes: true })
      .filter((e) => !e.name.startsWith(".") && !e.name.endsWith(".part") && !e.name.endsWith(".crdownload"))
      .map((e) => {
        if (e.isDirectory()) return { path: e.name, size: 0, dir: true };
        let size = 0;
        try {
          size = fs.statSync(path.join(downloadsDir(), e.name)).size;
        } catch {
          /* 消えた */
        }
        return { path: e.name, size };
      });
  } catch {
    return [];
  }
}

/** 走査（library-scan.ts）の控えから、品ごとの導入先（推定） */
function scannedProjectsByItem(): Record<string, { project: string; at: number }[]> {
  const out: Record<string, { project: string; at: number }[]> = {};
  const dir = path.join(config.configDir, "cache", "library-scan");
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".json") && !n.endsWith(".detail.json"));
  } catch {
    return out;
  }
  for (const n of names) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")) as { project: string; at: number; groups: { key: string; kind: string; status: string }[] };
      for (const g of s.groups) if (g.kind === "item" && g.status === "installed") (out[g.key] ??= []).push({ project: s.project, at: s.at });
    } catch {
      /* 壊れた控えは無いものとする */
    }
  }
  return out;
}

export type LibraryStateResponse = LibraryState & { blm: BlmStatus };

/** 画面に出す全部（控え・BLM の同期・本人が足した品・取り込みの記録）。BOOTH には行かない */
export function libraryState(): LibraryStateResponse {
  const s = libraryStore();
  const state = buildLibraryState({
    snapshot: s.snapshot(),
    user: s.user(),
    links: s.links(),
    installs: s.installs(),
    downloads: listDownloadFiles(),
    scanned: scannedProjectsByItem(),
    meta: s.meta(),
    blm: s.blm(),
  });
  return { ...state, blm: blmStatus() };
}

/**
 * 取り込みが終わったとき（jobs/worker.ts）。落としたものの中から取り込んだときだけ記録する
 * （プロジェクトの中のファイルを取り込んだときは、どの品か分からないので記録しない）
 */
export function recordImport(project: string | null, sourceAbs: string | undefined) {
  if (!project || !sourceAbs) return;
  // BLM のフォルダから取り込んだとき（読み取り専用の外の置き場）。`blm:b123/...` で記録する
  const blmRel = blmRelOf(sourceAbs);
  if (blmRel) {
    try {
      libraryStore().addInstall(project, blmRel, { at: Date.now(), source: "import" });
    } catch (e) {
      reportLog("system", `[Library] could not record import: ${e instanceof Error ? e.message : String(e)}`, "error");
    }
    return;
  }
  const root = path.resolve(downloadsDir()) + path.sep;
  const abs = path.resolve(sourceAbs);
  if (!abs.toLowerCase().startsWith(root.toLowerCase())) return;
  const rel = abs.slice(root.length).split(path.sep).join("/");
  try {
    libraryStore().addInstall(project, rel, { at: Date.now(), source: "import" });
  } catch (e) {
    reportLog("system", `[Library] could not record import: ${e instanceof Error ? e.message : String(e)}`, "error");
  }
}
