// =============================================================================
// ライブラリ 段階3b: BOOTH Library Manager（BLM）のデータの読み取り専用の同期
//
// 併用の原則（docs/plans/booth-library.md「BLM との併用の原則」）:
//   - BLM のデータには**書かない・動かさない・ロックしない**。DB は一時の場所へコピーして、そのコピーを
//     読み取り専用で開く（BLM が動いていても止まっていても読める）。`b<品 id>` フォルダは読むだけ
//   - BLM の設定・Backup ZIP・EBWebView（ブラウザのプロファイル）には触れない
//   - BLM が無い・読めない・表や列が想定と違う・版が未確認、のときは同期だけが無効になり、ほかは止まらない
//   - 一方向: BLM のタグ・リストは読んで表示するだけで、unibridge から BLM へは書かない
// SQLite は Node 組み込みの `node:sqlite`（ネイティブの依存を足さない）
// =============================================================================

import fs from "fs";
import os from "os";
import path from "path";
import { DatabaseSync } from "node:sqlite";
import { config } from "../config.js";
import { reportLog } from "../logs/bus.js";
import { libraryStore } from "./library.js";

/** 読み方を確かめた BLM の DB の版（schema_version） */
export const KNOWN_BLM_VERSIONS = [20261112, 20261119];

export type BlmFile = { path: string; size: number };
export type BlmItem = {
  id: number;
  name: string;
  /** 本人が BLM で付け直した名前（`overwritten_booth_items`）があれば */
  renamed: string | null;
  shop: { name: string; subdomain: string } | null;
  thumbnail: string;
  category: { id: number | null; name: string; parent: string | null } | null;
  /** BOOTH のタグ（BLM が持つもの） */
  tags: string[];
  /** 本人が BLM で付け直したタグ（`overwritten_booth_item_tags`）。行が無ければ null（BLM 0.6.1 の画面には編集が無い） */
  overwrittenTags: string[] | null;
  adult: boolean;
  filesUpdatedAt: string | null;
  lists: string[];
  /** 落としたファイルの置き場（`b<品 id>`）。フォルダが無ければ null */
  dir: string | null;
  /** フォルダの中の .unitypackage・zip（`blm:b123/...` の形の相対パス） */
  files: BlmFile[];
};
export type BlmSync = {
  at: number;
  db: string;
  version: number;
  /** 品のフォルダが並ぶ場所（BLM の設定の保存先） */
  directory: string | null;
  items: BlmItem[];
};
export type BlmSettings = { allowedVersions?: number[]; /** BLM に任せる（「BLM で DL」をこのサーバーの BLM へ渡す） */ delegate?: boolean };
export type BlmStatus = {
  /** BLM の DB が見つかった */
  available: boolean;
  at: number | null;
  count: number;
  directory: string | null;
  /** 読めなかった理由（同期の失敗・未確認の版など） */
  error?: string;
  /** 未確認の版。本人が許したときだけ読む */
  unknownVersion?: number;
};

export class BlmUnavailable extends Error {
  constructor(message: string, readonly code: "no_db" | "bad_schema" | "unknown_version" | "read_failed", readonly version?: number) {
    super(message);
  }
}

/** BLM の DB の場所（環境変数 UNIBRIDGE_BLM_DB で変えられる。Windows 以外の既定は無し） */
export function blmDbPath(): string | null {
  const env = process.env.UNIBRIDGE_BLM_DB;
  if (env) return path.resolve(env);
  if (process.platform !== "win32") return null;
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  return path.join(appData, "pm.booth.library-manager", "data.db");
}

const REQUIRED: Record<string, string[]> = {
  registered_items: ["id", "booth_item_id", "files_updated_at"],
  booth_items: ["id", "name", "shop_subdomain", "thumbnail_url", "sub_category", "adult"],
  shops: ["subdomain", "name"],
  sub_categories: ["id", "name", "parent_category_id"],
  parent_categories: ["id", "name"],
  booth_item_tag_relations: ["booth_item_id", "tag"],
  preferences: ["item_directory_path"],
  schema_version: ["version"],
};

type Row = Record<string, unknown>;

