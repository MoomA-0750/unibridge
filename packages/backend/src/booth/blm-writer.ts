// =============================================================================
// BLM との連携（手順 2）: 連携の 1 回だけ、BLM の DB へ品を足し、unibridge 側のファイルを BLM の保存先 `b<品 id>\` へ移す
//
// 11-23 の「BLM のデータには書かない」を、本人の決定（decisions.md 11-24）で、この連携の 1 回に限って変えたもの。条件:
//   - BLM が止まっているときだけ（動いていたら何もせず断る。止めるのは本人か、画面からの「BLM を止めて連携」）
//   - 書く前に DB を丸ごと控える（`<控えの場所>/blm-db-<時刻>/`。journal・wal も）
//   - `schema_version` が確認済みの版（KNOWN_BLM_VERSIONS）か、本人が許した版のときだけ
//   - 書く行は最小: shops・parent_categories・sub_categories・booth_items・booth_tags・booth_item_tag_relations・
//     registered_items・booth_item_update_history。購入の注文（booth_item_variations の order_id）・通知・リストは書かない
//   - 1 つの transaction。途中で失敗したら何も書かれない。書いた後に整合を読み直して確かめ、崩れていれば控えから戻す
//   - 品の行があっても registered_items が無いときだけ足す。すでに BLM が持つ品は触らない
// ファイルの移動は rename（同じドライブ）で、無ければコピー→元を消す。BLM の既存の `b<id>` の中身は上書きしない
// =============================================================================

import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { DatabaseSync } from "node:sqlite";
import { KNOWN_BLM_VERSIONS } from "./blm-reader.js";

export const BLM_PROCESS = "booth_library_manager_client.exe";

export class BlmWriteRefused extends Error {
  constructor(
    message: string,
    readonly code: "running" | "no_db" | "unknown_version" | "bad_schema" | "exists" | "bad_item" | "no_dir" | "conflict",
  ) {
    super(message);
  }
}

/** BOOTH の公開の商品情報（`items/<id>.json`）から、連携に使う項目 */
export type BlmItemInfo = {
  id: number;
  name: string;
  description: string;
  adult: boolean;
  publishedAt: string;
  thumbnail: string;
  shop: { subdomain: string; name: string; thumbnail: string };
  category: { id: number; name: string; parent: string };
  tags: string[];
};

export function parseBlmItemInfo(json: unknown): BlmItemInfo | null {
  if (!json || typeof json !== "object") return null;
  const j = json as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : null);
  const id = Number(j.id);
  const shop = obj(j.shop);
  const cat = obj(j.category);
  const parent = obj(cat?.parent);
  const images = Array.isArray(j.images) ? (j.images as unknown[]).map(obj) : [];
  if (!Number.isSafeInteger(id) || id <= 0 || !str(j.name) || !shop || !str(shop.subdomain) || !cat || typeof cat.id !== "number" || !str(cat.name) || !parent || !str(parent.name) || !str(j.published_at)) return null;
  const tags = Array.isArray(j.tags) ? (j.tags as unknown[]).map((t) => str(obj(t)?.name).trim()).filter(Boolean) : [];
  return {
    id,
    name: str(j.name),
    description: str(j.description),
    adult: j.is_adult === true,
    publishedAt: str(j.published_at),
    thumbnail: str(images[0]?.original) || str(images[0]?.resized),
    shop: { subdomain: str(shop.subdomain), name: str(shop.name), thumbnail: str(shop.thumbnail_url) },
    category: { id: cat.id as number, name: str(cat.name), parent: str(parent.name) },
    tags: [...new Set(tags)],
  };
}

