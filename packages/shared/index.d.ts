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

// -----------------------------------------------------------------------------
// メニュー項目（L2。`GET /api/menus/items` と `GET /api/menus/run-result`）
// -----------------------------------------------------------------------------

/**
 * メニューの一覧から落とした理由。**日本語はfrontendの辞書が持つ**。
 * コンポーネントの `ComponentExclusionReason` と同じ考え方（D23）。
 */
export type MenuExclusionReason =
  /** `[MenuItem(path, true)]` の検証関数。項目そのものではない */
  | "validate"
  /**
   * `CONTEXT/…`。対象を `MenuCommand` で受け取る作りで、
   * `ExecuteMenuItem` からは対象を渡せない。しかも**対象が無くても
   * `True` を返す**（findings F4）ので、残すと嘘の成功を報告することになる
   */
  | "context-menu"
  /** `internal:` 始まり。Unity内部用 */
  | "internal"
  /** `Assets/…`。Projectウィンドウの選択が前提で、unibridgeにその概念が無い */
  | "project-window"
  /** 宣言元が `UnityEditor.*` / `UnityEngine.*`。Unity本体の機能 */
  | "editor-builtin"
  /** 同じパスに本体が2つあった。先に見つけた方を使う */
  | "duplicate";

/** メニュー項目1件 */
export type MenuItemEntry = {
  /** 実行に使うパス。**ホットキーの接尾辞（`%#c` 等）を落とした形** */
  path: string;
  /** 属性に書かれていた生の文字列。剥がし間違いに気づけるように残している */
  rawPath: string;
  /** 末端の表示名（`...` は落としてある。**`path` からは落とさない**） */
  label: string;
  /** 親のパス。画面での見出しに使う */
  group: string;
  assembly: string;
  /** `DeclaringType.FullName + "." + Name`。実行時の突き合わせに使う */
  method: string;
  /**
   * validate の対があるか。
   *
   * **false のとき `enabled` は「押せる」の根拠にならない。**
   * Unityは検証関数が無ければ常に有効として扱うだけで、
   * 実際に安全かどうかは何も確かめていない。しかも大文字小文字違いで
   * 対が孤立している項目が実在する（findings F5 / F19-2）
   */
  hasValidate: boolean;
  /** `(MenuCommand)` を取るか。true なら実行は `MethodInfo` の直呼び（D8'） */
  takesMenuCommand: boolean;
  priority: number;
  /** 一覧を作ったときの選択状態での `Menu.GetEnabled`（D9'） */
  enabled: boolean;
  /** `Menu.GetChecked`。`checkedStateReliable` が false なら信用しない */
  checkedNow: boolean;
};

export type ExcludedMenuItem = {
  path: string;
  assembly: string;
  reason: MenuExclusionReason;
};

export type MenuItemCatalog = {
  ok: boolean;
  items: MenuItemEntry[];
  excluded: ExcludedMenuItem[];
  /** 展開した属性の総数（除外前） */
  totalScanned: number;
  /** 一覧を作ったときに選択していたGameObject（空＝選択なし） */
  targetId: string;
  targetName: string;
  scenePath: string;
  mode: EditorMode;
  /**
   * `checkedNow` を信じてよいか。
   *
   * 判定材料は batchmode かどうかでは**ない**。トグルは `delayCall` 経由で
   * `Menu.SetChecked` する作りが普通で、エディタのループが回っていないと
   * 反映が次回に持ち越される。常駐はループを回し続けているので問題にならない
   * （findings F19-3）
   */
  checkedStateReliable: boolean;
  /** `Menu.GetEnabled` を全件舐めるのにかかった時間（ms） */
  enabledProbeMs: number;
  hotkeyStripped: number;
  /**
   * ★**Unityではなくbackendが足す値。** 一覧を作った時のモード（`mode`）ではなく、
   * **今これから実行するとしたらどちらになるか**。
   *
   * 2つが食い違うと、`enabled` も `checkedNow` も別のモードで測った値になる。
   * batchの `DisplayDialog` は即座に否定側を返すのに（F13）、GUIでは本当に
   * 人を待って固まる（F24-5）ので、**同じ項目でも起きることが変わる**。
   * 黙って古い一覧を見せない
   */
  currentMode?: EditorMode;
};

/** Unityの動かし方。**同じ項目でも振る舞いが変わる**ので記録に含める（D10''） */
export type EditorMode = "batch" | "gui";

/** メニュー実行中に出たログ1件 */
export type MenuRunLogEntry = {
  /** Error / Exception / Assert / Warning */
  type: string;
  message: string;
  /**
   * スタックトレース。
   * **メッセージだけでは足りない**——実測では8件全部が
   * `NullReferenceException: Object reference not set to an instance of an object`
   * で、トレースを見て初めて別のパッケージの静的初期化が原因だと分かった（F19-6）
   */
  stackTrace: string;
};

export type SceneRootRef = {
  /** GlobalObjectId。実行前から在ったものについては空 */
  id: string;
  name: string;
};

/**
 * メニュー実行が断られた／失敗した理由。
 *
 * **「呼べなかった」と「呼んだが落ちた」を分ける**（findings F19-4）。
 * 次にやることが違う——前者は対象や条件を直す、後者はツール側の問題を見る。
 */
