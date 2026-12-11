/**
 * backend（packages/backend）のレスポンス型。
 * **新しい型は `packages/shared` に置く**（両側が同じ形だと思っているものは
 * 二重に定義しない）。このファイルに残っているのは、共有パッケージを作る前に
 * 書かれた既存の型で、必要になったときに移す。
 */

import type {
  ComponentRemovalFailureCode,
  NoneReference,
  PreviewFocusResult,
  ReferenceKind,
} from "@unibridge/shared";

/** `GET /api/projects` の projects[] / `GET /api/projects/current` の current */
export type Project = {
  /** ディレクトリ名（URLセーフなスラッグとして使われる） */
  id: string;
  name: string;
  /** ホスト上の絶対パス */
  path: string;
  hasGit: boolean;
  /** origin の remote URL（gitリポジトリかつoriginがある場合のみ） */
  remoteUrl?: string;
  /** Assets/ の最終更新日時（ISO 8601） */
  lastModified: string;
  /**
   * `Assets/Editor/UnibridgeTools.cs` が配布元と同じ中身で置かれているか。
   * 配置はプロジェクトを選んだ時点でbackendが行うので、false は
   * 「まだ選んでいない」か「配置に失敗した」のどちらか
   */
  toolsReady: boolean;
  /** `Assets/Editor/UnibridgeUpload.cs` が同様に揃っているか（アップロードに必要） */
  uploadToolsReady: boolean;
};

/** `GET /api/projects` */
export type ProjectListResponse = {
  currentId: string | null;
  count: number;
  projects: Project[];
};

/** `GET /api/projects/current` */
export type CurrentProjectResponse = {
  current: Project | null;
  message?: string;
};

/** `PUT /api/projects/current` */
export type SetCurrentProjectResponse = {
  current: Project;
};

/** `GET /api/files` の entries[] */
export type FileEntry = {
  name: string;
  type: "directory" | "file";
  /** プロジェクトルートからの相対パス（Unixスラッシュ） */
  path: string;
  ext: string | null;
  size: number | null;
  lastModified: string;
};

/** `GET /api/files` */
export type FileListResponse = {
  path: string;
  entries: FileEntry[];
};

/** `GET /api/vpm/status` の packages[] */
/**
 * Packages/<id>/ の実体の状態。
 * vpm-manifest.json だけを見ると空フォルダでも「入っている」ように見えるため、
 * backendがディスク側と突き合わせた結果が入る
 */
export type VpmPackageHealth =
  | "ok"
  | "folder-missing"
  | "folder-empty"
  | "no-package-json"
  | "version-mismatch"
  /** どのリポジトリにも見つからず、最新版と比較できない（リポジトリ未登録） */
  | "no-registry";

export type VpmPackage = {
  id: string;
  displayName: string;
  installedVersion: string | null;
  latestVersion: string;
  updateAvailable: boolean;
  installed: boolean;
  health: VpmPackageHealth;
  /** health が "ok" でないときの説明 */
  healthDetail?: string;
  /** frontendが訳すためのコード（`healthDetail` はその落ちどころ） */
  healthCode?: string;
  healthParams?: Record<string, string | number>;
};

/** パッケージまわりの問題1件（一覧の上にまとめて出す） */
export type VpmProblem = {
  id: string;
  health: VpmPackageHealth | "stray-folder";
  /** 訳せなかった時に出す本文（backendの英語） */
  message: string;
  /** frontendが訳すためのコード */
  code?: string;
  params?: Record<string, string | number>;
};

/**
 * `GET /api/vpm/status`
 *
 * **vrc-getが無い時は数字が返らない。** 「0件」と「分からない」は別物なので、
 * backendは `vrcgetMissing` だけを返す（HTTP比較のフォールバックは廃止した）。
 * 画面はこれを見て、一覧ではなく導入の案内を出す
 */
export type VpmStatusResponse =
  | {
      vrcgetMissing?: false;
      engine: "vrc-get";
      installed: number;
      updatable: number;
      /** 最新版と比較できなかったパッケージID（古いbackendからは返らない） */
      unresolved?: string[];
      packages: VpmPackage[];
      /** 古いbackendからは返らないので省略可 */
      problems?: VpmProblem[];
      error?: string;
    }
  | {
      vrcgetMissing: true;
      engine: "none";
      /** 導入の案内（backendの文面をそのまま出せる） */
      hint?: string;
    };

/**
 * そのリポジトリがどこに登録されているか。
 *
 * 登録先はvrc-get側（ALCOM／VCCと共有のsettings.json）だけ。
 * かつてあった `unibridge-only`（自前ファイルにしか無いもの）は、
 * 登録できても解決に使われないため廃止した。
 */
export type VpmRegistrySource = "builtin" | "vrc-get";

/** `GET /api/vpm/registries` の registries[] */
export type VpmRegistry = {
  name: string;
  url: string;
  builtin: boolean;
  /** ALCOM/VCCがローカルにキャッシュしたレジストリJSONのパス */
  localPath?: string;
  source: VpmRegistrySource;
};

/** `GET /api/vpm/registries` */
export type VpmRegistriesResponse = {
  registries: VpmRegistry[];
  /** false なら、リポジトリの追加も更新可否の判定もできない（導入を促す） */
  vrcgetAvailable: boolean;
};

// ---------------------------------------------------------------------------
// カタログ（`GET /api/vpm/catalog`）
//
// 登録済みリポジトリの中にある「入れられるもの」。
// **更新可否はここには無い。** 版を比べているのは vrc-get（`/status`）だけで、
// カタログはリポジトリJSONを読んでいるだけなので、ここで比べたら別物の数字になる
// ---------------------------------------------------------------------------