/** BLM が動いているか（Windows のみ。ほかの OS は BLM が無いので false） */
export function isBlmRunning(): boolean {
  if (process.platform !== "win32") return false;
  try {
    const out = execFileSync("tasklist", ["/FI", `IMAGENAME eq ${BLM_PROCESS}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
    return out.toLowerCase().includes(BLM_PROCESS);
  } catch {
    return true; // 確かめられないときは動いているものとして断る
  }
}

/** DB（と journal・wal）を丸ごと控える。控えの場所を返す */
export function backupBlmDb(dbPath: string, backupRoot: string, now = new Date()): string {
  const dir = path.join(backupRoot, `blm-db-${now.toISOString().replace(/[:.]/g, "-")}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    if (fs.existsSync(dbPath + suffix)) fs.copyFileSync(dbPath + suffix, path.join(dir, path.basename(dbPath) + suffix));
  }
  return dir;
}

export function restoreBlmDb(dbPath: string, backupDir: string): void {
  for (const suffix of ["-journal", "-wal", "-shm"]) fs.rmSync(dbPath + suffix, { force: true });
  fs.copyFileSync(path.join(backupDir, path.basename(dbPath)), dbPath);
}

const REQUIRED_COLS: Record<string, string[]> = {
  shops: ["subdomain", "name", "thumbnail_url"],
  parent_categories: ["id", "name"],
  sub_categories: ["id", "name", "parent_category_id"],
  booth_items: ["id", "name", "shop_subdomain", "thumbnail_url", "sub_category", "description", "adult", "published_at"],
  booth_tags: ["name"],
  booth_item_tag_relations: ["booth_item_id", "tag"],
  registered_items: ["id", "booth_item_id", "files_updated_at"],
  booth_item_update_history: ["booth_item_id", "last_updated_at"],
  schema_version: ["version"],
};

export type BlmWriteResult = { backup: string; added: boolean; rows: Record<string, number> };

/**
 * 1 品を BLM の DB に足す。前提の確認 → 控え → 1 transaction で書く → 読み直して確かめる（崩れたら控えから戻す）。
 * `running` は BLM が動いているかの判定（試験で差し替える）
 */
export function addItemToBlmDb(
  dbPath: string,
  info: BlmItemInfo,
  opts: { backupRoot: string; allowedVersions?: number[]; running?: () => boolean; now?: Date },
): BlmWriteResult {
  if (!fs.existsSync(dbPath)) throw new BlmWriteRefused("BLM data not found", "no_db");
  if ((opts.running ?? isBlmRunning)()) throw new BlmWriteRefused("BLM is running", "running");
  // 前提の確認は読み取りで先に行う（控えより前。壊れた前提で控えを増やさない）
  const probe = new DatabaseSync(dbPath, { readOnly: true });
  try {
    for (const [table, cols] of Object.entries(REQUIRED_COLS)) {
      const have = new Set((probe.prepare(`pragma table_info(${table})`).all() as { name: string }[]).map((r) => r.name));
      const missing = cols.filter((c) => !have.has(c));
      if (have.size === 0 || missing.length) throw new BlmWriteRefused(`BLM data layout differs: ${table} ${missing.join(",")}`, "bad_schema");
    }
    const version = Number((probe.prepare("select version from schema_version limit 1").get() as { version: number } | undefined)?.version);
    if (!KNOWN_BLM_VERSIONS.includes(version) && !(opts.allowedVersions ?? []).includes(version)) throw new BlmWriteRefused(`unconfirmed BLM data version ${version}`, "unknown_version");
    if (probe.prepare("select 1 from registered_items where id = ? or booth_item_id = ?").get(`b${info.id}`, info.id)) throw new BlmWriteRefused("already registered in BLM", "exists");
  } finally {
    probe.close();
  }

  const backup = backupBlmDb(dbPath, opts.backupRoot, opts.now);
  const rows: Record<string, number> = {};
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("pragma foreign_keys = on");
    const run = (table: string, sql: string, ...args: (string | number | null)[]) => {
      const r = db.prepare(sql).run(...args);
      rows[table] = (rows[table] ?? 0) + Number(r.changes);
    };
    db.exec("begin immediate");
    try {
      run("shops", "insert or ignore into shops (subdomain, name, thumbnail_url) values (?, ?, ?)", info.shop.subdomain, info.shop.name, info.shop.thumbnail || null);
      let parent = db.prepare("select id from parent_categories where name = ?").get(info.category.parent) as { id: number } | undefined;
      if (!parent) {
        run("parent_categories", "insert into parent_categories (name) values (?)", info.category.parent);
        parent = db.prepare("select id from parent_categories where name = ?").get(info.category.parent) as { id: number };
      }
      const sub = db.prepare("select id, name from sub_categories where id = ?").get(info.category.id) as { id: number; name: string } | undefined;
      if (!sub) {
        // name は UNIQUE。同じ名前の別 id があるなら、BLM の分類を壊さないよう断る
        const clash = db.prepare("select id from sub_categories where name = ?").get(info.category.name);
        if (clash) throw new BlmWriteRefused(`category name clash: ${info.category.name}`, "conflict");
        run("sub_categories", "insert into sub_categories (id, name, parent_category_id) values (?, ?, ?)", info.category.id, info.category.name, parent.id);
      }
      run(
        "booth_items",
        "insert into booth_items (id, name, shop_subdomain, thumbnail_url, sub_category, description, adult, published_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
        info.id,
        info.name,
        info.shop.subdomain,
        info.thumbnail || null,
        info.category.id,
        info.description || null,
        info.adult ? 1 : 0,
        info.publishedAt,
      );
      for (const tag of info.tags) {
        run("booth_tags", "insert or ignore into booth_tags (name) values (?)", tag);
        run("booth_item_tag_relations", "insert or ignore into booth_item_tag_relations (booth_item_id, tag) values (?, ?)", info.id, tag);
      }
      const nowIso = (opts.now ?? new Date()).toISOString();
      run("registered_items", "insert into registered_items (id, booth_item_id, files_updated_at) values (?, ?, ?)", `b${info.id}`, info.id, nowIso);
      run("booth_item_update_history", "insert or ignore into booth_item_update_history (booth_item_id) values (?)", info.id);
      db.exec("commit");
    } catch (e) {
      try {
        db.exec("rollback");
      } catch {
        /* 始まっていない */
      }
      throw e;
    }
    // 読み直して確かめる（外部キーの崩れ・品が引けない）
    const fk = db.prepare("pragma foreign_key_check").all();
    const back = db
      .prepare("select r.id from registered_items r join booth_items b on b.id = r.booth_item_id join shops s on s.subdomain = b.shop_subdomain join sub_categories c on c.id = b.sub_category where r.id = ?")
      .get(`b${info.id}`);
    const integrity = (db.prepare("pragma integrity_check").get() as { integrity_check: string }).integrity_check;
    if (fk.length || !back || integrity !== "ok") {
      db.close();
      restoreBlmDb(dbPath, backup);
      throw new Error(`BLM data check failed after write (fk=${fk.length}, integrity=${integrity}); restored from backup`);
    }
  } finally {
    try {
      db.close();
    } catch {
      /* 閉じ済み */
    }
  }
  return { backup, added: true, rows };
}

/**
 * ファイル・フォルダを BLM の `b<品 id>\` へ移す（rename。別ドライブならコピーして元を消す）。
 * すでに同じ名前があれば上書きせず断る。移した先の絶対パスを返す
 */
export function moveIntoBlmItemDir(blmDirectory: string, itemId: number, sources: string[]): string[] {
  if (!fs.existsSync(blmDirectory)) throw new BlmWriteRefused("BLM directory not found", "no_dir");
  const dest = path.join(blmDirectory, `b${itemId}`);
  const plan = sources.map((src) => ({ src, to: path.join(dest, path.basename(src)) }));
  for (const p of plan) {
    if (!fs.existsSync(p.src)) throw new BlmWriteRefused(`source missing: ${p.src}`, "conflict");
    if (fs.existsSync(p.to)) throw new BlmWriteRefused(`destination exists: ${p.to}`, "conflict");
  }
  fs.mkdirSync(dest, { recursive: true });
  const done: string[] = [];
  for (const p of plan) {
    try {
      fs.renameSync(p.src, p.to);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
      fs.cpSync(p.src, p.to, { recursive: true });
      fs.rmSync(p.src, { recursive: true, force: true });
    }
    done.push(p.to);
  }
  return done;
}
