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

/**
 * そのリポジトリが**どこに登録されているか**。
 *
 * パッケージの解決（更新可否の判定・インストール）をしているのは vrc-get なので、
 * **vrc-getが知らないリポジトリは解決に使われない。** unibridgeの一覧に
 * 出ているだけで「使える」ように見せると、「登録したのに未照合のまま」という
 * 説明のつかない状態になる（実機で踏みかけた）。区別できるようにしておく。
 */
export type RegistrySource =
  /** VRChat公式・Curated。vrc-getにもunibridgeにも最初から入っている */
  | "builtin"
  /** vrc-get / ALCOM / VCC が共有する settings.json にある。解決に使われる */
  | "vrc-get"
  /** unibridgeの `vpm-registries.json` にしか無い。**解決には使われない** */
  | "unibridge-only";

/** 一覧表示用のレジストリ（どこに登録されているかを添えたもの） */
export type RegistryEntry = RegistryConfig & { source: RegistrySource };

// ---------------------------------------------------------------------------
// ディスク側の実体の状態
//
// インストール済みかどうかを vpm-manifest.json だけで判定していたため、
// **フォルダが空でも「入っている」ようにしか見えなかった**（実機で発覚:
// io.github.azukimochi.bone-renamer が中身ゼロのフォルダだけ残っており、
// Unityは毎回 `missing package manifest` と警告していたのに画面には出ていなかった）。
// Packages/<id>/ を実際に見て、manifestとの食い違いを状態として持つ。
// ---------------------------------------------------------------------------

export type PackageHealth =
  /** manifestどおりに入っている */
  | "ok"
  /** manifestにあるのにフォルダが無い */
  | "folder-missing"
  /** フォルダはあるが空。Unityからはパッケージとして見えない */
  | "folder-empty"
  /** 中身はあるが package.json が無い（または壊れている）。Unityが認識しない */
  | "no-package-json"
  /** manifestのバージョンと package.json のバージョンが食い違う */
  | "version-mismatch"
  /**
   * ディスク上は正常だが、どのリポジトリにも見つからず最新版と比較できない。
   * リポジトリ未登録のまま入っているパッケージがこれになる（更新の可否が不明で、
   * `vrc-get upgrade` の全体指定を中断させる原因にもなる）
   */
  | "no-registry";

/** パッケージ1件の問題（画面の警告一覧にそのまま出す） */
export type VpmProblem = {
  /** パッケージID。manifestに無いフォルダの場合はフォルダ名 */
  id: string;
  /** manifestに無いのに Packages/ にある、package.json を持たないフォルダ */
  health: PackageHealth | "stray-folder";
  /** 何が起きているか（日本語1文） */
  message: string;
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
  /** Packages/<id>/ の実体の状態 */
  health: PackageHealth;
  /** health が "ok" でないときの説明（画面にそのまま出す） */
  healthDetail?: string;
};