export type VpmCatalogPackage = {
  id: string;
  displayName: string;
  description?: string;
  /** 入れることになる版（安定版の最新）。入れられない時は null */
  version: string | null;
  unity?: string;
  registryUrl: string;
  registryName: string;
  installed: boolean;
  installedVersion?: string;
  /** false になるのはプレリリース版しか無い時（理由は reason に入る） */
  installable: boolean;
  reason?: string;
  /** 画面が訳すための印 */
  reasonCode?: "prerelease_only";
};

/** カタログの材料になったリポジトリ1件の状態 */
export type VpmCatalogRegistry = {
  url: string;
  name: string;
  source: VpmRegistrySource;
  /** **読めなかったら null。** 0件と混ぜない */
  packageCount: number | null;
  from: "cache" | "network";
  error?: string;
  /** 画面が訳すための印（"fetch_failed" = つながらない） */
  errorCode?: "fetch_failed";
};

export type VpmCatalogResponse =
  | {
      vrcgetMissing?: false;
      packages: VpmCatalogPackage[];
      registries: VpmCatalogRegistry[];
    }
  | { vrcgetMissing: true; hint?: string };

/** `GET /api/vpm/tools` と `POST /api/vpm/tools/recheck` */
export type VpmToolsResponse = {
  vrcget: { available: boolean; description: string };
};

// ---------------------------------------------------------------------------
// 設定（`GET /api/settings`）
//
// **どれも読み取り専用。** 値だけでなく「どこで決まっているか」（`.env`で
// 明示されたのか既定値なのか）を持つ。出どころが分からないと、画面に出ている
// のに変えられない表示にしかならない
// ---------------------------------------------------------------------------

export type SettingsItem = {
  key: string;
  label: string;
  value: string;
  /** `env` = `.env`かシェルで明示されている / `default` = backendの既定値 */
  origin: "env" | "default";
  /** その場所が実在するか（書いてあっても無いことがある） */
  exists?: boolean;
  note?: string;
};

export type SettingsResponse = {
  envFile: { path: string; exists: boolean };
  projects: SettingsItem[];
  storage: SettingsItem[];
  unityDaemon: {
    enabled: boolean;
    idleMs: number;
    origin: "env" | "default";
  };
  tools: {
    vrcget: { available: boolean; path: string | null; version: string | null };
    /** ALCOM/VCCと共有する設定ファイル。リポジトリの登録先 */
    vccSettings: { path: string | null; exists: boolean };
  };
};

/** `GET /api/git/local/status` の files[] */
export type GitChangedFile = {
  path: string;
  originalPath?: string;
  status:
    | "modified"
    | "added"
    | "deleted"
    | "renamed"
    | "untracked"
    | "staged"
    | "conflict"
    | "other";
  staged: boolean;
  unstaged: boolean;
};

/** `GET /api/git/local/status` */
export type GitStatusResponse = {
  /**
   * プロジェクトが選択されているか。
   * **未選択と「Gitリポジトリでない」は別の状態。** 混ぜると、何も選んでいない
   * だけの時に「Gitリポジトリを作る」を押せてしまう
   */
  projectOpen?: boolean;
  /** git管理下でなければ false（古いbackendからは返らないので省略可） */
  isRepo?: boolean;
  branch: string | null;
  remotes: { name: string; url: string }[];
  files: GitChangedFile[];
  /** リポジトリのルート（作業ツリーの最上位） */
  root?: string | null;
  /** そのルートがプロジェクトの外にある（外側のリポジトリを見ている） */
  rootOutsideProject?: boolean;
  /**
   * `rootOutsideProject: true` の時だけ意味がある。
   * **外側のリポジトリがこのプロジェクトのファイルをすでに追跡しているか。**
   * 追跡されているなら、ここでリポジトリを作ると二重管理になるので作らせない
   * （backendの `outerRepoTracksProject` に実測の根拠がある）
   */
  outerTracksProject?: boolean;
  /**
   * `rootOutsideProject: true` の時だけ意味がある。
   * 外側のリポジトリがこのプロジェクトを**無視する設定になっているか**。
   * 無視されているなら、ここにリポジトリを作っても外側には何も起きない
   */
  outerIgnoresProject?: boolean;
  /** `isRepo: false` の時だけ意味がある。プロジェクト直下に `.gitignore` があるか */
  hasGitignore?: boolean;
};

/** `POST /api/git/local/init` */
export type GitInitResponse = {
  branch: string;
  /** `.gitignore` を作ったのか、すでにあったので触っていないのか */
  gitignore: "created" | "kept";
};

/** `GET /api/git/local/branches` の branches[] */
export type GitBranch = {
  name: string;
  current: boolean;
  remote: boolean;
  upstream?: string;
};

/** `GET /api/git/local/branches` */
export type GitBranchesResponse = {
  branches: GitBranch[];
};

/** `GET /api/scenes` の scenes[] */
export type SceneEntry = {
  assetPath: string;
  name: string;
  lastModified: string;
  size: number;
};

/** `GET /api/scenes` */
export type ScenesResponse = {
  projectPath: string;
  count: number;
  scenes: SceneEntry[];
};

/** `POST /api/jobs` */
export type SubmitJobResponse = {
  id: string;
  name: string;
  status: "queued";
};

/** `GET /api/preview/meta` */
export type PreviewMetaResponse = {
  available: boolean;
  lastModified?: string;
  unityRunning: boolean;
};

/**
 * プレビューの視点（軌道カメラ）。注視点・方位角・仰角・距離。
 * **持っているのはfrontend**で、描くたびにUnityへ渡す（`lib/previewCamera.ts`）。
 */
export type PreviewPose = {
  targetX: number;
  targetY: number;
  targetZ: number;
  yaw: number;
  pitch: number;
  distance: number;
  /** 平行投影（Unity の Scene ビューの Iso）。省略は透視 */
  ortho?: boolean;
};

