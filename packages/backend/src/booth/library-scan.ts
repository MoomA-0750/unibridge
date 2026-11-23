// =============================================================================
// ライブラリ 段階2a: プロジェクトの中のアセットを品ごとに整理して見せる
//
// ファイルは動かさない。落としてある包み（.unitypackage、zip の中も）の GUID と、プロジェクトの
// .meta の GUID を突き合わせ、「この品の物がこのパスにある」を読むだけで出す。
// 結果は configDir/cache/library-scan/ に控える（消えても作り直せる。installs.json には書かない）。
// 計画: docs/plans/booth-library.md「段階2a」
// =============================================================================

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { reportLog } from "../logs/bus.js";
import { downloadsDir } from "../browser/session.js";
import { finishTask, startTask, type LocalTask } from "../tasks/registry.js";
import { buildGuidMap } from "../projects/guid-index.js";
import { projectPathFor } from "../projects/manager.js";
import { listUnityPackage, listUnityPackagesInZip } from "../files/unitypackage.js";
import { buildLibraryState, sourceDownload, type DownloadFile } from "./library-store.js";
import { libraryStore, listDownloadFiles } from "./library.js";

/** 「入っている（推定）」とみなす、包みの資産のうちプロジェクトにある割合 */
export const INSTALLED_RATIO = 0.5;

export type IndexedItem = { guid: string; path: string; folder: boolean };
/** 落としたファイル（downloads の直下のファイル）の中の包み */
export type PackageIndex = { source: string; name: string; items: IndexedItem[] };

export type GroupKind = "item" | "file";
export type ScanGroup = {
  /** 品の鍵（kind=item）か、品と結べなかった落としたファイルの名前（kind=file） */
  key: string;
  kind: GroupKind;
  /** 資産（フォルダを除く）のうち、プロジェクトにある数と、一番近い包みの総数 */
  present: number;
  total: number;
  ratio: number;
  status: "installed" | "partial";
  /** 一番近い包みの名前 */
  bestPackage: string;
  /** 包みにあってプロジェクトに無い数 */
  missing: number;
  /** 同じ GUID をほかの品も持っている数 */
  shared: number;
  /** 包みのパスと今のパスが違う数 */
  moved: number;
};
export type ScanAsset = { guid: string; path: string; packagePath: string; moved: boolean; shared: boolean };
export type ScanDetail = {
  groups: Record<string, { assets: ScanAsset[]; missing: { guid: string; packagePath: string }[] }>;
  other: string[];
};
export type ScanSummary = { project: string; at: number; groups: ScanGroup[]; otherCount: number; packageCount: number };
export type ScanResult = { summary: ScanSummary; detail: ScanDetail };

/** NFC に揃えて比べる（Windows と Mac のパスの揺れ） */
const nfc = (s: string) => s.normalize("NFC");

/**
 * 突き合わせ（純関数）。
 * packages: 包みの索引、groupOf: 落としたファイル（source）→ 品の鍵（無ければ null＝ファイル名の組になる）、
 * project: GUID → プロジェクトの今のパス、folders: フォルダの GUID
 */