export type MenuRunFailureCode =
  /** 今の選択では実行できない（validateが拒否した） */
  | "menu_disabled"
  /** `ExecuteMenuItem` が false を返した。叩けなかった */
  | "menu_not_executed"
  /** 呼べたが、処理の途中で例外が出て落ちた */
  | "menu_threw"
  /** 実行中にスクリプトの再読み込みが起きて中断された（D30） */
  | "domain_reload";

export type MenuRunResult = {
  /**
   * この結果を作ったジョブのid。
   *
   * ★**Unityは書かない。** このファイルを書くのはUnity側（`UnibridgeMenus.cs`）で、
   *   backendのジョブidを知らない。だから**実行の後にbackendが焼き込む**。
   *   焼き込む前・レシピ（L4）の中のメニュー実行で書かれたものは空文字になる。
   *
   * **なぜ要るのか。** 結果ファイルは1本しか無く、消すのはワーカーの中だけ。
   * ジョブが**ワーカーに届く前に断られる**と誰も消さないので、次に読んだ者が
   * **前回の結果を今回のものとして読む**（F44-2b で実際に踏んだ）。
   * 読む側は自分のジョブidと突き合わせてから使うこと。
   * 空文字なら「自分のものだと確かめられない」＝**使わない**。
   */
  jobId: string;
  /** 実行として成立したか。**中身が成功したかどうかではない** */
  ok: boolean;
  menuPath: string;
  method: string;
  /** `execute-menu-item` か `method-invoke`（D8'） */
  invocation: string;
  /**
   * `ExecuteMenuItem` の戻り値。**成功を意味しない**（findings F4）。
   * 実測では例外が8件出ていても `true` だった。`hadErrors` と併せて見る
   */
  returnValue: boolean;
  elapsedMs: number;
  scenePath: string;
  targetId: string;
  targetName: string;
  mode: EditorMode;

  /**
   * 実行で**増えた**シーンのルート。
   * **保存はしていない。** 別のシーンを開くと消える（findings F3）
   */
  addedSceneRoots: SceneRootRef[];
  removedSceneRoots: SceneRootRef[];
  /**
   * `Assets` **配下**に増えたもの。参照が切れると孤児として溜まる（F3）。
   *
   * ★**2026-08-25に直下から再帰に広げた**（F48）。以前は直下だけだったので、
   * **既にあるフォルダの中に**書かれたものが見えていなかった。
   * 多いときは200件で切る——実数は `createdAssetsTotal`
   */
  createdAssets: string[];
  deletedAssets: string[];
  /** 切り詰める前の実数。配列の長さと違えば「まだある」 */
  createdAssetsTotal: number;
  deletedAssetsTotal: number;

  /**
   * ★**`Assets` の外**（`ProjectSettings` / `Packages`）で増減したもの（F48）。
   *
   * **申告（`writes`）の判定には混ぜない。** 語彙が `none`/`scene`/`assets` で
   * `assets` が天井なので、混ぜても「申告超え」になりようがない（F47-1）。
   * かといって語彙を増やすと「`ProjectSettings` を書き換えると約束するレシピ」
   * という、意味があるとは思えないものを作ることになる。
   * **判定はしないが、起きたことは隠さない**という置き方
   */
  createdOutside: string[];
  deletedOutside: string[];
  createdOutsideTotal: number;
  deletedOutsideTotal: number;

  errors: MenuRunLogEntry[];
  warnings: MenuRunLogEntry[];
  /** 実行中に Error / Exception が出たか。`returnValue` とは独立（F4） */
  hadErrors: boolean;

  /**
   * Unityが言う「未保存の変更がある」。
   * **「何も起きなかった」の根拠にはならない**——bake後も false のことがある（F3）
   */
  sceneDirty: boolean;
  /** 実行でPlay Modeに入ったか。入られると以降の編集は保存されない */
  playModeEntered: boolean;

  checkedBefore: boolean;
  checkedAfter: boolean;
  checkedStateReliable: boolean;

  /** 空文字＝断られても落ちてもいない */
  failureCode: MenuRunFailureCode | "";
  failureMessage: string;
};

/**
 * 「この項目をこのモードで実行したら何が起きたか」の記録（D10''）。
 *
 * **`mode` をキーに含めるのが要点。** batchmodeのモーダルは固まらず
 * すべて否定側に倒れる（findings F13）が、GUIモードでは本物のモーダルが出て
 * 誰も押せない。batchで「安全」と記録した項目が、GUI導入後に無反応の原因になる。
 */
export type MenuOutcomeRecord = {
  path: string;
  mode: EditorMode;
  /** 最後に実行した時刻（ISO8601） */
  lastAt: string;
  /** これまでの実行回数 */
  runs: number;
  lastFailureCode: MenuRunFailureCode | "";
  lastErrorCount: number;
  lastElapsedMs: number;
  /** 一度でも `Assets` にものを作ったか */
  everCreatedAssets: boolean;
  /** 一度でもシーンのルートを増やしたか */
  everAddedSceneRoots: boolean;
  /** 一度でもPlay Modeに入ったか。**これは押す前に警告する価値がある** */
  everEnteredPlayMode: boolean;
};

// ---------------------------------------------------------------------------
// プレビューの注視対象（L2の残り）
// ---------------------------------------------------------------------------

