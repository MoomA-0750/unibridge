// =============================================================================
// BLM との連携（手順 2・3 の本体）: 1 品を BLM に引き渡す
//   公開の商品情報を 1 件取る（Cookie なし）→ BLM の DB へ足す（blm-writer.ts）→ unibridge の落としたファイルを
//   BLM の `b<品 id>\` へ移す → 取り込みの記録の持ち主を新しい場所へ付け替える → BLM の同期を読み直す
// 連携は本人が 1 品ずつ押したときだけ。BLM が動いていたら断る（stopBlm を明示したときだけ止める）
// =============================================================================

import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { downloadsDir } from "../browser/session.js";
import { reportLog } from "../logs/bus.js";
import { BLM_PROCESS, BlmWriteRefused, addItemToBlmDb, isBlmRunning, moveIntoBlmItemDir, parseBlmItemInfo, restoreBlmDb } from "./blm-writer.js";
import { blmDbPath, syncBlm } from "./blm-reader.js";
import { config } from "../config.js";
import { libraryState, libraryStore } from "./library.js";

const UA = "unibridge-library (personal use; low frequency)";

export type IntegrateResult = { id: number; backup: string; moved: string[]; rows: Record<string, number> };

/** unibridge 側（downloads）にある、この品のファイル（落としたもの・展開したフォルダ）の相対パス */
export function downloadsOfItem(itemId: number): string[] {
  const it = libraryState().items.find((i) => i.id === itemId);
  const out = new Set<string>();
  for (const f of it?.fileStates ?? []) for (const d of f.downloads) if (!d.path.startsWith("blm:")) out.add(d.path);
  return [...out];
}

export async function integrateItemToBlm(itemId: number, opts: { stopBlm?: boolean; fetchJson?: (url: string) => Promise<unknown> } = {}): Promise<IntegrateResult> {
  const dbPath = blmDbPath();
  const store = libraryStore();
  if (!dbPath || !fs.existsSync(dbPath)) throw new BlmWriteRefused("BLM data not found", "no_db");
  const dir = store.blm()?.directory ?? syncBlm().directory;
  if (!dir) throw new BlmWriteRefused("BLM directory unknown", "no_dir");
  const rels = downloadsOfItem(itemId);
  const root = path.resolve(downloadsDir());
  const sources = rels.map((r) => path.resolve(root, r)).filter((p) => p.startsWith(root + path.sep) && fs.existsSync(p));
  // 公開の商品情報（本人が押した 1 品だけ。Cookie なし）
  const body = opts.fetchJson
    ? await opts.fetchJson(`https://booth.pm/ja/items/${itemId}.json`)
    : await fetch(`https://booth.pm/ja/items/${itemId}.json`, { headers: { Accept: "application/json", "Accept-Language": "ja", "User-Agent": UA } }).then((r) => {
        if (!r.ok) throw new BlmWriteRefused(r.status === 404 ? "this item is no longer on BOOTH (deleted or private), so BLM cannot be given its info" : `item info HTTP ${r.status}`, "bad_item");
        return r.json();
      });
  const info = parseBlmItemInfo(body);
  if (!info || info.id !== itemId) throw new BlmWriteRefused("unexpected item info", "bad_item");
  if (isBlmRunning()) {
    if (!opts.stopBlm) throw new BlmWriteRefused("BLM is running", "running");
    if (process.platform === "win32") {
      try {
        execFileSync("taskkill", ["/IM", BLM_PROCESS, "/F"], { windowsHide: true, stdio: "ignore" });
      } catch {
        /* 下で動いているか確かめ直す */
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  const backupRoot = path.join(config.configDir, "library", "blm-backups");
  const w = addItemToBlmDb(dbPath, info, { backupRoot, allowedVersions: store.blmSettings().allowedVersions });
  let moved: string[] = [];
  try {
    moved = moveIntoBlmItemDir(dir, itemId, sources);
  } catch (e) {
    restoreBlmDb(dbPath, w.backup); // ファイルが動かせないなら、DB も元へ（品だけ BLM にある形を残さない）
    throw e;
  }
  // 取り込みの記録の持ち主を新しい場所へ付け替える（downloads の相対 → blm:b<id>/<名前>）
  const map = new Map(rels.map((r) => [r, `blm:b${itemId}/${path.basename(r)}`]));
  store.relocate(map);
  syncBlm();
  reportLog("system", `[BLM] b${itemId} を連携: DB へ ${JSON.stringify(w.rows)}・ファイル ${moved.length} 件を移した（控え: ${w.backup}）`);
  return { id: itemId, backup: w.backup, moved, rows: w.rows };
}
