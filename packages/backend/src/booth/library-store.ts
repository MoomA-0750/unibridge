// =============================================================================
// ライブラリ（BOOTH で買った物の管理）の控え
//
// BOOTH の一覧はログインが切れると読めず、メモリの控えは 10 分で消える。品ごとのタグ・メモ、
// 落としたファイルと品の紐付け、どのプロジェクトに取り込んだかは BOOTH には無い。
// これらを configDir/library/ の JSON に役目ごとに分けて持つ（計画 docs/plans/booth-library.md）
//
//   snapshot.json  BOOTH の一覧の最後に読めた版（買った物＋贈り物）
//   user.json      品ごとのタグ・メモ（本人だけが書く）
//   links.json     落としたファイル（downloads からの相対）→ 品・downloadable
//   installs.json  プロジェクト → 取り込んだファイル（downloads からの相対）→ 時刻
//
// 書くときは tmp に書いて置き換える（途中で落ちても壊れた JSON を残さない）
// =============================================================================

import fs from "fs";
import path from "path";
import type { BoothOwned } from "./booth.js";
import type { BlmItem, BlmSettings, BlmSync } from "./blm-reader.js";

export type LibraryItem = BoothOwned & { gift?: boolean };

export type Snapshot = { at: number; items: LibraryItem[] };
export type UserData = { items: Record<string, { tags?: string[]; memo?: string }> };
export type LinkEntry = { itemId: number | null; downloadableId: number; at: number };
export type Links = { files: Record<string, LinkEntry> };
export type InstallEntry = { at: number; source: "import" | "scan" };
export type Installs = Record<string, Record<string, InstallEntry>>;

/**
 * 本人が URL／ID を渡した品の、BOOTH の公開の商品情報（名前・カテゴリ・タグ。説明文と価格は持たない）。
 * pending: 渡したがまだ取っていない、ok: 取れた、gone: BOOTH に無い（前に取れた情報は残す）
 */
export type BoothMeta = {
  at: number;
  status: "pending" | "ok" | "gone";
  /** 本人が足した品（購入済み一覧の控えに無い品） */
  added?: boolean;
  name?: string;
  shop?: { name: string; url: string } | null;
  thumbnail?: string;
  category?: { id: number | null; name: string; parent: string | null } | null;
  tags?: string[];
  adult?: boolean;
};
export type MetaFile = Record<string, BoothMeta>;

/** 落としたファイル（downloads の直下のファイル、と展開したフォルダ） */
export type DownloadFile = { path: string; size: number; dir?: boolean };

// ---------------------------------------------------------------------------
// 読み書き
// ---------------------------------------------------------------------------

export class LibraryStore {
  constructor(readonly dir: string) {}

  private file(name: string) {
    return path.join(this.dir, name);
  }

  private read<T>(name: string, empty: T): T {
    try {
      return JSON.parse(fs.readFileSync(this.file(name), "utf8")) as T;
    } catch {
      return empty;
    }
  }

