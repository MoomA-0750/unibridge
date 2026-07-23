import fs from "fs";
import path from "path";

// ---------------------------------------------------------------------------
// Unity プロジェクトのメタ情報を読み取るモジュール
//
// 読み取り対象:
//   ProjectVersion.txt          → Unity バージョン
//   ProjectSettings/ProjectSettings.asset → 製品名・会社名・バージョン
//   Packages/manifest.json      → UPM 依存パッケージ
//   Packages/packages-lock.json → UPM 解決済みバージョン
//   Packages/vpm-manifest.json  → VPM (VRChat Package Manager) 依存
// ---------------------------------------------------------------------------

export type PackageEntry = {
  name: string;
  version: string;
  /** "upm" | "vpm" | "embedded" */
  source: string;
};

export type ProjectMeta = {
  id: string;
  /** ProjectSettings の productName */
  productName: string;
  /** ProjectSettings の companyName */
  companyName: string;
  /** ProjectSettings の bundleVersion */
  version: string;
  /** ProjectVersion.txt の m_EditorVersion */
  unityVersion: string;
  /** UPM + VPM パッケージ一覧 */
  packages: PackageEntry[];
  /** EditorBuildSettings に登録されたシーン（パースできた場合のみ） */
  buildScenes: string[];
};

// ---------------------------------------------------------------------------
// パーサーユーティリティ
// ---------------------------------------------------------------------------

/**
 * Unity の擬似 YAML から特定キーの値を抜き出す。
 * Unity YAML は標準 YAML パーサーでは読めないため正規表現で対処する。
 */
function extractYamlValue(yaml: string, key: string): string {
  const match = yaml.match(new RegExp(`^\\s*${key}:\\s*(.+)$`, "m"));
  return match ? match[1].trim().replace(/^['"]|['"]$/g, "") : "";
}

// ---------------------------------------------------------------------------
// 各ファイルの読み取り
// ---------------------------------------------------------------------------

function readUnityVersion(projectPath: string): string {
  const p = path.join(projectPath, "ProjectSettings", "ProjectVersion.txt");
  if (!fs.existsSync(p)) return "unknown";
  const text = fs.readFileSync(p, "utf-8");
  return extractYamlValue(text, "m_EditorVersion") || "unknown";
}

function readProjectSettings(projectPath: string): {
  productName: string;
  companyName: string;
  version: string;
} {
  const p = path.join(projectPath, "ProjectSettings", "ProjectSettings.asset");
  if (!fs.existsSync(p)) {
    return { productName: path.basename(projectPath), companyName: "", version: "" };
  }
  const text = fs.readFileSync(p, "utf-8");
  return {
    productName: extractYamlValue(text, "productName") || path.basename(projectPath),
    companyName: extractYamlValue(text, "companyName"),
    version: extractYamlValue(text, "bundleVersion"),
  };
}

function readUpmPackages(projectPath: string): PackageEntry[] {
  const lockPath = path.join(projectPath, "Packages", "packages-lock.json");
  const manifestPath = path.join(projectPath, "Packages", "manifest.json");

  // packages-lock.json が存在すれば解決済みバージョンを使う
  if (fs.existsSync(lockPath)) {
    try {
      const lock = JSON.parse(fs.readFileSync(lockPath, "utf-8")) as {
        dependencies?: Record<string, { version: string; source: string }>;
      };
      return Object.entries(lock.dependencies ?? {}).map(([name, info]) => ({
        name,
        version: info.version,
        source: info.source ?? "upm",
      }));
    } catch {
      // fallthrough
    }
  }

  // manifest.json だけある場合
  if (fs.existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as {
        dependencies?: Record<string, string>;
      };
      return Object.entries(manifest.dependencies ?? {}).map(([name, version]) => ({
        name,
        version,
        source: "upm",
      }));
    } catch {
      // fallthrough
    }
  }

  return [];
}

function readVpmPackages(projectPath: string): PackageEntry[] {
  // VCC / ALCOM が生成する vpm-manifest.json
  const p = path.join(projectPath, "Packages", "vpm-manifest.json");
  if (!fs.existsSync(p)) return [];

  try {
    const manifest = JSON.parse(fs.readFileSync(p, "utf-8")) as {
      dependencies?: Record<string, { version: string }>;
      locked?: Record<string, { version: string }>;
    };

    // locked があれば解決済みバージョン、なければ dependencies の要求バージョン
    const source = manifest.locked ?? manifest.dependencies ?? {};
    return Object.entries(source).map(([name, info]) => ({
      name,
      version: info.version,
      source: "vpm",
    }));
  } catch {
    return [];
  }
}

function readBuildScenes(projectPath: string): string[] {
  const p = path.join(projectPath, "ProjectSettings", "EditorBuildSettings.asset");
  if (!fs.existsSync(p)) return [];

  try {
    const text = fs.readFileSync(p, "utf-8");
    // path: Assets/... の行を抽出
    const matches = [...text.matchAll(/^\s*path:\s*(.+\.unity)\s*$/gm)];
    return matches.map((m) => m[1].trim());
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// メイン: プロジェクトメタ情報をまとめて返す
// ---------------------------------------------------------------------------

export function readProjectMeta(projectId: string, projectPath: string): ProjectMeta {
  const settings = readProjectSettings(projectPath);
  const upm = readUpmPackages(projectPath);
  const vpm = readVpmPackages(projectPath);

  // 重複排除: VPM が宣言するパッケージは UPM 側にも出る場合があるので VPM 優先
  const vpmNames = new Set(vpm.map((p) => p.name));
  const mergedPackages = [
    ...vpm,
    ...upm.filter((p) => !vpmNames.has(p.name)),
  ].sort((a, b) => a.name.localeCompare(b.name));

  return {
    id: projectId,
    productName: settings.productName,
    companyName: settings.companyName,
    version: settings.version,
    unityVersion: readUnityVersion(projectPath),
    packages: mergedPackages,
    buildScenes: readBuildScenes(projectPath),
  };
}