export function matchProject(o: {
  project: string;
  packages: PackageIndex[];
  groupOf: (source: string) => string | null;
  project_guids: Map<string, string>;
  folders: Set<string>;
  now?: number;
}): ScanResult {
  type Acc = { kind: GroupKind; pkgs: PackageIndex[] };
  const groups = new Map<string, Acc>();
  for (const p of o.packages) {
    const k = o.groupOf(p.source);
    const key = k ?? p.source;
    const g = groups.get(key) ?? { kind: k ? "item" : "file", pkgs: [] };
    g.pkgs.push(p);
    groups.set(key, g);
  }

  const out: ScanGroup[] = [];
  const detail: ScanDetail = { groups: {}, other: [] };
  // GUID → 当たった組（共有の判定用）
  const owners = new Map<string, Set<string>>();
  const covered = new Set<string>();
  const evaluated: { key: string; acc: Acc; best: { pkg: PackageIndex; assets: IndexedItem[]; present: number } }[] = [];

  for (const [key, acc] of groups) {
    let best: { pkg: PackageIndex; assets: IndexedItem[]; present: number } | null = null;
    for (const pkg of acc.pkgs) {
      const assets = pkg.items.filter((i) => !i.folder);
      if (assets.length === 0) continue;
      const present = assets.filter((i) => o.project_guids.has(i.guid)).length;
      if (!best || present / assets.length > best.present / best.assets.length) best = { pkg, assets, present };
    }
    if (!best || best.present === 0) continue;
    evaluated.push({ key, acc, best });
    // 版違いも含め、組の包み全部の「あった GUID」を持ち主として数える
    for (const pkg of acc.pkgs)
      for (const i of pkg.items) {
        if (i.folder || !o.project_guids.has(i.guid)) continue;
        (owners.get(i.guid) ?? owners.set(i.guid, new Set()).get(i.guid)!).add(key);
      }
  }

  for (const { key, acc, best } of evaluated) {
    const assets: ScanAsset[] = [];
    const missing: { guid: string; packagePath: string }[] = [];
    const seen = new Set<string>();
    // 一番近い包みを基準にし、ほかの版にしかない物でプロジェクトにあるものも足す
    const ordered = [best.pkg, ...acc.pkgs.filter((p) => p !== best.pkg)];
    for (const pkg of ordered) {
      for (const i of pkg.items) {
        if (i.folder || seen.has(i.guid)) continue;
        const now = o.project_guids.get(i.guid);
        if (now === undefined) {
          if (pkg === best.pkg) missing.push({ guid: i.guid, packagePath: i.path });
          continue;
        }
        seen.add(i.guid);
        covered.add(i.guid);
        assets.push({
          guid: i.guid,
          path: now,
          packagePath: i.path,
          moved: nfc(now) !== nfc(i.path),
          shared: (owners.get(i.guid)?.size ?? 0) > 1,
        });
      }
    }
    assets.sort((a, b) => a.path.localeCompare(b.path));
    const ratio = best.present / best.assets.length;
    out.push({
      key,
      kind: acc.kind,
      present: best.present,
      total: best.assets.length,
      ratio,
      status: ratio >= INSTALLED_RATIO ? "installed" : "partial",
      bestPackage: best.pkg.name,
      missing: missing.length,
      shared: assets.filter((a) => a.shared).length,
      moved: assets.filter((a) => a.moved).length,
    });
    detail.groups[key] = { assets, missing };
  }
  out.sort((a, b) => b.ratio - a.ratio || a.key.localeCompare(b.key));
  for (const [guid, p] of o.project_guids) if (!covered.has(guid) && !o.folders.has(guid)) detail.other.push(p);
  detail.other.sort();
  return {
    summary: { project: o.project, at: o.now ?? Date.now(), groups: out, otherCount: detail.other.length, packageCount: o.packages.length },
    detail,
  };
}

// ---------------------------------------------------------------------------
// 包みの索引（cache）
// ---------------------------------------------------------------------------

function cacheDir(sub: string) {
  const d = path.join(config.configDir, "cache", sub);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function writeJson(file: string, v: unknown) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v));
  fs.renameSync(tmp, file);
}

/** 包みを読むのは全体で同時に 1 つ（数百 MB の zip を 2 つ同時に開かない） */
let packageChain: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = packageChain.then(fn, fn);
  packageChain = run.catch(() => undefined);
  return run;
}