/**
 * 「寄せてほしい」と頼んだ結果。
 *
 * **`ok` 以外でも絵は返る**（Unityはシーン全体に落として描く）。
 * だからこの値を見ずに絵だけ出すと、
 * **寄ったつもりで別のものを見ている**状態に気づけない（findings F21-4）。
 */
export type PreviewFocusState =
  /** 寄せられた */
  | "ok"
  /** idを引けなかった。保存されていないオブジェクトのidは振り直される */
  | "unresolved"
  /** 見つかったが配下に描けるものが無い（寄れないのと同じ扱い） */
  | "no-renderers";

export type PreviewFocusResult = {
  state: PreviewFocusState;
  /** 引けた場合の名前。引けなければ空 */
  name: string;
};

/** プレビューで今どこに寄っているか。frontendが持つ */
export type PreviewFocus = {
  /** 対象の `GlobalObjectId` */
  id: string;
  /** 頼んだ時点で分かっていた名前（表示用） */
  name: string;
};

// ---------------------------------------------------------------------------
// EditorWindow（L3）
//
// GUIモードの常駐でだけ意味がある。Unity側は `UnibridgeWindows.cs`。
// ---------------------------------------------------------------------------

/**
 * 窓の親。**撮ってよいかはこれで決まる**。
 *
 * - `HostView` … 浮いている窓。撮ってよい唯一の形
 * - `DockArea` … ドックに載っている。**撮るとtry/catch不能のSIGSEGVでエディタごと死ぬ**（F22-8）
 * - `none`     … まだ親が付いていない
 * - `unknown`  … Unity内部の作りを読めなかった。**判定不能なので撮らない**
 *
 * 文字列型なのは、将来Unityが増やした型名がそのまま返ってくるため
 * （知らない名前は `capturable` が false になるので、増えても安全側に倒れる）
 */
export type EditorWindowParentKind = string;

export type EditorWindowTypeEntry = {
  /** `CreateInstance` に渡せる完全修飾名 */
  type: string;
  /** 表示用の短い名前 */
  label: string;
  assembly: string;
  /** Unity本体のアセンブリで宣言されているか（アセンブリ名の接頭辞判定） */
  builtin: boolean;
};

export type EditorWindowTypeCatalog = {
  ok: boolean;
  generation: string;
  mode: EditorMode;
  items: EditorWindowTypeEntry[];
  totalScanned: number;
};

export type EditorWindowEntry = {
  /** `GetInstanceID()`。**同じ型が何枚も開きうるので、指すのは常にこれ**（F22-2） */
  id: number;
  /** 常駐の世代（7.2.2）。落ちて上がり直すと変わる */
  generation: string;
  type: string;
  assembly: string;
  /**
   * 表示用。**同一性の判定に使ってはいけない。**
   * 窓は描画中に自分でタイトルを書き換える（F29-6）
   */
  title: string;
  parentKind: EditorWindowParentKind;
  /** `parentKind` が `HostView` の時だけ true */
  capturable: boolean;
  /** いま前面か。ツールの確認ダイアログが開いている間はそれが前面になる（古い常駐には無い） */
  focused?: boolean;
  /** 色を選ぶ窓（ColorPicker）のとき: HDR の色の欄から開いたか */
  colorHdr?: boolean;
  /** 色を選ぶ窓のとき: 今の色（"r,g,b,a"。HDR は 1 を超える） */
  colorValue?: string;
  /** **リクエストを跨いで動く**（F29-6）。frontendにキャッシュさせない */
  x: number;
  y: number;
  width: number;
  height: number;
  pixelsPerPoint: number;
};

export type EditorWindowCatalog = {
  ok: boolean;
  generation: string;
  mode: EditorMode;
  items: EditorWindowEntry[];
};

/** キャプチャに付いてくるメタ（HTTPヘッダ `X-Editor-Window`） */
export type EditorWindowCaptureMeta = {
  ok: boolean;
  /**
   * batch の仮の窓（本物の窓は作らず、Unity が画面なしで描いたもの）。絵は無いので、
   * 要素の一覧だけで描く（「画像で表示」は出さない）
   */
  isVirtual?: boolean;
  /**
   * 仮の窓で、UI Toolkit の部分を Unity に描かせた絵を返したか。画面はその絵を下に敷き、
   * 上に IMGUI の部品を並べる（UI Toolkit の文字・画像は絵に入っているので並べない）
   */
  uiLayer?: boolean;
  /** 仮の窓で、中で送らずに全部見せるのに要る高さ（無ければ 0）。画面は窓をここまで伸ばす */
  contentHeight?: number;
  /**
   * Inspector で、GameObject の見出し（名前・有効・タグ・レイヤー）と Transform の下端。
   * ここから下がコンポーネント。分からない・GameObject でないときは 0 か無し
   */
  componentsTop?: number;
  /** 入力（L3-c）はこれを必須で受け取り、一致しなければ拒否する */
  generation: string;
  id: number;
  type: string;
  title: string;
  parentKind: EditorWindowParentKind;
  widthPx: number;
  heightPx: number;
  /** frontendに定数2を焼き込まないために毎回返る */
  pixelsPerPoint: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** 絵のMD5（先頭16桁）。「押しても絵が変わらなかった」を言うために使う */
  hash: string;
  /** 色数の標本（上限64）。1なら真っ白 */
  colors: number;
  blank: boolean;
  /** 何回撮り直したか（1枚目が真っ白なことがある。F29-6） */
  attempts: number;
  bytes: number;
};