/** ストリームで受け取った1枚 */
export type PreviewFrame = {
  /** `URL.createObjectURL` で作ったURL。**使い終わったら必ず revoke する** */
  url: string;
  bytes: number;
  /** 視点を渡さずに頼んだ時（1枚目）だけ、Unityが自動フレーミングした視点を返す */
  pose: PreviewPose | null;
  /** 寄せるよう頼んだ時だけ返る。**`ok` 以外でも絵は返っている**（F21-4） */
  focus: PreviewFocusResult | null;
};

/** `POST /api/projects/current/open` */
export type OpenProjectResponse = {
  /** 常駐の起動と初回プレビューを兼ねた撮影ジョブ。進捗はSSEで追える */
  jobId: string;
  current: Project;
};

/** `GET /api/unity/status` */
export type UnityStatusResponse = {
  state: "stopped" | "starting" | "stopping" | "running";
  /** running のときだけ。どのプロジェクトの常駐が生きているか */
  projectName?: string;
  /**
   * running のときだけ。どちらのモードで常駐しているか（L3）。
   * **GUIは「ツールが勝手に動く環境」**なので、隠さず出す（F28-8）
   */
  mode?: "batch" | "gui";
  /** 次に起動するときのモード（画面から一時的に切り替えるとここが変わる） */
  wantedMode?: "batch" | "gui";
  /** 常駐の Unity のプロセス番号（running のときだけ）。変わったら常駐が入れ替わった */
  daemonPid?: number;
  /** `.env` で決まっているモード（切り替えの戻り先） */
  configuredMode?: "batch" | "gui";
  /**
   * ツールの確認ダイアログ（モーダル）が開いていて、Unityがその中で止まっているか。
   * この間は窓の一覧・撮影・押すことだけができる
   */
  inModal?: boolean;
  /** 横取りした DisplayDialog が開いていれば、その題・文・ボタン（無ければ null） */
  dialog?: { title: string; message: string; buttons: string[] } | null;
  /** 未保存の変更を抱えているシーンの名前（カンマ区切り）。常駐が終わると捨てられる */
  dirtyScenes?: string | null;
  /** 同じくパス。一度もファイルに保存していないシーンは入らない */
  dirtyScenePaths?: string[];
  /** Play の状態。"unknown" は Play に入る読み込み直しの最中など、常駐が答えられないとき */
  playState?: "edit" | "entering" | "playing" | "exiting" | "unknown";
  /** 一時停止中か */
  paused?: boolean;
  /** プロジェクトの今のビルド対象（Unity の BuildTarget の名前。常駐が居なければ null） */
  activeBuildTarget?: string | null;
  /** 常駐とは別に起動した Unity が何をしているか（アップロード・取り込みなど）。動いていなければ null */
  activity?: UnityActivity | null;
  /** 人が頼んだ裏の仕事（取り込み・ダウンロード・展開など）の、走っている・待っている数 */
  background?: number;
  /** 立てておける Unity の数を超えたので、この Unity を閉じる予定（closing。at は閉じる時刻）・閉じた（closed） */
  limitNotice?: { state: "closing" | "closed"; at: number } | null;
};

/** 常駐とは別に起動した Unity の用事。この間は窓が使えないが、エラーではなく状態として見せる */
export type UnityActivity = "upload" | "check" | "fix" | "vrchat" | "import" | "other";

/**
 * `GET /api/unity/gui-writes`
 *
 * GUI常駐で起こす直前の `git status` と、今の `git status` の差（F28-8）。
 *
 * ★**「ツールが書いた分」ではない。** ユーザー自身がunibridgeから行った編集も
 *   混ざる。分かるのは「GUIにしてから増えた」ことだけ
 */
export type GuiWriteReport = {
  state: "watching" | "not_gui" | "not_git" | "other_project" | "error";
  /** 控えを取った時刻（ISO）。`watching` のときだけ */
  since?: string;
  added: GitChangedFile[];
  /**
   * 控えの時点で既に差分だった件数。
   * **この分は、さらに書き換えられても状態が変わらなければ出てこない**
   */
  preexisting: number;
};

/** `GET /api/hierarchy` の各GameObjectノード */
export type GameObjectNode = {
  id: string;
  name: string;
  active: boolean;
  components: string[];
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
  children: GameObjectNode[];
};

/**
 * `GET /api/hierarchy` の `removedGameObjects[]`。
 *
 * **ツリーには出てこないもの**——Prefabインスタンスから削除された結果
 * `m_RemovedGameObjects` オーバーライドになっているGameObject。
 * 実体はPrefabアセット側に残っていて、消えているのは「ここでは出さない」という
 * 指定だけなので、**1件だけ戻せる**（履歴の巻き戻しと違って後の変更を巻き込まない）。
 */
export type RemovedGameObjectEntry = {
  /** 戻す先のPrefabインスタンスのルート（ツリーのidと同じ形式） */
  instanceId: string;
  instanceName: string;
  /** Prefabアセット側の実体のid。**戻すときの鍵**（名前や並び順では指さない） */
  assetId: string;
  name: string;
  /** インスタンス側の元の親。表示用のパス（識別子ではない） */
  parentPath: string;
  /** 実体が残っているPrefabアセットのパス */
  sourcePrefabPath: string;
  /**
   * ここ（シーン・開いている Prefab）から戻せるか。入れ子の内側の記録は外側の Prefab のファイルに
   * 書かれていて、そこを開かないと戻せない。古い常駐には無い（戻せるとみなす）
   */
  revertable?: boolean;
  /** 記録が書かれている Prefab のファイル（revertable が false のとき、開く先） */
  holderPrefabPath?: string;
};

/**
 * `GET /api/hierarchy` の `removedComponents[]`。
 *
 * Prefabインスタンスから削除された**コンポーネント**（`m_RemovedComponents`）。
 * GameObject版と違い、**付いていたGameObjectはツリーにちゃんと居る**
 * （無いのはInspectorに並ぶはずのコンポーネントだけ）。
 */