/** 索引にする対象（downloads の直下の .unitypackage・.zip と、zip が無い展開フォルダの中の .unitypackage） */
export function listPackageFiles(downloads: DownloadFile[]): { source: string; rel: string; zip: boolean }[] {
  const out: { source: string; rel: string; zip: boolean }[] = [];
  const zips = new Set(downloads.filter((d) => !d.dir && /\.zip$/i.test(d.path)).map((d) => d.path.toLowerCase()));
  const root = downloadsDir();
  const findIn = (dirRel: string, depth: number) => {
    if (depth > 4) return;
    let es: fs.Dirent[];
    try {
      es = fs.readdirSync(path.join(root, dirRel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of es) {
      const rel = `${dirRel}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== "__MACOSX") findIn(rel, depth + 1);
      } else if (/\.unitypackage$/i.test(e.name)) out.push({ source: sourceDownload(rel, downloads), rel, zip: false });
    }
  };
  for (const d of downloads) {
    if (d.dir) {
      if (!zips.has(`${d.path}.zip`.toLowerCase())) findIn(d.path, 0);
    } else if (/\.unitypackage$/i.test(d.path)) out.push({ source: d.path, rel: d.path, zip: false });
    else if (/\.zip$/i.test(d.path)) out.push({ source: d.path, rel: d.path, zip: true });
  }
  return out;
}

function indexKey(rel: string, st: fs.Stats) {
  return crypto.createHash("sha1").update(`${rel}\0${st.size}\0${Math.round(st.mtimeMs)}`).digest("hex");
}

/** 包み 1 つ（または zip）の索引。控えがあれば読むだけ */
async function indexOne(f: { source: string; rel: string; zip: boolean }): Promise<PackageIndex[]> {
  const abs = path.join(downloadsDir(), f.rel);
  let st: fs.Stats;
  try {
    st = fs.statSync(abs);
  } catch {
    return [];
  }
  const file = path.join(cacheDir("library-index"), `${indexKey(f.rel, st)}.json`);
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as PackageIndex[];
  } catch {
    /* 控えが無い */
  }
  const strip = (items: { guid: string; path: string; folder: boolean }[]): IndexedItem[] =>
    items.map((i) => ({ guid: i.guid, path: i.path, folder: i.folder }));
  const res: PackageIndex[] = await exclusive(async () =>
    f.zip
      ? (await listUnityPackagesInZip(abs, false)).map((p) => ({ source: f.source, name: p.name, items: strip(p.items) }))
      : [{ source: f.source, name: path.basename(f.rel), items: strip(await listUnityPackage(abs, false)) }],
  );
  writeJson(file, res);
  return res;
}

// ---------------------------------------------------------------------------
// 走査（裏の仕事）
// ---------------------------------------------------------------------------

const running = new Map<string, { task: LocalTask; done: Promise<ScanSummary> }>();

function scanFiles(project: string) {
  const safe = project.replace(/[^A-Za-z0-9._-]/g, "_");
  const d = cacheDir("library-scan");
  return { summary: path.join(d, `${safe}.json`), detail: path.join(d, `${safe}.detail.json`) };
}

export function readScanSummary(project: string): ScanSummary | null {
  try {
    return JSON.parse(fs.readFileSync(scanFiles(project).summary, "utf8")) as ScanSummary;
  } catch {
    return null;
  }
}

export function readScanGroup(project: string, key: string): ScanDetail["groups"][string] | { other: string[] } | null {
  try {
    const d = JSON.parse(fs.readFileSync(scanFiles(project).detail, "utf8")) as ScanDetail;
    if (key === "\0other") return { other: d.other };
    return d.groups[key] ?? null;
  } catch {
    return null;
  }
}

/** 走査を始める。同じプロジェクトで走っていればその仕事を返す */
export function startScan(project: string): { task: LocalTask; done: Promise<ScanSummary> } {
  const hit = running.get(project);
  if (hit) return hit;
  const task = startTask("libraryScan", project);
  const done = (async () => {
    try {
      const root = projectPathFor(project);
      if (!fs.existsSync(path.join(root, "Assets"))) throw new Error(`project not found: ${project}`);
      const downloads = listDownloadFiles();
      const pkgFiles = listPackageFiles(downloads);
      const total = pkgFiles.length + 1;
      task.total = total;
      task.done = 0;
      const packages: PackageIndex[] = [];
      for (const f of pkgFiles) {
        packages.push(...(await indexOne(f)));
        task.done = (task.done ?? 0) + 1;
        task.progress = task.done / total;
      }
      const folders = new Set<string>();
      const guids = await buildGuidMap(root, { roots: ["Assets", "Packages"], folders });
      // 落としたファイル → 品の鍵
      const s = libraryStore();
      const state = buildLibraryState({ snapshot: s.snapshot(), user: s.user(), links: s.links(), installs: s.installs(), downloads });
      const keyBySource = new Map<string, string>();
      for (const it of state.items)
        for (const fs_ of it.fileStates) for (const d of fs_.downloads) if (!keyBySource.has(d.path)) keyBySource.set(d.path, it.key);
      const r = matchProject({
        project,
        packages,
        groupOf: (src) => keyBySource.get(src) ?? null,
        project_guids: guids,
        folders,
      });
      const files = scanFiles(project);
      writeJson(files.detail, r.detail);
      writeJson(files.summary, r.summary);
      finishTask(task, { result: `${r.summary.groups.length}` });
      return r.summary;
    } catch (e) {
      reportLog("system", `[Library] scan failed (${project}): ${e instanceof Error ? e.message : String(e)}`, "error");
      finishTask(task, { error: e });
      throw e;
    } finally {
      running.delete(project);
    }
  })();
  done.catch(() => undefined);
  const entry = { task, done };
  running.set(project, entry);
  return entry;
}
