import fs from "fs";
import path from "path";
import type { PackageHealth, VpmProblem } from "./types.js";
import { apiError, type ApiErrorCode, type ApiErrorParams } from "../api-errors.js";

/**
 * 健康診断の説明。**文言ではなくコードと値で返す**（S9）。
 * `healthDetail` は訳せなかった時の落ちどころ（英語）。
 */
function detail(code: ApiErrorCode, params?: ApiErrorParams) {
  return {
    healthDetail: apiError(code, params).error,
    healthCode: code,
    healthParams: params,
  };
}

/** 同じものを `VpmProblem` の形で返す */
function apiProblem(code: ApiErrorCode, params?: ApiErrorParams) {
  return { message: apiError(code, params).error, code, params };
}

// ---------------------------------------------------------------------------
// vpm-manifest.json の読み取り
// ---------------------------------------------------------------------------

type VpmManifest = {
  dependencies?: Record<string, { version: string }>;
  locked?: Record<string, { version: string; dependencies?: Record<string, string> }>;
};

export function readVpmManifest(projectPath: string): VpmManifest {
  const p = path.join(projectPath, "Packages", "vpm-manifest.json");
  if (!fs.existsSync(p)) return {};
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8")) as VpmManifest;
  } catch {
    return {};
  }
}

/** インストール済みパッケージ名 → バージョン の Map */
export function installedPackages(projectPath: string): Map<string, string> {
  const manifest = readVpmManifest(projectPath);
  const map = new Map<string, string>();

  // locked が優先（解決済みバージョン）、なければ dependencies
  const source = manifest.locked ?? manifest.dependencies ?? {};
  for (const [name, info] of Object.entries(source)) {
    map.set(name, info.version);
  }
  return map;
}

// ---------------------------------------------------------------------------
// ディスク側の実体を見る
//
// インストール済みかどうかを vpm-manifest.json だけで見ていたため、
// **フォルダが空でも画面には「入っている」としか出なかった**。
// Unityは起動のたびに `Package folder [...] missing package manifest.` と
// 警告していたのに、それはUnityのログにしか出ないので気づけない。
// ここで manifest とディスクを突き合わせる。
// ---------------------------------------------------------------------------

/** `Packages/<id>/package.json` の version（読めなければ null） */
function readDiskVersion(folder: string): string | null {
  try {
    const raw = fs.readFileSync(path.join(folder, "package.json"), "utf-8");
    const v = (JSON.parse(raw) as { version?: unknown }).version;
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

export type PackageHealthResult = {
  health: PackageHealth;
  /** frontendが訳すためのコード */
  healthCode?: ApiErrorCode;
  healthParams?: ApiErrorParams;
  /** health が "ok" でないときだけ入る（PackageStatus へそのまま展開できる名前にしてある） */
  healthDetail?: string;
};

/** manifestに載っている1件について、Packages/<id>/ の実体を確かめる */
export function inspectPackageFolder(
  projectPath: string,
  packageId: string,
  lockedVersion: string
): PackageHealthResult {
  const folder = path.join(projectPath, "Packages", packageId);
  const rel = `Packages/${packageId}`;

  if (!fs.existsSync(folder)) {
    return {
      health: "folder-missing",
      ...detail("vpm_folder_missing", { path: rel, version: lockedVersion }),
    };
  }

  let entries: string[];
  try {
    entries = fs.readdirSync(folder);
  } catch (e) {
    return {
      health: "no-package-json",
      ...detail("vpm_unreadable", {
        path: rel,
        detail: e instanceof Error ? e.message : String(e),
      }),
    };
  }

  if (entries.length === 0) {
    return {
      health: "folder-empty",
      ...detail("vpm_folder_empty", { path: rel, version: lockedVersion }),
    };
  }

  const diskVersion = readDiskVersion(folder);
  if (diskVersion === null) {
    return {
      health: "no-package-json",
      ...detail("vpm_no_package_json", { path: rel }),
    };
  }

  if (diskVersion !== lockedVersion) {
    return {
      health: "version-mismatch",
      ...detail("vpm_version_mismatch", {
        manifestVersion: lockedVersion,
        path: rel,
        diskVersion,
      }),
    };
  }

  return { health: "ok" };
}

/**
 * manifestに載っていないのに `Packages/` にある、package.json を持たないフォルダ。
 *
 * 削除しそこねた残骸がここに出る。パッケージ一覧はmanifest起点なので、
 * この種の残骸はどの行にも現れず、Unityの警告としてしか存在していなかった。
 */
function findStrayFolders(projectPath: string, managed: Set<string>): VpmProblem[] {
  const packagesDir = path.join(projectPath, "Packages");
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(packagesDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const strays: VpmProblem[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (managed.has(entry.name)) continue;
    // package.json があるなら、manifestに無くてもUnityは正しく扱える
    // （手で置いたローカルパッケージなど）。問題として出すのは認識されないものだけ
    if (fs.existsSync(path.join(packagesDir, entry.name, "package.json"))) continue;

    strays.push({
      id: entry.name,
      health: "stray-folder",
      ...apiProblem("vpm_stray_folder", { name: entry.name }),
    });
  }
  return strays;
}

/**
 * プロジェクトのパッケージまわりの問題を集める。
 * 画面の警告一覧にそのまま出せる形で返す。
 */
export function collectPackageProblems(
  projectPath: string,
  installed: Map<string, string>
): { problems: VpmProblem[]; healthById: Map<string, PackageHealthResult> } {
  const healthById = new Map<string, PackageHealthResult>();
  const problems: VpmProblem[] = [];

  for (const [id, version] of installed) {
    const result = inspectPackageFolder(projectPath, id, version);
    healthById.set(id, result);
    if (result.health !== "ok") {
      problems.push({
        id,
        health: result.health,
        message: result.healthDetail ?? "",
        code: result.healthCode,
        params: result.healthParams,
      });
    }
  }

  problems.push(...findStrayFolders(projectPath, new Set(installed.keys())));
  problems.sort((a, b) => a.id.localeCompare(b.id));

  return { problems, healthById };
}