export type RemovedComponentEntry = {
  instanceId: string;
  instanceName: string;
  /** Prefabアセット側の実体（コンポーネント）のid。**戻すときの鍵** */
  assetId: string;
  /** コンポーネントの型名 */
  typeName: string;
  /** 付いていたGameObjectのツリーのid（戻したあとに選ぶ先） */
  gameObjectId: string;
  /** 同・表示用のパス */
  gameObjectPath: string;
  sourcePrefabPath: string;
  /**
   * ここ（シーン・開いている Prefab）から戻せるか。入れ子の内側の記録は外側の Prefab のファイルに
   * 書かれていて、そこを開かないと戻せない。古い常駐には無い（戻せるとみなす）
   */
  revertable?: boolean;
  /** 記録が書かれている Prefab のファイル（revertable が false のとき、開く先） */
  holderPrefabPath?: string;
};

/** `GET /api/hierarchy` */
export type HierarchyResponse = {
  scenePath: string;
  prefabPath: string;
  roots: GameObjectNode[];
  /** ツリーに出てこない「隠しているGameObject」（古いダンプでは空配列） */
  removedGameObjects: RemovedGameObjectEntry[];
  /** 「隠しているコンポーネント」（同上） */
  removedComponents: RemovedComponentEntry[];
  /** 重ねて開いているシーン（Additive。アクティブなシーンのほか） */
  extraScenes?: { path: string; name: string; dirty: boolean; roots: GameObjectNode[] }[];
};

/** 重ねて開いているシーン（Hierarchy の見出し）。firstRootId はそのシーンの先頭の物（無ければ空） */
export type ExtraScene = { path: string; name: string; dirty: boolean; firstRootId: string };

/** `GET /api/prefabs` の prefabs[] */
export type PrefabEntry = {
  assetPath: string;
  name: string;
  lastModified: string;
  size: number;
};

/** `GET /api/prefabs` */
export type PrefabsResponse = {
  projectPath: string;
  count: number;
  prefabs: PrefabEntry[];
};

/** `GET /api/inspector` の各コンポーネントのプロパティ */
export type PropertyEntry = {
  name: string;
  /**
   * 人間が読むための表示用の値（Vector3は`(1.000, 2.000, 3.000)`のように丸めてある）。
   * **編集の初期値にこれを使ってはいけない。** `editValue`を使うこと
   */
  value: string;
  path: string;
  type: string;
  editable: boolean;
  /**
   * 編集用のフル精度な値。複合型はカンマ区切り（Vector3なら`0,1.2,0`、
   * Quaternionは**オイラー角**、Enumは`options`の添字、
   * ObjectReferenceは`GUID:localFileId`／現在値がnullなら空文字）。
   * 古いダンプJSONには存在しないため省略可能にしてある
   */
  editValue?: string;
  /** Enumの選択肢（表示名）。Enum以外では空配列 */
  options?: string[];
  /**
   * ObjectReferenceの参照先の型名（`Material`・`Mesh`等）。
   * `InspectorResponse.assetCandidates` をこれで引いて差し替え候補を出す。
   * 編集できない参照（シーン内オブジェクトへの参照）では空文字
   */
  objectType?: string;
  /**
   * 参照先がどちら側にあるか（D16）。`"asset"`はダンプ同梱の候補から選び、
   * `"scene"`はHierarchyツリーから選ぶ。参照でなければ空文字。
   * 古いダンプJSONには存在しないため省略可能にしてある
   */
  refKind?: ReferenceKind;
  /**
   * 配列プロパティ**本体**か（要素ではなく親行のほう）。この行に「+」を出す。
   * `editable`とは別（配列そのものに値は書けない）
   */
  isArray?: boolean;
  /**
   * 配列の要素数・うち変更されている数・出せなかった数。
   * **文言ではなく数で受け取る**（Unity側もbackendも日本語を持たない）。
   * 表示は `arrayLabel()` が組み立てる
   */
  arraySize?: number;
  arrayChangedCount?: number;
  arrayNotShown?: number;
  /**
   * 入れ子の深さ。0はコンポーネント直下。**字下げをnameに埋め込まず、
   * 階層はデータとして持つ**（リスト要素の中の構造体を出すために必要。F16-1）
   */
  depth?: number;
  /**
   * 配列要素の場合、その配列プロパティのpath。トップレベルのプロパティでは空文字。
   * Inspectorはこれを見て配列要素を親行の下に畳んで表示する。
   * 古いダンプJSONには存在しないため省略可能にしてある。
   */
  arrayOwnerPath?: string;
  /**
   * このシーン/Prefabで**変更されている**か（Unity側の`prefabOverride`）。
   * Unity本体のInspectorが太字＋青帯で出しているのと同じ判定。
   *
   * 以前は「値が型のゼロ値と違うか」を「既定値以外」と称して出していたが、
   * 参照は割り当てられていれば必ず非ゼロなので、触っていないマテリアルまで
   * 「既定値以外」になっていた（2026-08-02にユーザーの指摘で発覚）。
   * `ComponentDetail.isPrefabInstance` が false のときは常に false
   */
  changed?: boolean;
};

/** `GET /api/inspector` の各コンポーネント */
export type ComponentDetail = {
  type: string;
  /**
   * `"Namespace.Type, AssemblyName"`（D24）。**編集や取り外しのときに添字と
   * 一緒に必ず送り返す。** componentIndex は誰も何もしていなくてもずれるので、
   * 添字だけで送るとUnityは別のコンポーネントに黙って書き込む。
   * 古いダンプJSONには存在しないため省略可能にしてある
   */
  typeId?: string;
  /** 取り外せるか（Transform等はfalse）。「取り外す」を出すかの判断に使う */
  removable?: boolean;
  properties: PropertyEntry[];
  /**
   * Prefabインスタンスのコンポーネントか。falseなら`changed`は常にfalseなので、
   * 「変更ありのみ」の絞り込み自体を出さない（押しても必ず0件になるため）
   */
  isPrefabInstance?: boolean;
  /** Unity の Inspector がこれを描くエディターの型（`UnityEditor.GenericInspector` なら既定の並び） */
  editor?: string;
  /** 既定の並びで、どの欄も自前で描ける（Unity が判定する。`OwnComponentBody`） */
  ownable?: boolean;
  /** 上の部分だけを取ったので中身（properties）を省いた */
  propertiesOmitted?: boolean;
};