/** 撮れた1枚 */
export type EditorWindowShot = {
  /** `URL.createObjectURL` したもの。**使い終わったらrevokeする** */
  url: string;
  bytes: number;
  /** ヘッダを読めなかった場合は null（絵は出せるが、押すことはできない） */
  meta: EditorWindowCaptureMeta | null;
  /**
   * 撮った描き直しの間に窓が描いた要素。ブラウザで本物の部品として描き直すのに使う。
   * 記録できなかった場合（Harmony が無い等）は null で、理由は elementsReason
   */
  elements: EditorWindowElement[] | null;
  elementsReason?: string;
  /**
   * 撮るのを頼んだ時刻（`performance.now()`）。後から頼んだ撮り直しがもう出ていれば、
   * 先に頼んで遅れて届いた方では上書きしない（古い幅の絵に戻っていた）
   */
  requestedAt?: number;
};

/**
 * 窓が描いた要素1つ（IMGUI の GUIStyle の描画、または UI Toolkit の部品）。
 * 位置は窓ローカルの点。cx..ch は見えている範囲（スクロールの外は切る）
 */
export type EditorWindowElement = {
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  cw: number;
  ch: number;
  /** GUIStyle の名前（button / textfield / Foldout …）か、UI Toolkit なら "uie-button" 等 */
  style: string;
  text: string;
  tooltip: string;
  image: boolean;
  /** 押せない（Unity が無効の状態で描いた欄。Script の欄など）。古い常駐には無い */
  disabled?: boolean;
  on: boolean;
  hover: boolean;
  active: boolean;
  focus: boolean;
  controlId: number;
  /** "draw" / "text"（入力中のテキスト欄）/ "prefix"（欄の左のラベル）/ "uie" */
  via: string;
  fontSize: number;
  fontStyle: string;
  align: string;
  color: string;
  wordWrap: boolean;
  /**
   * 絵（アイコン・サムネイル）を画像にしたもの（data URL）。仮の窓では撮った絵が無いので
   * Unity がテクスチャから作る。空ならブラウザは撮った絵から切り抜く
   */
  imageData?: string;
  /** 絵を部品いっぱいに引き伸ばす（数ピクセルの色塗り用の絵。縦横比を保つと小さな四角になる） */
  stretch?: boolean;
  /** 色見本（ColorField の中身。style は "ColorSwatch"）の色。"#RRGGBBAA" */
  swatch?: string;
};

/**
 * 窓に対象を差した結果（L3-a2 / F29）。
 * **頼んだものではなく、窓が実際に見ているものが返る**（施錠の裏取り）
 */
export type EditorWindowTargetResult = {
  ok: boolean;
  generation: string;
  id: number;
  type: string;
  /** 施錠できたか。false は選択に追従する状態に戻したということ */
  locked: boolean;
  targetId: string;
  targetName: string;
  /** 空なら、対象が拾われる前に固定されている（頼んだのに空＝異常） */
  inspectedName: string;
  inspectedType: string;
  /** D22が守られたことの裏取り。空でなければ選択を持ち越している */
  selectionAfter: string;
};

/**
 * 押そうとした部品（撮ったときの種類・文字・位置）。撮ったあとで配置が動いていたら、
 * Unity 側が今の配置で同じ部品を探して押す点をずらす（仮の窓だけ）
 */
export type EditorWindowInputAnchor = Pick<EditorWindowElement, "style" | "text" | "x" | "y" | "w" | "h">;

/** 送れる入力1件。座標は**窓ローカルの点**（画像ピクセル ÷ pixelsPerPoint） */
export type EditorWindowInputEvent = {
  type:
    | "MouseDown"
    | "MouseUp"
    | "MouseMove"
    | "MouseDrag"
    | "ScrollWheel"
    | "KeyDown"
    | "KeyUp"
    /** フォーカス中のテキスト欄を全選択（エディタのコマンド。OSに依らない） */
    | "SelectAll"
    /** アセット（assetPath）をこの点に落とす。Project からのドラッグと同じ */
    | "DropAsset"
    /** 色を選ぶ窓に色（color）を入れ、開いた元の色の欄へ届ける */
    | "SetColor";
  x: number;
  y: number;
  button?: number;
  clickCount?: number;
  deltaX?: number;
  deltaY?: number;
  /** `UnityEngine.KeyCode` の名前 */
  key?: string;
  /** 打ちたい文字。**IMGUIのテキスト欄はこちらしか見ない** */
  character?: string;
  /** DropAsset で落とすアセット（`Assets/...`） */
  assetPath?: string;
  /** DropAsset で落とすシーンの物（GlobalObjectId。assetPath の代わり） */
  objectId?: string;
  /** SetColor で入れる色（"RRGGBBAA"） */
  color?: string;
  /** SetColor で、HDR の色の明るさ（Unity の Intensity。2 の何乗倍か）。HDR の欄のときだけ効く */
  intensity?: number;
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  command?: boolean;
};

export type EditorWindowInputStep = {
  type: string;
  x: number;
  y: number;
  /** `SendEvent` の戻り。**false は失敗ではない**（そこに押せるものが無かった。F26-2） */
  used: boolean;
};