  private write(name: string, value: unknown) {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.file(`${name}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(value));
    fs.renameSync(tmp, this.file(name));
  }

  snapshot(): Snapshot | null {
    return this.read<Snapshot | null>("snapshot.json", null);
  }
  saveSnapshot(s: Snapshot) {
    // 前の版は残す（更新の確認に使う。段階2）
    if (fs.existsSync(this.file("snapshot.json"))) {
      try {
        fs.copyFileSync(this.file("snapshot.json"), this.file("snapshot.prev.json"));
      } catch {
        /* 控えられなくてもよい */
      }
    }
    this.write("snapshot.json", s);
  }

  user(): UserData {
    return this.read<UserData>("user.json", { items: {} });
  }
  setItemUser(key: string, v: { tags?: string[]; memo?: string }) {
    const u = this.user();
    const tags = normalizeTags(v.tags ?? u.items[key]?.tags ?? []);
    const memo = (v.memo ?? u.items[key]?.memo ?? "").slice(0, 2000);
    if (tags.length === 0 && !memo) delete u.items[key];
    else u.items[key] = { ...(tags.length ? { tags } : {}), ...(memo ? { memo } : {}) };
    this.write("user.json", u);
    return u.items[key] ?? {};
  }

  links(): Links {
    return this.read<Links>("links.json", { files: {} });
  }
  addLink(rel: string, e: LinkEntry) {
    const l = this.links();
    l.files[rel] = e;
    this.write("links.json", l);
  }

  meta(): MetaFile {
    return this.read<MetaFile>("booth-meta.json", {});
  }
  /** まだ情報の無い品を「待ち」として足す（まとめて 1 回で書く）。足した数を返す */
  addPending(ids: number[], added: boolean): number {
    const m = this.meta();
    let n = 0;
    for (const id of ids) {
      if (m[String(id)]) continue;
      m[String(id)] = { at: 0, status: "pending", ...(added ? { added: true } : {}) };
      n++;
    }
    if (n > 0) this.write("booth-meta.json", m);
    return n;
  }
  /** 情報が「待ち」の品の id（取る順＝番号の小さい順） */
  pendingIds(): number[] {
    return Object.entries(this.meta()).filter(([, v]) => v.status === "pending").map(([k]) => Number(k)).filter((n) => Number.isSafeInteger(n));
  }
  /** 1 品ぶんを書き換える（remove なら消す） */
  setMeta(id: number, e: BoothMeta | null) {
    const m = this.meta();
    if (e) m[String(id)] = e;
    else delete m[String(id)];
    this.write("booth-meta.json", m);
  }

  /** BLM の同期の控え（読み取り専用で読んだ結果。BLM のデータそのものではない） */
  blm(): BlmSync | null {
    return this.read<BlmSync | null>("blm-sync.json", null);
  }
  saveBlm(s: BlmSync) {
    this.write("blm-sync.json", s);
  }
  blmSettings(): BlmSettings {
    return this.read<BlmSettings>("blm-settings.json", {});
  }
  saveBlmSettings(s: BlmSettings) {
    this.write("blm-settings.json", s);
  }

  installs(): Installs {
    return this.read<Installs>("installs.json", {});
  }
  /** ファイルの置き場が変わったとき（BLM へ移した）、取り込みの記録の持ち主を付け替え、落とした記録（links）は消す */
  relocate(map: Map<string, string>) {
    const i = this.installs();
    for (const m of Object.values(i)) {
      for (const [rel, e] of Object.entries(m)) {
        const to = map.get(rel);
        if (to) {
          delete m[rel];
          m[to] = e;
        }
      }
    }
    this.write("installs.json", i);
    const l = this.links();
    for (const rel of map.keys()) delete l.files[rel];
    this.write("links.json", l);
  }
  addInstall(project: string, rel: string, e: InstallEntry) {
    const i = this.installs();
    (i[project] ??= {})[rel] = e;
    this.write("installs.json", i);
  }
}

export function normalizeTags(tags: string[]): string[] {
  const out: string[] = [];
  for (const t of tags) {
    const s = t.normalize("NFC").trim().slice(0, 40);
    if (s && !out.includes(s)) out.push(s);
  }
  return out.slice(0, 30);
}

/** 品の鍵（タグ・メモの置き場）。id が読めなかった品は URL で */
export function itemKey(it: { id: number | null; url: string }): string {
  return it.id != null ? String(it.id) : it.url;
}

export function downloadableId(url: string): number | null {
  const m = /\/downloadables\/(\d+)/.exec(url);
  return m ? Number(m[1]) : null;
}

// ---------------------------------------------------------------------------
// 紐付け: 落としたファイル → BOOTH のファイル
// ---------------------------------------------------------------------------

/** "a (2).zip" → "a.zip"（同じ名前のときに付けた番号を外す） */
export function baseName(name: string): string {
  return name.replace(/ \(\d+\)(\.[^./]*)?$/, "$1");
}

/**
 * downloads からの相対パスを、元の落としたファイルに戻す。
 * 展開したフォルダの中（"a/x.unitypackage"）は、その zip（"a.zip"）から来たとみなす
 */
export function sourceDownload(rel: string, downloads: DownloadFile[]): string {
  const p = rel.replace(/\\/g, "/").replace(/^\/+/, "");
  // BLM のフォルダの中（`blm:b123/...`）は、そのファイル自身が取り込み元
  if (p.startsWith("blm:")) return p;
  const top = p.split("/")[0];
  if (p.includes("/") || downloads.some((d) => d.path === top && d.dir)) {
    const zip = `${top}.zip`;
    const zipCase = downloads.find((d) => !d.dir && d.path.toLowerCase() === zip.toLowerCase());
    if (zipCase) return zipCase.path;
  }
  return p.includes("/") ? top : p;
}

export type FileState = {
  downloadableId: number | null;
  name: string;
  /** 落としたもの。recorded はライブラリから落として記録したもの、guessed は名前が一致しただけ */
  downloads: { path: string; size: number; how: "recorded" | "guessed"; dir?: boolean }[];
  installedIn: { project: string; at: number; how: "import" | "scan" }[];
  /** blm: BOOTH Library Manager のフォルダの中のファイル（読み取り専用の外の置き場） */
  source?: "blm";
};

export type ItemState = LibraryItem & {
  key: string;
  tags: string[];
  memo: string;
  fileStates: FileState[];
  /** プロジェクトの中を調べて見つけた導入先（推定。取り込みの記録に無いものだけ） */
  scannedIn: { project: string; at: number }[];
};

export type LibraryState = {
  at: number | null;
  items: ItemState[];
  tags: { name: string; count: number }[];
  /** BOOTH のカテゴリ（親・名前ごとの品の数） */
  categories: { name: string; parent: string | null; count: number }[];
  /** BOOTH のタグ（自分のタグとは別。数の多い順） */
  boothTags: { name: string; count: number }[];
  /** BOOTH の情報がまだ無い（本人が「次の 20 件を取る」を押すのを待っている）品の数 */
  pendingCount: number;
  /** 過去の控え（snapshot）にあって、BOOTH の情報の「待ち」にもまだ足していない品の数 */
  legacyCount: number;
};

export function buildLibraryState(o: {
  snapshot: Snapshot | null;
  user: UserData;
  links: Links;
  installs: Installs;
  downloads: DownloadFile[];
  scanned?: Record<string, { project: string; at: number }[]>;
  meta?: MetaFile;
  blm?: BlmSync | null;
}): LibraryState {
  const files = o.downloads.filter((d) => !d.dir);
  const byId = new Map<number, string[]>();
  for (const [rel, e] of Object.entries(o.links.files)) {
    if (!files.some((f) => f.path === rel)) continue; // 消したもの
    byId.set(e.downloadableId, [...(byId.get(e.downloadableId) ?? []), rel]);
  }
  const recordedPaths = new Set([...byId.values()].flat());
  // 取り込み: 落としたファイル → プロジェクト
  const installsBySource = new Map<string, { project: string; at: number; how: "import" | "scan" }[]>();
  for (const [project, m] of Object.entries(o.installs)) {
    for (const [rel, e] of Object.entries(m)) {
      const src = sourceDownload(rel, o.downloads);
      const list = installsBySource.get(src) ?? [];
      const prev = list.find((x) => x.project === project);
      if (prev) {
        if (e.at > prev.at) prev.at = e.at;
        if (e.source === "import") prev.how = "import";
      } else list.push({ project, at: e.at, how: e.source });
      installsBySource.set(src, list);
    }
  }

  const tagCount = new Map<string, number>();
  const meta = o.meta ?? {};
  const inSnapshot = new Set((o.snapshot?.items ?? []).filter((i) => i.id != null).map((i) => String(i.id)));
  const baseItems: LibraryItem[] = [...(o.snapshot?.items ?? [])];
  // 本人が ID を渡して足した品（控えに無いもの）
  for (const [id, m] of Object.entries(meta)) {
    if (!m.added || baseItems.some((i) => i.id != null && String(i.id) === id)) continue;
    baseItems.push({
      id: Number(id),
      name: m.name ?? `#${id}`,
      shop: m.shop?.name ?? "",
      url: `https://booth.pm/ja/items/${id}`,
      thumbnail: m.thumbnail ?? "",
      files: [],
    });
  }
  // BLM だけにある品
  const blmById = new Map<number, BlmItem>((o.blm?.items ?? []).map((b) => [b.id, b]));
  const blmOnly = new Set<number>();
  for (const b of blmById.values()) {
    if (baseItems.some((i) => i.id === b.id)) continue;
    blmOnly.add(b.id);
    baseItems.push({
      id: b.id,
      name: b.renamed ?? b.name,
      shop: b.shop?.name ?? "",
      url: `https://booth.pm/ja/items/${b.id}`,
      thumbnail: b.thumbnail,
      files: [],
    });
  }
  const catCount = new Map<string, { name: string; parent: string | null; count: number }>();
  const boothTagCount = new Map<string, number>();
  const items: ItemState[] = baseItems.map((it) => {
    const key = itemKey(it);
    const u = o.user.items[key] ?? {};
    const tags = u.tags ?? [];
    for (const t of tags) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
    const fileStates: FileState[] = it.files.map((f) => {
      const did = downloadableId(f.url);
      const downloads: FileState["downloads"] = [];
      for (const rel of (did != null && byId.get(did)) || []) {
        downloads.push({ path: rel, size: files.find((x) => x.path === rel)?.size ?? 0, how: "recorded" });
      }
      if (downloads.length === 0 && f.name) {
        for (const x of files) {
          if (recordedPaths.has(x.path)) continue; // ほかの品として記録済み
          if (baseName(x.path) === f.name) downloads.push({ path: x.path, size: x.size, how: "guessed" });
        }
        // zip を消して展開したフォルダだけ残っているもの（"a" ↔ "a.zip"）。zip があればそちらで足りる
        if (downloads.length === 0 && /\.zip$/i.test(f.name)) {
          for (const x of o.downloads) {
            if (x.dir && `${baseName(x.path)}.zip` === f.name) downloads.push({ path: x.path, size: 0, how: "guessed", dir: true });
          }
        }
      }
      const installedIn: FileState["installedIn"] = [];
      for (const d of downloads) {
        for (const ins of installsBySource.get(d.path) ?? []) {
          const prev = installedIn.find((x) => x.project === ins.project);
          if (!prev) installedIn.push({ ...ins });
          else if (ins.at > prev.at) prev.at = ins.at;
        }
      }
      return { downloadableId: did, name: f.name, downloads, installedIn };
    });
    let booth: BoothMeta | undefined = it.id != null ? meta[String(it.id)] : undefined;
    const blmItem = it.id != null ? blmById.get(it.id) : undefined;
    if (blmItem) {
      // BOOTH の公開情報（本人が取った分）があればそれを、無ければ BLM が持つ情報を使う。
      // 本人が BLM で付け直したタグがあれば、タグはそれを優先する
      const fromBlm: BoothMeta = {
        at: o.blm?.at ?? 0,
        status: "ok",
        name: blmItem.renamed ?? blmItem.name,
        shop: blmItem.shop ? { name: blmItem.shop.name, url: `https://${blmItem.shop.subdomain}.booth.pm/` } : null,
        thumbnail: blmItem.thumbnail,
        category: blmItem.category,
        tags: blmItem.tags,
        adult: blmItem.adult,
      };
      const base = booth?.status === "ok" ? booth : fromBlm;
      booth = { ...base, ...(booth?.added ? { added: true } : {}), tags: blmItem.overwrittenTags ?? base.tags ?? [] };
      // BLM の品のファイル: フォルダの中の .unitypackage・zip を、読み取り専用の外の置き場として出す
      // zip を展開したフォルダ（BLM は既定で zip を展開する・引き渡しも展開済みのフォルダを移す）で埋めた行。"a.zip" ↔ "blm:b1/a/…"
      const byFolder = new Map<string, FileState>();
      for (const f of blmItem.files) {
        const name = f.path.slice(f.path.lastIndexOf("/") + 1);
        const segs = f.path.slice("blm:".length).split("/");
        const folderZip = segs.length > 2 ? `${segs[1]}.zip` : null;
        const ins = (installsBySource.get(f.path) ?? []).map((x) => ({ ...x }));
        const addIns = (row: FileState) => {
          for (const i of ins) if (!row.installedIn.some((x) => x.project === i.project)) row.installedIn.push(i);
        };
        const sameFolder = folderZip ? byFolder.get(folderZip) : undefined;
        if (sameFolder) {
          sameFolder.downloads.push({ path: f.path, size: f.size, how: "recorded" });
          addIns(sameFolder);
          continue;
        }
        // 一覧の控えにある同名のファイル（または展開した元の zip）の行に入れる（引き渡し・BLM で落としたあとに同じ品の行が 2 つ出ない）。
        // まだ落としていない行なら BLM の物で埋め、unibridge 側にも残っている行なら（展開したフォルダや zip が残っている）並べて足す
        const pick = (n: string) => fileStates.find((x) => x.source !== "blm" && x.downloads.length === 0 && x.name === n) ?? fileStates.find((x) => x.name === n);
        const row = pick(name) ?? (folderZip ? pick(folderZip) : undefined);
        if (row) {
          if (row.downloads.length === 0) {
            row.downloads = [{ path: f.path, size: f.size, how: "recorded" }];
            row.installedIn = ins;
            row.source = "blm";
          } else {
            row.downloads.push({ path: f.path, size: f.size, how: "recorded" });
            addIns(row);
          }
          if (folderZip && row.name === folderZip) byFolder.set(folderZip, row);
          continue;
        }
        fileStates.push({ downloadableId: null, name, downloads: [{ path: f.path, size: f.size, how: "recorded" }], installedIn: ins, source: "blm" });
      }
    }
    if (booth?.status === "ok" || booth?.status === "gone") {
      if (booth.category) {
        const ck = `${booth.category.parent ?? ""}/${booth.category.name}`;
        const c = catCount.get(ck) ?? { name: booth.category.name, parent: booth.category.parent, count: 0 };
        c.count++;
        catCount.set(ck, c);
      }
      for (const t of booth.tags ?? []) boothTagCount.set(t, (boothTagCount.get(t) ?? 0) + 1);
    }
    const scannedIn = (o.scanned?.[key] ?? []).filter((s) => !fileStates.some((f) => f.installedIn.some((x) => x.project === s.project)));
    return { ...it, key, tags, memo: u.memo ?? "", fileStates, scannedIn, ...(booth ? { booth } : {}), ...(blmOnly.has(it.id ?? -1) ? { fromBlm: true } : {}), ...(blmItem ? { blm: { lists: blmItem.lists, renamed: !!blmItem.renamed, tagsOverridden: !!blmItem.overwrittenTags } } : {}), ...(booth?.added && !(it.id != null && inSnapshot.has(String(it.id))) ? { added: true } : {}) };
  });
  const tags = [...tagCount].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const categories = [...catCount.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const boothTags = [...boothTagCount].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const pendingCount = Object.values(meta).filter((m) => m.status === "pending").length;
  const legacyCount = (o.snapshot?.items ?? []).filter((i) => i.id != null && !meta[String(i.id)]).length;
  return { at: o.snapshot?.at ?? null, items, tags, categories, boothTags, pendingCount, legacyCount };
}