/** 参照の差し替え候補1件 */
/**
 * 配列要素の増減（D15）。`type`にこれを入れて`path`は配列プロパティ、
 * `value`は位置（Insertは空なら末尾）。**通常の値の編集と同じ経路**を通る。
 */
export const ARRAY_INSERT = "ArrayInsert";
export const ARRAY_DELETE = "ArrayDelete";

/**
 * 参照を外すときに送る値（D16）。**空文字は使わない**——
 * 空文字を「外す」の意味にすると、値の組み立てを間違えた経路が黙って参照を
 * 消していき、外したのかバグなのかを後から区別できない。
 *
 * Unity側（`ResolveReference`）と揃っている文字列。片方だけ変えないこと。
 */
export const NONE_REFERENCE: NoneReference = "(None)";

/** 参照の差し替え候補1件 */
export type AssetCandidate = {
  /** 編集値そのもの（`GUID:localFileId`） */
  value: string;
  /** 画面に出す名前。サブアセットは`Plum.fbx › Body`の形 */
  label: string;
  assetPath: string;
  isSubAsset: boolean;
};

/** 参照先の型ごとの差し替え候補 */
export type AssetCandidateGroup = {
  typeName: string;
  entries: AssetCandidate[];
  /** 上限で列挙しきれなかった件数。0以外なら画面に出す（静かに切り捨てない） */
  notListed: number;
};

/** `GET /api/inspector` */
export type InspectorResponse = {
  id: string;
  name: string;
  /**
   * GameObject自身の欄（有効/無効・名前）。編集は componentIndex = -1 で送る。
   * `components` に混ぜていないのは、混ぜると既存の添字が全部ずれるため。
   * 古いダンプJSONには無い
   */
  gameObject?: ComponentDetail;
  components: ComponentDetail[];
  /**
   * このGameObjectに出てきた参照型についての差し替え候補。
   * 別APIではなくダンプに同梱されている（ドロップダウンを開いた瞬間に選択肢が揃う）。
   * 古いダンプJSONには存在しないため省略可能にしてある
   */
  assetCandidates?: AssetCandidateGroup[];
  /** 上の部分（GameObject の欄と Transform）だけを取ったもの。Properties パネルは全部を取り直す */
  headerOnly?: boolean;
};

/** `POST /api/jobs` の apply-edit ジョブの edits[] */
export type PropertyEdit = {
  componentIndex: number;
  /**
   * その添字にあるはずの型（`ComponentDetail.typeId`をそのまま送り返す）。**必須**（D24）。
   * backendのzodも必須にしてあるので、**省略すると400になる**
   */
  expectedTypeId: string;
  path: string;
  type: string;
  value: string;
};

/**
 * 削除したときに実際に何が起きたのか。
 *
 * **これを画面に出さないと嘘になる。** シーンのGameObjectはPrefabインスタンスの
 * 一部でありうるので、同じ「削除」でも意味が3通りに分かれる。
 */
export type RemovalKind =
  /** Prefabインスタンスの一部ではない。実体が消えた */
  | "plain"
  /** 自分で追加したもの。追加のオーバーライドごと消えた（＝追加の取り消し） */
  | "added-override-removed"
  /** Prefab由来。**アセットには残っており**、ここで出さないという指定が増えただけ */
  | "removed-override";

/**
 * `GET /api/structural-edit/result` — 構造的な変更（追加・削除）の結果。
 *
 * **操作の結果としてidを返すのがこのAPIの存在理由。** 値の編集と違い、
 * 構造的な変更は操作そのものが識別子を変える。追加されたGameObjectは操作前には
 * 存在せず指しようがないし、削除した対象は操作後にもう存在しない。
 * 取り直したHierarchyの中からこのidでノードを探して選択する
 * （追加なら `newId`、削除なら `parentId`）。
 */