/** 押した結果（L3-c）。ジョブの戻り値として返る */
export type EditorWindowInputResult = {
  ok: boolean;
  generation: string;
  id: number;
  type: string;
  sent: number;
  /** 受け取られた件数。**0でも失敗ではない** */
  used: number;
  /** 押した結果、その窓自身が閉じた */
  windowClosed: boolean;
  steps: EditorWindowInputStep[];
  /** 押した結果あらたに開いた窓（◉ → 選択窓、のような連鎖） */
  opened: EditorWindowEntry[];
  closedIds: number[];
  /** 押した結果 Unity が指し示した（PingObject）アセットのパス。無ければ空 */
  pingedAsset?: string;
  /** 同じく、指し示したシーンの物（GlobalObjectId）。無ければ空 */
  pingedSceneId?: string;
  elapsedMs: number;
};

// ---------------------------------------------------------------------------
// ツールのレシピ（L4）
//
// `~/.unibridge/tool-data/adapters/*.json` に置かれた、**既存プリミティブの
// 呼び出しの並び**（plan.md 5章）。Unity側のコードは1行も増えない。
//
// これが在る理由は、ユーザーが最初に置いた制約そのもの:
// 「個別ツールに対応させる実装を拡張機能的に入れられるようにする」。
// つまり **コードに条件分岐を足す代わりに、データを置けるようにする**。
//
// 動機になった実例（findings F15-4）: あるツールのコンポーネントは
// `Reset()` を呼んでも既定値を入れない（作者が「Inspectorから足された時だけ
// 初期化する」と決めているため）。結果、真偽値が2つ `false` のまま載る。
// 「足して、正しい値を入れる」をデータとして書けるようにするのがここ。
// ---------------------------------------------------------------------------

/** レシピが何を書き換えると**申告している**か。**観測結果ではない**（D26で突き合わせる） */
export type ToolAdapterWrites =
  /** 何も書かない（読むだけ。今のところ実例は無い） */
  | "none"
  /** シーンを書き換える。履歴から戻せる */
  | "scene"
  /** `Assets` にものを作りうる。**戻せない**（生成物は履歴の対象外） */
  | "assets";

/** レシピ1ステップ。**すべて既存のプリミティブへの写像**で、新しい操作を作らない */
export type ToolAdapterStep =
  | {
      op: "add-component";
      /** `"Namespace.Type, AssemblyName"`。単純名は受け付けない（F6） */
      typeId: string;
    }
  | {
      op: "set-property";
      /**
       * 書き込む先。**同じレシピの中の `add-component` ステップしか指せない。**
       *
       * 「型で既存のコンポーネントを指す」形をわざと入れていない:
       * `[DisallowMultipleComponent]` は普遍ではないので、同じ型が2つ付いている時に
       * 型で指すと**どちらか分からない**。先頭を選ぶ実装にすると
       * plan.md「絶対に守ること」7の「別のコンポーネントに書き込む」を静かに踏む。
       */
      componentFromStep: number;
      path: string;
      type: string;
      value: string;
    }
  | {
      op: "run-menu-item";
      menuPath: string;
      /** 一覧を作った時のメソッド。食い違えば実行しない（D24と同じ考え方） */
      expectedMethod: string;
    };

/**
 * ステップが参照している識別子が、このプロジェクトで見つかったか。
 *
 * ★`unverified` が要る理由: カタログ（`component-types.json` /
 * `menu-items.json`）をまだ一度も作っていない時に「型が見つかりません」と
 * 言うのは**嘘**。無いと分かったのか、確かめていないのかを区別する。
 */
export type ToolAdapterRefState = "found" | "not-found" | "unverified";

export type ToolAdapterRef = {
  /** 何番目のステップの参照か */
  step: number;
  /** `component-type` か `menu-item` */
  kind: string;
  /** 探した識別子そのもの */
  id: string;
  state: ToolAdapterRefState;
};

/**
 * 読み込みの結果。**読めなかったものも必ず1件返す**（plan.md 5章）。
 * 「解決できないものは出さない」だけだと、書いた本人が唯一のデバッガなのに
 * 失敗が黙って消える。
 */
export type ToolAdapterState =
  /** 読めて、参照している識別子も見つかった（または確かめられなかっただけ） */
  | "ok"
  /** 読めたが、参照している型やメニューがこのプロジェクトに**無い** */
  | "unresolved"
  /** JSONとしては読めたが、形が違う or `schemaVersion` が未知 */
  | "invalid"
  /** JSONとして壊れている */
  | "parse-error";

/** 形が違った箇所。zodのissueを画面に出せる形に落としたもの */
export type ToolAdapterIssue = {
  /** `steps.1.path` のようなドット区切り。空文字＝根 */
  path: string;
  /**
   * ★**訳すためのコード**（frontendが `error.<code>` を引く）。
   *
   * これが無いと、レシピを断った理由が**英語のまま**日本語の画面に出る
   * （実測 F38-5）。`api-errors.ts` 冒頭の「backendは日本語を持たない。
   * コードを訳すのはfrontend」という取り決めの、反対側に空いていた穴。
   * 訳が無いコードのときだけ `message` に落とす。
   */
  code: string;
  /** 訳文の `{expected}` 等に差し込む値。**コードと必ず一緒に運ぶ** */
  params: Record<string, string | number>;
  /** 英語の文面。frontendがそのコードを知らないときの落ちどころ */
  message: string;
};

