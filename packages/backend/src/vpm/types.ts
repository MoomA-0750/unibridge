import type { ApiErrorCode, ApiErrorParams } from "../api-errors.js";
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
  /**
   * 配布を取り下げた版（VPMの仕様。理由の文字列が入ることもある）。
   * gco実機の8リポジトリには1件も無かったので、**実測できていない経路**。
   */
  yanked?: boolean | string;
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
 * 説明のつかない状態になる（実機で踏みかけた）。
 *
 * かつてあった `unibridge-only`（自前ファイルにしか無いリポジトリ）は廃止した。
 * 解決に使われないものを登録できてしまう経路そのものを無くしてある。
 */
export type RegistrySource =
  /** VRChat公式・Curated。vrc-getにもunibridgeにも最初から入っている */
  | "builtin"
  /** vrc-get / ALCOM / VCC が共有する settings.json にある。解決に使われる */
  | "vrc-get";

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

// ---------------------------------------------------------------------------
// カタログ（登録済みリポジトリの中にある「入れられるもの」）
//
// **更新可否はここでは言わない。** 版の比較をしているのは `vrc-get outdated` で、
// カタログはリポジトリJSONを読んでいるだけ。ここで版を比べ始めると、
// S4aで廃止したHTTP比較と同じ「別の仕組みで作った数字」が同じ画面に並ぶ。
// ---------------------------------------------------------------------------

export type CatalogPackage = {
  id: string;
  displayName: string;
  description?: string;
  /** 入れることになる版（安定版の最新）。入れられない時は null */
  version: string | null;
  unity?: string;
  registryUrl: string;
  registryName: string;
  installed: boolean;
  /** 入っている版（vpm-manifest.json 側の値） */
  installedVersion?: string;
  /**
   * このままインストールできるか。
   * false になるのは**安定版が1つも無い時だけ**（プレリリースしか無いもの）。
   * 一覧から黙って消すと「このリポジトリには無い」という別の嘘になるので、
   * 行としては出して理由を書く
   */
  installable: boolean;
  /** installable が false のときの理由（日本語1文） */
  reason?: string;
  /** 画面が訳すための印 */
  reasonCode?: "prerelease_only";
};

/** カタログの材料になったリポジトリ1件の状態 */
export type CatalogRegistryStatus = {
  url: string;
  name: string;
  source: RegistrySource;
  /** 読めた時だけ数える。**読めなかったら null**（0件と混ぜない） */
  packageCount: number | null;
  /** どこから読んだか。cache = vrc-getが持っているファイル */
  from: "cache" | "network";
  /** 読めなかった理由 */
  error?: string;
  /** 画面が訳すための印（"fetch_failed" = つながらない） */
  errorCode?: "fetch_failed";
};

/** パッケージ1件の問題（画面の警告一覧にそのまま出す） */
export type VpmProblem = {
  /** パッケージID。manifestに無いフォルダの場合はフォルダ名 */
  id: string;
  /** manifestに無いのに Packages/ にある、package.json を持たないフォルダ */
  health: PackageHealth | "stray-folder";
  /** 何が起きているか（英語1文。訳せなかった時の落ちどころ） */
  message: string;
  /** frontendが訳すためのコード */
  code?: ApiErrorCode;
  params?: ApiErrorParams;
};