export type StructuralEditResult = {
  ok: boolean;
  op:
    | "gameobject-op"
    | "add-prefab"
    | "delete-gameobject"
    | "revert-removed-gameobject"
    | "revert-removed-component";
  /** 追加のみ。シーンモードはGlobalObjectId、Prefabモードはヒエラルキーパス */
  newId: string;
  /** GameObject の操作（gameobject-op）で、作った・複製した・動かした物 */
  newIds?: string[];
  /** 追加のみ。同名の兄弟がいた場合は一意化されているので、指定した名前と違うことがある */
  newName: string;
  /** 追加では追加先。削除では**削除後に選択する先** */
  parentId: string;
  addedPrefabPath: string;
  scenePath: string;
  prefabPath: string;
  /** 削除のみ */
  deletedName: string;
  /** 削除のみ */
  removalKind: RemovalKind | "";
  /** 削除のみ。removalKindが removed-override のとき、実体が残っているPrefab */
  sourcePrefabPath: string;
  /**
   * 削除のみ。削除したGameObjectに親がいたか。
   * **シーンのルート直下を消したときはfalseで、このとき `parentId` は空**
   * （Prefabモードのルートを表す""と紛らわしいので明示的に持っている）。
   * falseなら選択できる先が無いので選択を解除する
   */
  hadParent: boolean;

  /** 戻すのみ。戻したGameObjectの名前 */
  restoredName: string;
  /** 戻すのみ。指定した対象（Prefabアセット側の実体のid） */
  assetId: string;
  /** 戻すのみ。戻した先のPrefabインスタンス */
  instanceId: string;
  /**
   * 戻すのみ。戻ったGameObjectをツリーの中で見つけられたか。
   * **falseでも戻す操作自体は成功している**（選択できなかっただけ）
   */
  restoredFound: boolean;
  /** コンポーネントを戻したときのみ。戻した先のGameObjectの名前 */
  restoredOnName: string;

  // --- コンポーネントの追加・取り外し（L1）のみ ---
  /** 対象コンポーネントの型ID（`"Ns.Type, Asm"`） */
  componentTypeId?: string;
  /** 画面に出す名前（型の単純名） */
  componentLabel?: string;
  /**
   * 追加のみ。Inspectorで開く添字。**末尾とは限らない**——
   * `[RequireComponent]` で複数生えることがあるので、Unityが実体を
   * `Array.IndexOf` で探して返す。取れなければ -1
   */
  newComponentIndex?: number;
  /**
   * 追加のみ。`[RequireComponent]` で一緒に生えたものの名前。
   * **頼んでいないものが増えたら必ず出す**
   */
  alsoAdded?: string[];
  /**
   * 追加のみ。`Reset()` を呼べたか。
   *
   * **trueでも「既定値が入った」を意味しない。** 拡張によっては
   * 「Inspectorから足されたときだけ初期化する」と決めており、
   * プログラムから足した場合は既定値を入れない（findings F15-4）
   */
  resetInvoked?: boolean;
  /**
   * 取り外しのみ。断られた理由のコード。空なら成功。
   * **`ok=false` でもジョブは成功している**（落ちたのか断られたのかを区別するため）
   */
  failureCode?: ComponentRemovalFailureCode | "";
  /** `required_by` のとき、依存している側の名前 */
  failureBy?: string[];
  /** Unityが実際に出した文言（理由を型に落とせなかった場合の手がかり） */
  failureMessage?: string;
};

// ---------------------------------------------------------------------------
// VRChatアバターのアップロード（Phase 3）
//
// backend側の型は packages/backend/src/unity/upload.ts の UploadResult。
// 実体はUnityが書いた結果JSONで、仕様は
// dev/done/phase3-vrchat-upload-impl/tasks.md の「結果JSON」にある。
// ---------------------------------------------------------------------------

/** `GET /api/upload/result/:phase` の phase */
export type UploadPhase = "prepare" | "execute" | "delete-record" | "check";

/** Unityの -buildTarget。VRChatが受け付けるのはこの3つだけ（PC・Quest・iOS） */
export type UploadBuildTarget = "Win64" | "Android" | "iOS";

/**
 * `POST /api/upload/execute` の1プラットフォーム分の結果。
 *
 * `result` が null なのは2通りあり、**区別できない**（どちらも結果JSONが無い）:
 *   - 前のプラットフォームが失敗して、このターゲットは実行されなかった
 *   - 実行したがUnityが結果を書く前に死んだ
 * 前者は「自分より前に失敗したターゲットがあるか」で判別できるので、
 * 表示側（UploadPanel）がその文脈から出し分ける。
 */
export type UploadTargetOutcome = {
  buildTarget: UploadBuildTarget;
  result: UploadResult | null;
};

/** 上書き対象のリモートアバター（`mode === "overwrite"` のときだけ意味を持つ） */
export type UploadRemoteAvatar = {
  id: string;
  name: string;
  description: string;
  releaseStatus: string;
  version: number;
  /** UTC（末尾Z付き）。Unity側で Kind を明示してから渡している */
  updatedAt: string;
  thumbnailImageUrl: string;
  authorId: string;
  authorName: string;
  ownedByCurrentUser: boolean;
};

/**
 * `GET /api/upload/result/:phase`。
 *
 * **成功・失敗にかかわらず必ず1つ書かれる**（起動時に古いものは消される）。
 * 404は「まだ実行していない」か「結果を書く前にUnityが死んだ」。
 */
export type UploadResult = {
  phase: string;
  ok: boolean;
  /** 失敗時のみ。UIの出し分けはこれで行う（UploadErrorNotice） */
  errorCode: string;
  /** 日本語のメッセージ。そのまま表示できる */
  error: string;

  scenePath: string;
  /** 自動選択でも必ず埋まる。executeにそのまま渡せる */
  targetId: string;
  targetName: string;
  /** ambiguous_target のときだけ候補名が入る */
  candidates: string[];

  buildTarget: string;
  platform: string;

  loggedIn: boolean;
  userDisplayName: string;
  canPublishAvatars: boolean;

  mode: "create" | "overwrite" | string;
  /** "avatar" か "world"（シーンに VRCSceneDescriptor があり、アバターが無ければワールド。古い Unity 側では無い） */
  contentKind?: "avatar" | "world" | string;
  /** createのprepareでは空。executeでは採番したid */
  blueprintId: string;
  /** VRChat SDKの著作権同意文（原文）。**全文をユーザーに見せる** */
  agreementText: string;
  remote: UploadRemoteAvatar;

  uploaded: boolean;
  avatarUrl: string;
  /** VRChat上の名前（targetName はシーン上の GameObject 名） */
  avatarName?: string;
  version: number;
  bundleBytes: number;
  blueprintIdSaved: boolean;
  /** 空でなければbackendが DeleteAvatarRecord で消す（frontendは触らない） */
  orphanRecordId: string;

  recordMs: number;
  agreeMs: number;
  buildMs: number;
  uploadMs: number;
  totalMs: number;

  /**
   * **Unityは書かない。backendがUnityのログから拾って足す欄**（タスク4）。
   *
   * VRChat SDKはバリデーション失敗の理由を例外に載せないため、`error` は
   * 「Avatar validation failed」としか言わない。実際の理由（肩の高さ等）は
   * Unityのログにしか出ないので、失敗時だけbackendが拾って添える
   */
  logIssues?: string[];
  /** ビルドで焼いたアバターの点検（backend がアップロードのログから拾う） */
  audit?: { issues: { kind: string; severity: string; message: string }[]; parameterBits?: number; menuItems?: number; missingBindings?: number };

  /** SDKの検査で見つかった、ビルドを止める問題（fixable は Auto Fix で直せるか） */
  validationIssues?: { text: string; fixable: boolean }[];
  /** 自動で直した結果のときだけ。実際に直した問題の文面 */
  fixedIssues?: string[];
  /** 情報だけ更新したとき: 名前などを送ったか / サムネイルを送ったか */
  infoUpdated?: boolean;
  imageUpdated?: boolean;
  /** SDK の Validations 欄と同じ一覧と、パフォーマンスランクの内訳（検査・自動で直した結果） */
  report?: UploadCheckReport;
};