export type ToolAdapterEntry = {
  /** **ファイル名（拡張子なし）がそのままid。** JSONにidは持たせない */
  id: string;
  file: string;
  state: ToolAdapterState;

  // --- state が "ok" / "unresolved" のときだけ埋まる ---
  name: string;
  description: string;
  writes: ToolAdapterWrites;
  steps: ToolAdapterStep[];
  refs: ToolAdapterRef[];
  /**
   * 確かめられなかった参照の数。**0でないなら画面は「あります」と言ってはいけない**
   * （カタログをまだ作っていない）
   */
  unverifiedCount: number;

  // --- state が "invalid" のとき ---
  /**
   * 形が違った箇所。**`versionMismatch` が false のとき、ここは必ず1件以上入る**
   * ——理由の無い行を出さないため（画面はここを並べるしかない）
   */
  issues: ToolAdapterIssue[];
  /**
   * ★**`schemaVersion` が違ったか。**
   *
   * 「値が0かどうか」で判定してはいけない。`"schemaVersion": 0` と書かれた
   * ファイルは**版が違う**のに `foundSchemaVersion` が0になり、
   * 0を「版の不一致ではない」の印にすると**理由が1つも出ない行**になる
   */
  versionMismatch: boolean;
  /** 読んだ `schemaVersion` の値（`versionMismatch` が true のときだけ意味がある） */
  foundSchemaVersion: number;
  /**
   * ★**書いてあったものをそのまま**（`"2"` のように数値でないこともある）。
   *
   * `foundSchemaVersion` は number なので、`"2"` と引用符付きで書かれた場合に
   * 0 に潰れて「版は 0」という嘘になる。画面はこちらを優先して出す。
   */
  foundSchemaVersionText: string;

  // --- state が "parse-error" のとき ---
  /** `JSON.parse` の例外から拾った位置。取れなければ0 */
  errorLine: number;
  /**
   * ★位置が確かでないとき（`errorApproximate`）の**範囲の終わり**。
   *
   * 抜粋から場所を割り出す経路では、抜粋の窓が誤りを**跨いでいる**ので、
   * 端のどちらを取っても1行ずれる。分かっているとおり範囲で出す。
   * 確かなときは `errorLine` と同じ値。
   */
  errorLineEnd: number;
  errorColumn: number;
  /**
   * ★**行は分かったが、列は分からない**（F38-8）。
   *
   * V8のメッセージには位置を言わない種類があり（配列の末尾カンマ等）、
   * そのときは文面に入っている**元ファイルの抜粋**を探して行だけ出す。
   * 画面は「◯行目**のあたり**」と、確かでないことが分かる言い方にする。
   */
  errorApproximate: boolean;
  /**
   * ★**ファイルを読むことすらできなかった**（権限・ディレクトリ・I/O）。
   *
   * true のとき JSON は1文字も読んでいないので、画面は
   * 「JSONが壊れています」と言ってはいけない（直す場所が違う）。
   */
  readError: boolean;
  parseMessage: string;
};

export type ToolAdapterCatalog = {
  /**
   * 読みに行けたか。**ディレクトリごと読めなかった場合だけ false。**
   *
   * ★「まだ無い」（ENOENT）と「読めない」（権限・I/O）を混ぜないための旗。
   *   混ぜると、レシピが入っているのに読めていない人に
   *   「まだ1つもありません」と出る
   */
  ok: boolean;
  /** `ok: false` のときの理由（`fs` の例外の文字列） */
  error: string;
  /** 実際に読んだディレクトリ（画面に出す。ユーザーが手で置く場所なので） */
  dir: string;
  adapters: ToolAdapterEntry[];
  /** このunibridgeが読める版。`schemaVersion` がこれ以外なら `invalid` */
  supportedSchemaVersion: number;
  /**
   * **今の常駐の動き方**（`batch` / `gui`）。
   *
   * 蓄積した観測はモードごとに別レコードなので、画面はこれで引く。
   * 別のモードのレコードで代用すると、**一度立った警告が下がる**
   */
  mode: EditorMode;
};

/** 1ステップの実行結果 */
export type ToolAdapterStepResult = {
  index: number;
  op: string;
  /** 実行として成立したか */
  ok: boolean;
  /** `add-component` のときだけ。次のステップが指す添字 */
  componentIndex: number;
  /** 一緒に生えたもの（`[RequireComponent]`）。頼んでいないので必ず出す */
  alsoAdded: string[];
  /** 失敗した場合の理由（コード。文言はfrontendが訳す） */
  failureCode: string;
  /**
   * コードの文面に差し込む値。**コードだけ運んで値を運ばないと、
   * 訳文の `{step}` が埋まらないまま画面に出る**（未指定のプレースホルダは
   * わざと残す作りなので、素通りしない）
   */
  failureParams: Record<string, string | number>;
  /** コードに落とせなかった場合の原文（訳が無いときだけ使う） */
  failureMessage: string;
  elapsedMs: number;
};

/**
 * レシピの実行結果（ジョブの戻り値）。
 *
 * ★**途中で落ちても巻き戻さない。** どこまで進んだかを必ず出す。
 * 黙って全部成功に見せない（plan.md「絶対に守ること」7）。
 */
