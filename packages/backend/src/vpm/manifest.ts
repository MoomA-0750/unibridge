import fs from "fs";
import path from "path";
import { fetchRegistry, allRegistries, latestVersion } from "./registry.js";
import type {
  PackageHealth,
  PackageStatus,
  VpmPackageVersion,
  VpmProblem,
} from "./types.js";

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
      healthDetail: `${rel} がありません。vpm-manifest.json には ${lockedVersion} と書かれていますが、実体は入っていません`,
    };
  }

  let entries: string[];
  try {
    entries = fs.readdirSync(folder);
  } catch (e) {
    return {
      health: "no-package-json",
      healthDetail: `${rel} を読めません: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  if (entries.length === 0) {
    return {
      health: "folder-empty",
      healthDetail: `${rel} が空です。vpm-manifest.json には ${lockedVersion} と書かれていますが、Unityからはパッケージとして見えていません`,
    };
  }

  const diskVersion = readDiskVersion(folder);
  if (diskVersion === null) {
    return {
      health: "no-package-json",
      healthDetail: `${rel} に package.json がありません（または壊れています）。Unityはこのフォルダをパッケージとして認識しません`,
    };
  }

  if (diskVersion !== lockedVersion) {
    return {
      health: "version-mismatch",
      healthDetail: `vpm-manifest.json は ${lockedVersion}、${rel}/package.json は ${diskVersion} と食い違っています`,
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
      message: `Packages/${entry.name} は package.json を持たないフォルダです（vpm-manifest.json にもありません）。Unityが起動のたびに警告します`,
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
      problems.push({ id, health: result.health, message: result.healthDetail ?? "" });
    }
  }

  problems.push(...findStrayFolders(projectPath, new Set(installed.keys())));
  problems.sort((a, b) => a.id.localeCompare(b.id));

  return { problems, healthById };
}

// ---------------------------------------------------------------------------
// 全レジストリと照合して PackageStatus[] を返す
// ---------------------------------------------------------------------------

export async function resolvePackageStatuses(
  projectPath: string
): Promise<PackageStatus[]> {
  const installed = installedPackages(projectPath);
  const { healthById } = collectPackageProblems(projectPath, installed);
  const registries = allRegistries();
  const seen = new Set<string>();
  const result: PackageStatus[] = [];

  for (const regConfig of registries) {
    let registry;
    try {
      registry = await fetchRegistry(regConfig.url, regConfig.localPath);
    } catch {
      continue; // ネットワークエラーはスキップ
    }

    for (const [pkgId, pkgEntry] of Object.entries(registry.packages)) {
      if (seen.has(pkgId)) continue;
      seen.add(pkgId);

      const latest = latestVersion(pkgEntry);
      const latestInfo: VpmPackageVersion = pkgEntry.versions[latest];
      const installedVer = installed.get(pkgId) ?? null;

      result.push({
        id: pkgId,
        displayName: latestInfo?.displayName ?? pkgId,
        installedVersion: installedVer,
        latestVersion: latest,
        updateAvailable:
          installedVer !== null &&
          installedVer !== latest &&
          compareSemver(latest, installedVer) > 0,
        installed: installedVer !== null,
        source: "vpm",
        downloadUrl: latestInfo?.url,
        description: latestInfo?.description,
        registryName: regConfig.name,
        // 入っていないものは実体を見ても意味がないので "ok" のまま
        ...(healthById.get(pkgId) ?? { health: "ok" as const }),
      });
    }
  }

  // インストール済みだがレジストリにないパッケージも追加
  for (const [pkgId, ver] of installed) {
    if (!seen.has(pkgId)) {
      result.push({
        id: pkgId,
        displayName: pkgId,
        installedVersion: ver,
        latestVersion: ver,
        updateAvailable: false,
        installed: true,
        source: "vpm",
        registryName: "(不明)",
        ...(healthById.get(pkgId) ?? { health: "ok" as const }),
      });
    }
  }

  return result.sort((a, b) => a.id.localeCompare(b.id));
}

// semver 比較（registry.ts と同様）
function compareSemver(a: string, b: string): number {
  const parse = (v: string) => v.replace(/[^0-9.]/g, "").split(".").map(Number);
  const [aMaj = 0, aMin = 0, aPat = 0] = parse(a);
  const [bMaj = 0, bMin = 0, bPat = 0] = parse(b);
  return aMaj !== bMaj ? aMaj - bMaj : aMin !== bMin ? aMin - bMin : aPat - bPat;
}
