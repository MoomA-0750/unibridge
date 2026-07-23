import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { fetchRegistry, allRegistries, latestVersion } from "./registry.js";
import type { PackageStatus, VpmPackageVersion } from "./types.js";

const execFileAsync = promisify(execFile);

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
// 全レジストリと照合して PackageStatus[] を返す
// ---------------------------------------------------------------------------

export async function resolvePackageStatuses(
  projectPath: string
): Promise<PackageStatus[]> {
  const installed = installedPackages(projectPath);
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
      });
    }
  }

  return result.sort((a, b) => a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------------------
// VPM CLI によるパッケージインストール
// ---------------------------------------------------------------------------

/** VPM CLI の実行ファイルパスを探す */
async function findVpmCli(): Promise<string | null> {
  // 1. PATH に vpm があるか
  try {
    await execFileAsync("vpm", ["--version"]);
    return "vpm";
  } catch {
    // fallthrough
  }

  // 2. dotnet tool でインストールされた vpm
  try {
    const { stdout } = await execFileAsync("dotnet", ["tool", "list", "--global"]);
    if (stdout.includes("vrchat.vpm.cli")) {
      return "vpm";
    }
  } catch {
    // fallthrough
  }

  return null;
}

export type InstallResult =
  | { success: true; method: "vpm-cli" | "manual"; message: string; downloadUrl?: string }
  | { success: false; error: string; downloadUrl?: string };

/**
 * VPM パッケージをインストールする。
 * VPM CLI が使えない場合は downloadUrl を返してフロントに委譲する。
 */
export async function installPackage(
  projectPath: string,
  packageId: string,
  version?: string,
  onLog?: (line: string) => void
): Promise<InstallResult> {
  // レジストリからダウンロード URL を取得
  const registries = allRegistries();
  let downloadUrl: string | undefined;
  let resolvedVersion = version;

  for (const regConfig of registries) {
    try {
      const registry = await fetchRegistry(regConfig.url, regConfig.localPath);
      const pkg = registry.packages[packageId];
      if (!pkg) continue;

      resolvedVersion = resolvedVersion ?? latestVersion(pkg);
      downloadUrl = pkg.versions[resolvedVersion]?.url;
      break;
    } catch {
      continue;
    }
  }

  // VPM CLI が使えるか確認
  const vpmCli = await findVpmCli();

  if (vpmCli) {
    onLog?.(`[VPM] vpm add package ${packageId}@${resolvedVersion ?? "latest"}`);
    try {
      const args = ["add", "package", packageId];
      if (resolvedVersion) args.push("--version", resolvedVersion);

      const { stdout, stderr } = await execFileAsync(vpmCli, args, {
        cwd: projectPath,
        maxBuffer: 2 * 1024 * 1024,
      });

      for (const line of (stdout + stderr).split(/\r?\n/)) {
        if (line.trim()) onLog?.(line);
      }

      return { success: true, method: "vpm-cli", message: `${packageId} をインストールしました` };
    } catch (e: unknown) {
      const err = e as { stderr?: string; message?: string };
      return {
        success: false,
        error: err.stderr ?? err.message ?? String(e),
        downloadUrl,
      };
    }
  }

  // VPM CLI がない場合は downloadUrl を返してフロントに委譲
  if (downloadUrl) {
    return {
      success: false,
      error: "VPM CLI が見つかりませんでした。VRChat Creator Companion または vpm CLI をインストールしてください。",
      downloadUrl,
    };
  }

  return {
    success: false,
    error: `VPM CLI が見つからず、${packageId} のダウンロード URL も取得できませんでした。`,
  };
}

// semver 比較（registry.ts と同様）
function compareSemver(a: string, b: string): number {
  const parse = (v: string) => v.replace(/[^0-9.]/g, "").split(".").map(Number);
  const [aMaj = 0, aMin = 0, aPat = 0] = parse(a);
  const [bMaj = 0, bMin = 0, bPat = 0] = parse(b);
  return aMaj !== bMaj ? aMaj - bMaj : aMin !== bMin ? aMin - bMin : aPat - bPat;
}
