// ---------------------------------------------------------------------------
// VPM (VRChat Package Manager) 型定義
// ---------------------------------------------------------------------------

/** レジストリ JSON 内の個別バージョン情報 */
export type VpmPackageVersion = {
  name: string;
  displayName: string;
  version: string;
  description?: string;
  /** .zip のダウンロード URL */
  url?: string;
  dependencies?: Record<string, string>;
  vpmDependencies?: Record<string, string>;
  unity?: string;
  legacyPackages?: string[];
  legacyFolders?: Record<string, string>;
  legacyFiles?: Record<string, string>;
  author?: { name: string; email?: string; url?: string } | string;
};

/** レジストリ JSON 内のパッケージエントリ（全バージョン） */
export type VpmRegistryPackage = {
  versions: Record<string, VpmPackageVersion>;
};

/** VPM レジストリ JSON のトップレベル */
export type VpmRegistry = {
  name: string;
  id?: string;
  url?: string;
  author?: string;
  packages: Record<string, VpmRegistryPackage>;
};

/** アプリ内で管理するレジストリ設定 */
export type RegistryConfig = {
  /** 表示名 */
  name: string;
  /** レジストリ JSON の URL */
  url: string;
  /** ユーザーが追加したものか組み込みか */
  builtin: boolean;
  /**
   * ALCOM/VCC がローカルにキャッシュしたレジストリ JSON のパス。
   * 存在する場合はネットワーク取得より優先して使う。
   */
  localPath?: string;
};

/** インストール状態と比較した結果 */
export type PackageStatus = {
  id: string;
  displayName: string;
  installedVersion: string | null;
  latestVersion: string;
  /** インストール済みかつ最新でない */
  updateAvailable: boolean;
  /** インストール済み */
  installed: boolean;
  source: "vpm";
  /** ダウンロード URL（最新バージョン） */
  downloadUrl?: string;
  description?: string;
  registryName: string;
};
