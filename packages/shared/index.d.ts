// =============================================================================
// backend と frontend が共有する型。**型だけ**（実行時には何も存在しない）。
// =============================================================================

// -----------------------------------------------------------------------------
// 付けられるコンポーネントの一覧（`GET /api/component-types`）
//
// **平坦なリスト。ツリーは作らない**（plan.md D1）。
// -----------------------------------------------------------------------------

/**
 * 一覧から落とした理由。**日本語はfrontendの辞書が持つ**（backendは英語も日本語も
 * 持たない）。件数だけでなく型ごとに残すのは、「なぜあれが出ないのか」を後から
 * 調べられないと、パッケージ更新で静かに消えたときに気づけないため（D23）。
 */
export type ComponentExclusionReason =
  /** 抽象クラス。実体を付けられない */
  | "abstract"
  /** ジェネリック。型引数が決まらない */
  | "generic"
  /** `[Obsolete]` が付いている */
  | "obsolete"
  /**
   * asmdefでエディタ専用にコンパイルされたアセンブリのComponent。
   * シーンに付けるとビルド時に参照が解決できない。
   * **アセンブリ名に "Editor" が入っているかでは判定していない**——
   * それだと全アバターに必ず付いているものまで落ちる（findings F15-3）
   */
  | "editor-assembly"
  /** 作者が「Add Componentに出すな」と指定している（空のメニューパス） */
  | "hidden-menu"
  /** Transform のように、そもそも追加できないもの */
  | "not-addable";

/** 付けられるコンポーネント1件 */
export type ComponentTypeEntry = {
  /** `"Namespace.Type, AssemblyName"`。**これが指定に使う正のID** */
  id: string;
  /** 型の単純名。**これで指定してはいけない**（衝突する。findings F6） */
  name: string;
  fullName: string;
  assembly: string;
  /** `[AddComponentMenu]` のパス。属性が無ければ空 */
  menuPath: string;
  /** 一覧に出す名前。メニューパスの末尾、無ければ型名 */
  label: string;
  /** 検索の足しになる区切り。メニューパスの親、無ければ `"Scripts"` */
  group: string;
  /** 補助の識別子。ビルトインでは空（MonoScriptアセットを持たないため） */
  scriptGuid: string;
  /** `[DisallowMultipleComponent]`。既に付いていれば追加は失敗する */
  disallowMultiple: boolean;
  /** `[RequireComponent]` で一緒に生える型（単純名） */
  requires: string[];
};

export type ExcludedComponentType = {
  fullName: string;
  assembly: string;
  reason: ComponentExclusionReason;
};

export type ComponentTypeCatalog = {
  ok: boolean;
  types: ComponentTypeEntry[];
  /** 落としたものと理由。画面の隅に出せるようにするためのもの（D23） */
  excluded: ExcludedComponentType[];
  /** 除外前の総数 */
  totalScanned: number;
};

// -----------------------------------------------------------------------------
// 参照の編集値（D16）
// -----------------------------------------------------------------------------

/**
 * その参照プロパティがどちら側を指すか。
 * `"scene"` は Hierarchy から選ぶ、`"asset"` はダンプ同梱の候補から選ぶ。
 */
export type ReferenceKind = "" | "asset" | "scene";

/**
 * 参照を外すときに送る値の型。**空文字は使わない**。
 *
 * 空文字を「外す」の意味にすると、値の組み立てを間違えた経路が黙って参照を
 * 消していき、**外したのかバグなのかを後から区別できない**（findings F16-3）。
 *
 * **実体（文字列そのもの）はここに置けない。** このパッケージは `.d.ts` 1本で、
 * 実行時には何も存在しないため、`const` を書くと import した瞬間に落ちる。
 * 値は `packages/frontend/lib/types.ts` の `NONE_REFERENCE` にある。
 */
export type NoneReference = "(None)";

// -----------------------------------------------------------------------------
// コンポーネントの取り外しが断られたときの理由（D5'）
// -----------------------------------------------------------------------------

/**
 * `[RequireComponent]` の依存グラフを自前で組まず、**Unityに判定させて
 * その答えをコードに直したもの**。文言ではなくコードで返し、frontendが訳す。
 */
export type ComponentRemovalFailureCode =
  /** 他のコンポーネントが依存している。`failureBy` にその名前 */
  | "required_by"
  /** Transform のように、そもそも外せない */
  | "not-removable"
  /** Unityは断ったが、こちらが理由を型に落とせなかった。`failureMessage` に原文 */
  | "refused";