export type UploadCheckItem = {
  level: "error" | "warning" | "info" | "link";
  text: string;
  /** level が link のときの URL */
  url: string;
  fixable: boolean;
};

/** パフォーマンスランクの1項目。rating は Excellent / Good / Medium / Poor / VeryPoor / None */
export type UploadPerfStat = { category: string; rating: string; text: string };

export type UploadCheckReport = {
  ran: boolean;
  /** Quest などモバイル向けの基準で測ったか */
  mobile: boolean;
  overallRating: string;
  items: UploadCheckItem[];
  stats: UploadPerfStat[];
};

/** `POST /api/upload/execute` の info（アバターの表示情報） */
export type UploadInfo = {
  name?: string;
  description?: string;
  tags?: string[];
  releaseStatus?: "private" | "public";
  /** 省略時はbackendが直近のプレビュー撮影の画像を使う */
  thumbnailPath?: string;
  /**
   * **上書きでサムネイルを送らない**（現在の画像をそのまま残す）。
   *
   * 上書きは「情報 → サムネイル → バンドル」の順に送り、サムネイルは
   * 指定が空でも backend が直近のプレビュー画像で埋めていたため、
   * **固定の画像を指定して2回上書きするとVRChatが同じ画像の再送を拒否し**
   * （`upload_failed` / `This file was already uploaded`）、
   * アバター本体が更新されないまま情報だけ反映される部分適用になっていた。
   *
   * **新規作成では使えない**（Unity側が `missing_thumbnail` で止まり、
   * それが分かるのは3分後）。確認ダイアログとAPIの両方で先に弾く。
   */
  keepThumbnail?: boolean;
};

/** `POST /api/upload/prepare` のリクエスト */
export type UploadPrepareRequest = {
  /** 画面が決めたジョブの番号（`ub-…`）。送る前に控えておき、更新しても追い直せるようにする */
  requestId?: string;
  scenePath?: string;
  targetId?: string;
  targetPath?: string;
  buildTarget?: UploadBuildTarget;
};

/**
 * `POST /api/upload/execute` のリクエスト。
 *
 * `agreed` は**ブラウザでユーザーが同意文を読んで承諾したこと**の表明で、
 * プログラムから勝手に立ててはいけない（決定事項）。
 * `allowOverwrite` と `expectedBlueprintId` は片方だけだとAPIが400を返す。
 */
export type UploadExecuteRequest = {
  /** 画面が決めたジョブの番号（`ub-…`）。送る前に控えておく */
  requestId?: string;
  scenePath?: string;
  targetId?: string;
  targetPath?: string;
  buildTargets?: UploadBuildTarget[];
  agreed: true;
  allowOverwrite?: boolean;
  expectedBlueprintId?: string;
  /** 上げる直前に、このジョブの中でサムネイルを今の視点から撮り直す */
  captureThumbnail?: boolean;
  thumbnailPose?: PreviewPose;
  info?: UploadInfo;
};

// ---------------------------------------------------------------------------
// 操作履歴（`GET /api/history`）
//
// backendは書き込むジョブの実行前に対象ファイルをコピーで控え、
// 前後のsha256とともに記録する。**その控えへ書き戻すのが巻き戻し（T2）。**
// ---------------------------------------------------------------------------

/** 履歴に残るジョブ種別 */
export type HistoryJobName =
  | "apply-edit"
  | "structural-edit"
  | "upload-execute"
  /** SDK の Auto Fix（控えるのはシーンだけ） */
  | "upload-fix"
  /** 巻き戻し自体も記録される（戻したのを戻せる） */
  | "history-revert"
  /** Unity の窓への入力（控えは無い） */
  | "editor-window-input";

/** ジョブのデータ由来の事実（画面用の `label` とは別。こちらが正） */
export type HistoryDetail =
  | { kind: "undo-op"; action: string }
  | { kind: "gameobject-op"; action: string; count: number }
  | {
      kind: "apply-edit";
      editCount: number;
      edits: PropertyEdit[];
      /** 編集が多すぎて `edits` を切り詰めた */
      truncated: boolean;
    }
  | { kind: "add-prefab"; addPrefabPath: string; parentId: string }
  | {
      /** シーンの値（ふだんの顔）か .anim の値（表情）を変えた（Claude パネルのカード・set_values） */
      kind: "values-edit";
      target: "scene" | "clip" | "material";
      clipPath: string | null;
      count: number;
      values: { path: string; property: string; value: number; remove?: boolean }[];
      truncated: boolean;
    }
  | { kind: "anim-edit"; clipPath: string; count: number; ops: string[] }
  | { kind: "animator-edit"; controllerPath: string; count: number; ops: string[] }
  | { kind: "delete-gameobject"; targetId: string }
  | {
      /** 隠していたGameObjectを1件だけ戻した（ファイル単位の巻き戻しとは別物） */
      kind: "revert-removed-gameobject";
      instanceId: string;
      assetId: string;
    }
  | {
      /** 隠していたコンポーネントを1件だけ戻した */
      kind: "revert-removed-component";
      instanceId: string;
      assetId: string;
    }
  | { kind: "upload-execute"; buildTargets: string[] }
  | { kind: "upload-fix"; issues: string[] }
  | { kind: "scene-save" }
  | { kind: "bake"; what: "lighting" | "occlusion" }
  | {
      kind: "history-revert";
      targetEntryId: string;
      /** 戻した先の操作の時刻（その記録が消えていても、いつに戻したかは残る） */
      targetAt: string | null;
      targetLabel: string | null;
      /** 巻き戻しで捨てた変更の件数 */
      discardedChanges: number;
    };