export type ToolAdapterRunResult = {
  ok: boolean;
  /**
   * この結果を作ったジョブのid。
   *
   * ★**画面がこれを照合する。** 失敗した実行の結果はジョブからは取れない
   *   （失敗時に `returnvalue` を返さない）ので、画面はファイルに残った
   *   こちらを読む。照合せずに読むと、**ワーカーに届く前に落ちた実行**で
   *   前回の成功が今回の結果として出る（同種の罠をQuest対応で踏んでいる）
   */
  jobId: string;
  adapterId: string;
  mode: EditorMode;
  targetId: string;
  scenePath: string;
  /** 申告 */
  declaredWrites: ToolAdapterWrites;
  /**
   * **試したステップだけが入る。** 途中で落ちたら、そこから後ろは入らない。
   * ★だから**これの件数をレシピの総数として使ってはいけない**
   *   （1つ目で落ちた3ステップのレシピが「1ステップのレシピ」に見える）。
   *   総数は `totalSteps` を見ること
   */
  steps: ToolAdapterStepResult[];
  /** レシピが持っているステップの総数（試した数ではない） */
  totalSteps: number;
  /** 最後まで通ったステップ数 */
  completedSteps: number;
  /** 落ちたステップの番号。-1＝落ちていない */
  failedStep: number;

  /** 実行で増えた `Assets`（`run-menu-item` があるときだけ埋まる）。**戻せない** */
  createdAssets: string[];
  /**
   * ★**メニュー実行が消したもの**（`MenuRunResult.deletedAssets`）。
   *
   * 以前は増えた方だけを拾っていて、**減った方を捨てていた**。
   * 単発のメニュー実行では画面に出しているのに、
   * 同じ項目をレシピ経由で叩いた時だけ黙る形になっていた。
   * 消えたアセットは履歴の対象外（控えはシーン/Prefab 1ファイルだけ）なので、
   * ここで言わないと**どこにも残らない**。
   */
  deletedAssets: string[];
  /**
   * ★**`Assets` の外**（`ProjectSettings` / `Packages`）で増減したもの（F48）。
   *
   * レシピの中の `run-menu-item` が拾ったものを足し合わせたもの。
   * **`exceededDeclaration` の判定には入らない**（F47-1）。
   * L4の実測の後に `ProjectSettings/` に差分が残っていたのに
   * unibridgeは何も言っていなかった（F44-5）——それを言うための欄
   */
  createdOutside: string[];
  deletedOutside: string[];
  /** 実行で増えたシーンのルート */
  addedSceneRoots: SceneRootRef[];
  /** メニュー実行で**消えた**シーンのルート。増えた方だけ見ない（同上） */
  removedSceneRoots: SceneRootRef[];
  playModeEntered: boolean;
  /**
   * ★**申告より広く書き換えたか。** `declaredWrites` が `scene` なのに
   * `Assets` にものが増えた場合など。D26の実測と申告の突き合わせそのもの
   */
  exceededDeclaration: boolean;
  elapsedMs: number;
};

/** 「このレシピをこのモードで実行したら何が起きたか」の記録（D26 / D10''と同型） */
export type ToolAdapterOutcomeRecord = {
  id: string;
  mode: EditorMode;
  lastAt: string;
  runs: number;
  /** 最後の実行で通ったステップ数 / 全ステップ数 */
  lastCompletedSteps: number;
  lastTotalSteps: number;
  lastFailedStep: number;
  /** 一度でも申告より広く書き換えたか。**一度立ったら下ろさない** */
  everExceededDeclaration: boolean;
  everCreatedAssets: boolean;
  everAddedSceneRoots: boolean;
  everEnteredPlayMode: boolean;
};

// ---------------------------------------------------------------------------
// 環境移行・移行前安全チェック（REQ-398）
// ---------------------------------------------------------------------------

export type SafetyStatus = "safe" | "caution" | "unknown" | "unsafe";
export type SafetyIssueSeverity = "danger" | "unknown" | "warn" | "info";
export type SafetyIssueAction =
  | "git_init"
  | "commit"
  | "create_remote"
  | "push"
  | "stash"
  | "open_git";

export type SafetyIssue = {
  code: string;
  severity: SafetyIssueSeverity;
  action?: SafetyIssueAction;
  params?: Record<string, string | number>;
};

export type SafetyRemoteInfo = {
  name: string;
  fetchUrl: string;
  pushUrl: string;
  isLocalPath: boolean;
};

export type SafetyBranchSyncState =
  | "synced"
  | "ahead"
  | "behind"
  | "diverged"
  | "no_upstream_unpushed"
  | "no_upstream_reachable"
  | "upstream_missing"
  | "upstream_missing_unpushed"
  | "local_remote_only"
  | "unverifiable";

export type SafetyBranchInfo = {
  name: string;
  oid: string;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  syncState: SafetyBranchSyncState;
};

export type SafetyWorkingTree = {
  staged: number;
  unstaged: number;
  untracked: number;
  conflicts: number;
  inProgress: "merge" | "rebase" | "cherry-pick" | "revert" | "bisect" | null;
};

export type SafetyProjectReport = {
  projectId: string;
  name: string;
  path: string;
  status: SafetyStatus;
  gitState: "ok" | "not_git" | "outside_project" | "unborn" | "error";
  gitError?: string;
  rootInfo: {
    root: string | null;
    outsideProject: boolean;
    outerTracksProject: boolean;
    outerIgnoresProject: boolean;
    hasGitignore: boolean;
  };
  remotes: SafetyRemoteInfo[];
  workingTree: SafetyWorkingTree;
  head: {
    detached: boolean;
    branch: string | null;
    detachedCommit: string | null;
    detachedReachable: boolean | null;
  };
  branches: SafetyBranchInfo[];
  stashes: {
    count: number;
    entries: string[];
  };
  hasSubmodules: boolean;
  hasLfs: boolean;
  checkedAgainst: "local_remote_refs";
  lastFetchAt: string | null;
  issues: SafetyIssue[];
};