function decodePath(v: unknown): string | null {
  if (typeof v === "string") return v || null;
  if (v instanceof Uint8Array) {
    const b = Buffer.from(v);
    // Windows の OsString は UTF-16LE で入っていることがある（奇数番目が 0 の並び）
    const s = b.length >= 4 && b[1] === 0 && b[3] === 0 ? b.toString("utf16le") : b.toString("utf8");
    return s.replace(/\0+$/, "") || null;
  }
  return null;
}

/** DB をコピーして読む。コピーは読み終わったら消す。BLM 側には何も書かない */
export function readBlmDb(dbPath: string, opts: { allowedVersions?: number[] } = {}): Omit<BlmSync, "at" | "items"> & { rows: Row[]; tagRows: Row[]; overTags: Row[]; overTagItems: Row[]; overItems: Row[]; listRows: Row[] } {
  if (!fs.existsSync(dbPath)) throw new BlmUnavailable("BLM data not found", "no_db");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ub-blm-"));
  try {
    const copy = path.join(tmp, "data.db");
    fs.copyFileSync(dbPath, copy);
    // 書き込みの途中で終わった記録（journal）があれば一緒に。コピーの側で読み取りが決着させる
    if (fs.existsSync(`${dbPath}-journal`)) fs.copyFileSync(`${dbPath}-journal`, `${copy}-journal`);
    if (fs.existsSync(`${dbPath}-wal`)) fs.copyFileSync(`${dbPath}-wal`, `${copy}-wal`);
    let db: DatabaseSync;
    try {
      db = new DatabaseSync(copy, { readOnly: true });
    } catch (e) {
      throw new BlmUnavailable(`cannot open BLM data: ${e instanceof Error ? e.message : String(e)}`, "read_failed");
    }
    try {
      const all = (sql: string) => db.prepare(sql).all() as Row[];
      // 表と列が想定どおりか（BLM の更新で変わっていたら黙って同期だけ止める）
      for (const [table, cols] of Object.entries(REQUIRED)) {
        const have = new Set(all(`pragma table_info(${table})`).map((r) => String(r.name)));
        const missing = cols.filter((c) => !have.has(c));
        if (have.size === 0 || missing.length) throw new BlmUnavailable(`BLM data layout differs: ${table}${missing.length ? ` (${missing.join(", ")})` : ""}`, "bad_schema");
      }
      const version = Number((all("select version from schema_version limit 1")[0] ?? {}).version);
      if (!KNOWN_BLM_VERSIONS.includes(version) && !(opts.allowedVersions ?? []).includes(version)) {
        throw new BlmUnavailable(`unconfirmed BLM data version ${version}`, "unknown_version", version);
      }
      const directory = decodePath((all("select item_directory_path from preferences limit 1")[0] ?? {}).item_directory_path);
      const optional = (sql: string): Row[] => {
        try {
          return all(sql);
        } catch {
          return []; // 任意の表（上書き・リスト）が無い版でも読めるように
        }
      };
      // 20261119 から: 付け直しの行に「カテゴリを付け直したか・タグを置き換えたか」が付き、付け直したタグは既定で元のタグに足す形になった
      const overCols = new Set(optional("pragma table_info(overwritten_booth_items)").map((r) => String(r.name)));
      const overFlags = overCols.has("category_overridden") && overCols.has("tags_overridden") && overCols.has("sub_category");
      const rows = all(
        `select r.id as rid, r.booth_item_id as bid, r.files_updated_at as fu,
                b.name as name, b.thumbnail_url as th, b.adult as adult,
                s.subdomain as sd, s.name as shopname,
                c.id as cid, c.name as cname, p.name as pname
           from registered_items r
           join booth_items b on b.id = r.booth_item_id
           left join shops s on s.subdomain = b.shop_subdomain
           ${overFlags ? "left join overwritten_booth_items o on o.booth_item_id = b.id" : ""}
           left join sub_categories c on c.id = ${overFlags ? "case when o.category_overridden then o.sub_category else b.sub_category end" : "b.sub_category"}
           left join parent_categories p on p.id = c.parent_category_id`,
      );
      // 付け直したタグがある品（20261119 からは「置き換えた」印だけの品も）と、その品の今のタグ一式
      const overTagItems = overFlags
        ? optional("select booth_item_id as bid from overwritten_booth_item_tags union select booth_item_id as bid from overwritten_booth_items where tags_overridden")
        : optional("select distinct booth_item_id as bid from overwritten_booth_item_tags");
      const overTagSet = new Set(overTagItems.map((r) => Number(r.bid)));
      const overTags = overFlags
        ? optional(
            `select t.booth_item_id as bid, t.tag as tag from booth_item_tag_relations t left join overwritten_booth_items o on o.booth_item_id = t.booth_item_id
               where not coalesce(o.tags_overridden, 0)
             union
             select booth_item_id as bid, tag from overwritten_booth_item_tags`,
          ).filter((r) => overTagSet.has(Number(r.bid)))
        : optional("select booth_item_id as bid, tag from overwritten_booth_item_tags");
      return {
        db: dbPath,
        version,
        directory,
        rows,
        tagRows: all("select booth_item_id as bid, tag from booth_item_tag_relations"),
        overTags,
        overTagItems,
        overItems: optional("select booth_item_id as bid, name from overwritten_booth_items"),
        listRows: optional("select li.item_id as rid, l.title as title from list_items li join lists l on l.id = li.list_id"),
      };
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const PACKAGE_RE = /\.(unitypackage|zip)$/i;

/** 品のフォルダの中の .unitypackage・zip を（読むだけで）集める。深さ・件数に上限 */
export function listBlmFiles(itemDir: string, rel: string): BlmFile[] {
  const out: BlmFile[] = [];
  const walk = (abs: string, relDir: string, depth: number) => {
    if (depth > 6 || out.length >= 200) return;
    let es: fs.Dirent[];
    try {
      es = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of es) {
      if (e.name.startsWith(".") || e.name === "__MACOSX") continue;
      const childRel = `${relDir}/${e.name}`;
      if (e.isDirectory()) walk(path.join(abs, e.name), childRel, depth + 1);
      else if (PACKAGE_RE.test(e.name)) {
        try {
          out.push({ path: `blm:${childRel}`, size: fs.statSync(path.join(abs, e.name)).size });
        } catch {
          /* 消えた */
        }
      }
    }
  };
  walk(itemDir, rel, 0);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** 読んだ行を品ごとの形に整える（DB には触れない純関数） */
export function assembleBlm(d: ReturnType<typeof readBlmDb>, now: number): BlmSync {
  const group = (rows: Row[], key = "bid") => {
    const m = new Map<number, string[]>();
    for (const r of rows) {
      const k = Number(r[key]);
      const v = String(r.tag ?? "");
      if (v) m.set(k, [...(m.get(k) ?? []), v]);
    }
    return m;
  };
  const tags = group(d.tagRows);
  const over = group(d.overTags);
  // 置き換えてタグを全部外した品は、空の一式として扱う（元のタグに戻さない）
  for (const r of d.overTagItems ?? []) if (!over.has(Number(r.bid))) over.set(Number(r.bid), []);
  const renames = new Map(d.overItems.filter((r) => typeof r.name === "string" && r.name).map((r) => [Number(r.bid), String(r.name)]));
  const lists = new Map<string, string[]>();
  for (const r of d.listRows) lists.set(String(r.rid), [...(lists.get(String(r.rid)) ?? []), String(r.title)]);
  const items: BlmItem[] = d.rows.map((r) => {
    const id = Number(r.bid);
    const rid = String(r.rid);
    const itemDir = d.directory && /^b\d+$/.test(rid) ? path.join(d.directory, rid) : null;
    const hasDir = !!itemDir && fs.existsSync(itemDir);
    return {
      id,
      name: String(r.name ?? ""),
      renamed: renames.get(id) ?? null,
      shop: r.sd ? { name: String(r.shopname ?? r.sd), subdomain: String(r.sd) } : null,
      thumbnail: String(r.th ?? ""),
      category: r.cname ? { id: r.cid == null ? null : Number(r.cid), name: String(r.cname), parent: r.pname ? String(r.pname) : null } : null,
      tags: [...new Set(tags.get(id) ?? [])],
      overwrittenTags: over.has(id) ? [...new Set(over.get(id)!)] : null,
      adult: Number(r.adult) === 1,
      filesUpdatedAt: r.fu ? String(r.fu) : null,
      lists: lists.get(rid) ?? [],
      dir: hasDir ? rid : null,
      files: hasDir ? listBlmFiles(itemDir!, rid) : [],
    };
  });
  return { at: now, db: d.db, version: d.version, directory: d.directory, items };
}

let lastError: { message: string; unknownVersion?: number } | null = null;

/** 同期する（押したとき・起動時に 1 回）。結果は library/blm-sync.json に控える。読めなければ前の控えを残して例外 */
export function syncBlm(): BlmSync {
  const db = blmDbPath();
  const store = libraryStore();
  if (!db) throw new BlmUnavailable("BLM is not available on this platform", "no_db");
  try {
    const d = readBlmDb(db, { allowedVersions: store.blmSettings().allowedVersions });
    const sync = assembleBlm(d, Date.now());
    store.saveBlm(sync);
    lastError = null;
    return sync;
  } catch (e) {
    if (e instanceof BlmUnavailable && e.code !== "no_db") {
      lastError = { message: e.message, ...(e.code === "unknown_version" ? { unknownVersion: e.version } : {}) };
      reportLog("system", `[Library] BLM sync skipped: ${e.message}`, "error");
    } else if (!(e instanceof BlmUnavailable)) {
      lastError = { message: e instanceof Error ? e.message : String(e) };
      reportLog("system", `[Library] BLM sync failed: ${lastError.message}`, "error");
    }
    throw e;
  }
}

/** 本人が未確認の版を読むと許したとき（その版だけ） */
export function allowBlmVersion(version: number) {
  const s = libraryStore();
  const cur = s.blmSettings();
  s.saveBlmSettings({ ...cur, allowedVersions: [...new Set([...(cur.allowedVersions ?? []), version])] });
}

export function blmStatus(): BlmStatus {
  const db = blmDbPath();
  const sync = libraryStore().blm();
  return {
    available: !!db && fs.existsSync(db),
    at: sync?.at ?? null,
    count: sync?.items.length ?? 0,
    directory: sync?.directory ?? null,
    ...(lastError ? { error: lastError.message, ...(lastError.unknownVersion != null ? { unknownVersion: lastError.unknownVersion } : {}) } : {}),
  };
}

// ---------------------------------------------------------------------------
// 外の置き場（BLM の `b<品 id>`）の読み取り専用の解決。取り込み・中身の表示・走査だけが使う
// ---------------------------------------------------------------------------

const BLM_PREFIX = "blm:";
export const isBlmRel = (rel: string) => rel.startsWith(BLM_PREFIX);

/** `blm:b123/中/の.unitypackage` → 絶対パス。BLM の保存先の `b<数字>` の下だけ・`..` は断る */
export function resolveBlmPath(rel: string): string {
  const sync = libraryStore().blm();
  const root = sync?.directory ? path.resolve(sync.directory) : null;
  const inner = rel.slice(BLM_PREFIX.length).replace(/\\/g, "/").replace(/^\/+/, "");
  if (!root || !/^b\d+(\/|$)/.test(inner) || inner.split("/").includes("..")) throw new Error(`Outside the BLM folder: ${rel}`);
  const abs = path.resolve(root, inner);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error(`Outside the BLM folder: ${rel}`);
  return abs;
}

/** 絶対パスが BLM の保存先の中なら `blm:` の相対パスに（取り込みの記録用）。外なら null */
export function blmRelOf(abs: string): string | null {
  const root = libraryStore().blm()?.directory;
  if (!root) return null;
  const r = path.resolve(root) + path.sep;
  const a = path.resolve(abs);
  const same = process.platform === "win32" ? a.toLowerCase().startsWith(r.toLowerCase()) : a.startsWith(r);
  if (!same) return null;
  const inner = a.slice(r.length).split(path.sep).join("/");
  return /^b\d+(\/|$)/.test(inner) ? `${BLM_PREFIX}${inner}` : null;
}

// config は将来の設定用（今は環境変数のみ）。未使用の警告を避ける
void config;