export type HistoryEntry = {
  id: string;
  jobId: string;
  /** 操作を開始した時刻（ISO8601） */
  at: string;
  job: HistoryJobName;
  /** プロジェクト相対パス。null = 対象ファイルを特定できなかった */
  assetPath: string | null;
  assetKind: "scene" | "prefab" | "clip" | "controller" | null;
  detail: HistoryDetail;
  /** 画面用の表示名（frontendが投入時に添えたもの）。無いこともある */
  label: string | null;
  /** 控えの相対パス。**null = 控えなし＝この時点には戻せない** */
  snapshot: string | null;
  /** 控えを取れなかった理由。隠さず画面に出す */
  snapshotError: string | null;
  sha256Before: string | null;
  sha256After: string | null;
  /** false は「ファイルが1バイトも変わっていない」 */
  changed: boolean;
  /** この操作の直前に、unibridge以外からの変更があった */
  chainBroken: boolean;
  state: "completed" | "failed";
  error: string | null;
};

/**
 * その行から巻き戻せるか（T2）。**判定はbackendが持つ。**
 *
 * `snapshot` の有無だけで画面が推測すると、控えのファイルが実際には消えている
 * 場合（保持数の上限超過）や対象ファイルが消えている場合に押せるふりをする。
 */
export type HistoryRevertability = {
  canRevert: boolean;
  /** 巻き戻せない理由（canRevert=false のときだけ）。そのまま画面に出す */
  blockedReason: string | null;
  /** frontendが訳すためのコード（`blockedReason` はその落ちどころ） */
  blockedCode?: string;
  blockedParams?: Record<string, string | number>;
  /** 巻き戻すと失う変更の件数（**その操作自身も含む**） */
  discardedChanges: number;
  /** 失う変更の中に、unibridge以外からの変更をまたぐものがある */
  discardedChainBroken: boolean;
  /** いまの現物が履歴の最後の記録と食い違う＝控えの無い変更が混ざっている */
  driftedNow: boolean;
  /** いまの現物がこの控えと同一（＝戻す意味がない） */
  alreadyAtThisState: boolean;
};

export type HistoryResponse = {
  projectId: string;
  /** 新しい順 */
  entries: HistoryEntry[];
  /** 履歴に出てくる各ファイルの**いまの**sha256（消えていれば null） */
  current: Record<string, string | null>;
  /** エントリidごとの「巻き戻せるか」 */
  revert: Record<string, HistoryRevertability>;
  /** 保持数の上限（超えた分は古いものから消える） */
  maxEntries: number;
};

// ---------------------------------------------------------------------------
// 集約ログ（backendの logs/bus.ts）
// ---------------------------------------------------------------------------

/** ログの出どころ。**画面の絞り込みがそのまま「どのパネルの話か」になる** */
export type LogSource =
  | "unity"
  | "vpm"
  | "git"
  | "upload"
  | "project"
  | "history"
  | "system";

export type LogLevel = "info" | "warn" | "error";

export type LogEntry = {
  /** 通し番号。再接続時に「どこまで受け取ったか」を言うために使う */
  seq: number;
  /** epoch ms。表示の書式は画面側が決める */
  time: number;
  source: LogSource;
  level: LogLevel;
  line: string;
};

/** ストリームの接続直後に1回だけ来る `hello` イベント */
export type LogStreamHello = {
  /** 上限を超えて捨てた累計件数。**0でないなら画面にそう出す** */
  dropped: number;
  /** バッファの上限（何件まで残るか） */
  capacity: number;
};

// ---------------------------------------------------------------------------
// 保存したレイアウト（backendの layouts/store.ts）
// ---------------------------------------------------------------------------

/**
 * どの画面のレイアウトか。
 * **管理画面とUnity画面ではパネルの種類が違う**ので、一覧は混ぜない
 * （Unity画面のレイアウトを管理画面に当てても、Hierarchy等が解決できない）。
 */
export type LayoutScope = "manage" | "editor";

export type SavedLayout = {
  id: string;
  name: string;
  scope: LayoutScope;
  /** 保存した時刻（ISO文字列） */
  savedAt: string;
  /** 保存した時の画面幅。**表示用**で、当てる動作は変わらない（取れなければ null） */
  savedWidth: number | null;
  /** dockviewの `toJSON()` そのまま。形を知っているのはdockviewだけ */
  grid: unknown;
};

export type LayoutsResponse = { layouts: SavedLayout[] };

export type {
  MigrationApplyResult,
  MigrationApplySectionResult,
  MigrationBundleV1,
  MigrationChecklist,
  MigrationEnvEntry,
  MigrationInventory,
  MigrationInventorySection,
  MigrationMergeMode,
  MigrationPreview,
  MigrationPreviewSection,
  MigrationSectionId,
  SafetyBranchInfo,
  SafetyBranchSyncState,
  SafetyEnvironmentInfo,
  SafetyIssue,
  SafetyIssueAction,
  SafetyIssueSeverity,
  SafetyProjectReport,
  SafetyRemoteInfo,
  SafetyRemoteVerifyBranch,
  SafetyRemoteVerifyResult,
  SafetyReport,
  SafetyStatus,
  SafetyToolStatus,
  SafetyWorkingTree,
} from "@unibridge/shared";