export type SafetyToolStatus = {
  name: string;
  available: boolean;
  requiredOnLinux: boolean;
};

export type SafetyEnvironmentInfo = {
  platform: string;
  projectsRoot: string;
  nonUnityDirs: {
    names: string[];
    totalCount: number;
  };
  downloads: {
    count: number;
    totalBytes: number;
    truncated: boolean;
  };
  browserProfileExists: boolean;
  activeBlockers: { kind: "job" | "operation" | "task" | "download" | "assistant"; count: number }[];
  tools: SafetyToolStatus[];
};

export type SafetyReport = {
  startedAt: string;
  checkedAt: string;
  summary: {
    total: number;
    safe: number;
    caution: number;
    unknown: number;
    unsafe: number;
  };
  projects: SafetyProjectReport[];
  environment: SafetyEnvironmentInfo;
};

export type SafetyRemoteVerifyBranch = {
  name: string;
  localOid: string;
  expectedRemoteBranch: string | null;
  remoteOid: string | null;
  status:
    | "matched"
    | "matched_other_branch"
    | "ahead_of_remote"
    | "behind_remote"
    | "differs_from_remote"
    | "not_on_remote";
  matchedBranches?: string[];
};

export type SafetyRemoteVerifyResult = {
  projectId: string;
  remote: string;
  remoteUrl: string;
  checkedAt: string;
  remoteHeadCount: number;
  branches: SafetyRemoteVerifyBranch[];
};

export type MigrationSectionId =
  | "vpmRepos"
  | "layouts"
  | "browserSettings"
  | "library"
  | "librarySnapshot"
  | "toolData"
  | "fitReferences";

export type MigrationMergeMode = "merge" | "overwrite";

export type MigrationEnvEntry = {
  key: string;
  origin: "env" | "default";
  kind: "path" | "secret" | "value";
  configured: boolean;
  value?: string;
};

export type MigrationChecklist = {
  gitAccounts: { kind: "github" | "gitea"; baseUrl: string; username: string }[];
  hasEnvGiteaToken: boolean;
  webPush: { configured: boolean; subscriptionCount: number };
  envEntries: MigrationEnvEntry[];
};

export type MigrationSavedLayout = {
  id: string;
  name: string;
  scope: "manage" | "editor";
  savedAt: string;
  savedWidth: number | null;
  grid: unknown;
};

export type MigrationLibraryData = {
  user?: { items: Record<string, { tags?: string[]; memo?: string }> };
  boothMeta?: Record<string, unknown>;
  links?: { files: Record<string, { itemId: number | null; downloadableId: number; at: number }> };
  installs?: Record<string, Record<string, { at: number; source: "import" | "scan" }>>;
};

export type MigrationBundleV1 = {
  schemaVersion: 1;
  exportedAt: string;
  sourcePlatform: string;
  vpmRepos?: { name?: string; url: string }[];
  vpmLocalOnlyWarnings?: { name: string; pathHint: string }[];
  layouts?: MigrationSavedLayout[];
  browserSettings?: { autoExtractZip: boolean };
  library?: MigrationLibraryData;
  librarySnapshot?: { at: number; items: unknown[] };
  toolData?: { relPath: string; encoding: "utf8" | "base64"; content: string }[];
  fitReferences?: { projectId: string; name: string; data: unknown }[];
  checklist: MigrationChecklist;
};

export type MigrationInventorySection = {
  id: MigrationSectionId;
  count: number;
  bytes: number;
  available: boolean;
};

export type MigrationInventory = {
  platform: string;
  vrcgetAvailable: boolean;
  sections: MigrationInventorySection[];
  excludedDirs: string[];
  checklist: MigrationChecklist;
};

export type MigrationPreviewSection = {
  id: MigrationSectionId;
  includedInBundle: boolean;
  selected: boolean;
  addCount: number;
  overwriteCount: number;
  skipCount: number;
  conflictItems: string[];
  warnings: { code: string; params?: Record<string, string | number> }[];
};

export type MigrationPreview = {
  bundleSchemaVersion: number;
  exportedAt: string;
  sourcePlatform: string;
  targetPlatform: string;
  vrcgetAvailable: boolean;
  mode: MigrationMergeMode;
  sections: MigrationPreviewSection[];
  environmentWarnings: { code: string; params?: Record<string, string | number> }[];
  checklist: MigrationChecklist;
};

export type MigrationApplySectionResult = {
  id: MigrationSectionId;
  status: "applied" | "partial" | "skipped" | "failed" | "uncertain";
  added: number;
  updated: number;
  skipped: number;
  failed: number;
  warnings: { code: string; params?: Record<string, string | number> }[];
  errors: string[];
};

export type MigrationApplyResult = {
  ok: boolean;
  mode: MigrationMergeMode;
  backupDir: string;
  appliedAt: string;
  sections: MigrationApplySectionResult[];
  checklist: MigrationChecklist;
};
