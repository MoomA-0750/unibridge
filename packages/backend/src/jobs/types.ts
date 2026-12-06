// ---------------------------------------------------------------------------
// ジョブの種類と入力データの型定義
// ---------------------------------------------------------------------------

export type JobName =
  | "screenshot"      // スクリーンショット取得
  | "fbx-import"      // FBX インポート
  | "scene-build"     // Scene ビルド・保存
  | "package-import"  // unitypackage インポート
  | "list-scenes"    // シーン一覧を scenes.json に出力
  | "scene-create"   // 空のシーンを作って保存する
  | "asset-duplicate" // アセットを同じ場所に複製する（AssetDatabase.CopyAsset）
  | "asset-refresh"  // 外から写したファイルを Unity に読み込ませる（AssetDatabase.Refresh）
  | "asset-op"       // Project パネルのアセット操作（新規・名前変更・移動・コピー・削除）
  | "undo-op"        // Unity の Undo／Redo（Edit メニュー・Ctrl+Z／Ctrl+Y）
  | "scene-save"     // 開いているシーンを、開き直さずにそのまま保存する
  | "git-pull"       // プロジェクトの git pull
  | "hierarchy-dump" // GameObject階層をJSONにダンプ（Phase 2）
  | "inspector-dump" // 指定GameObjectのコンポーネント・プロパティをJSONにダンプ（Phase 2）
  | "component-types"// 付けられるコンポーネントの一覧を component-types.json に出力
  | "menu-items"     // メニュー項目の一覧を menu-items.json に出力（L2）
  | "menu-run"       // メニュー項目を1つ実行する（L2。**べき等ではない**）
  | "editor-window-input" // 浮いたEditorWindowへ入力を送る（L3-c。**べき等ではない**）
  | "tool-adapter-run" // レシピを1本走らせる（L4。**べき等ではない**）
  | "apply-edit"     // 指定GameObjectのプロパティを編集して保存（Phase 2）
  | "structural-edit"// GameObjectの追加（構造的な変更。1リクエスト1操作）
  | "upload-prepare" // VRChatアバターのアップロード前の下調べ（Phase 3）
  | "upload-bench"  // ビルドだけ（送らない）。送り先ごとの写しで並べたときの速さを測る
  | "upload-execute"// VRChatアバターのビルドとアップロード（Phase 3）
  | "vrchat-login"   // VRChatへのログイン（資格情報をこのプロジェクトに保存する）
  | "upload-fix"     // SDKの検査で見つかった問題を Auto Fix で直す
  | "upload-check"   // SDKの検査だけ（Validations 欄とパフォーマンスランク）
  | "upload-update-info" // 名前・説明・タグ・公開範囲・サムネイルだけを更新（ビルドしない）
  | "upload-list-avatars" // 自分が上げたアバターの一覧（SDK の Content Manager と同じ）
  | "history-revert"// 操作履歴の控えからファイルを書き戻す（T2）
  | "values-edit"    // シーンの値（ふだんの顔）か、アニメーション（.anim）の値（表情）を変える
  | "anim-edit"      // Animation パネルでキーを打つ・動かす・消す（.anim を書き換える）
  | "bake"           // ライト・オクルージョンのベイク（長くかかる。終わるまで様子を聞き続ける）
  | "animator-edit"; // Animator パネルでステート・遷移・パラメーターを変える（.controller を書き換える）

/**
 * プレビューで動かした視点（軌道カメラ）。
 * 注視点を中心に、方位角・仰角・距離で表す。frontendが持っていて、
 * 描画のたびにUnityへ渡す（Unity側には状態を持たせない）。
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

/** 視点をUnityのコマンドライン引数の形（`-yaw 12.3` …）に直す */
export function poseArgs(pose: PreviewPose | undefined): string[] {
  if (!pose) return [];
  return Object.entries(pose).flatMap(([k, v]) =>
    typeof v === "boolean" ? (v ? [`-${k}`, "1"] : []) : [`-${k}`, String(v)]
  );
}

export type ScreenshotJobData = {
  name: "screenshot";
  /** 撮影するシーンのパス（省略時は自動検出） e.g. "Assets/scene/foo.unity" */
  scenePath?: string;
  /**
   * 撮影に使う視点。**省略時は今までどおり自動フレーミング。**
   * プレビューで視点を動かしている時だけ渡ってくる（見えているものが
   * そのまま撮れるようにするため。2026-08-13のQ28）
   */
  pose?: PreviewPose;
  /** 撮る大きさ（省略時は 1280x720。Scene パネルは枠の大きさを渡す） */
  width?: number;
  height?: number;
  /** Scene の表示（描き方・グリッド・空。preview の sceneViewFlags と同じ形） */
  view?: string;
};

/**
 * アセットを同じ場所に複製する。名前は Unity が重ならないように付ける。
 * ツールがファイル保存の画面で新しいアセットを作らせる場面の代わり（既存を複製して割り当てる）
 */
/** Unity の Undo／Redo。undo・redo は戻したあとシーンを保存する。state は名前を返すだけ */
export type UndoOpJobData = {
  name: "undo-op";
  action: "undo" | "redo" | "state";
  /** 書き換わるシーン（操作履歴の控えに使う） */
  scenePath?: string;
  label?: string;
};

/** 外から写したファイルを読み込ませる。scripts（.cs・.dll など）を含むときは Unity を起動し直す */
export type AssetRefreshJobData = {
  name: "asset-refresh";
  scripts: boolean;
};

/** Project パネルのアセット操作。kind が script のときは backend がファイルを書いて読み込ませる */
export type AssetOpJobData = {
  name: "asset-op";
  op: "create-folder" | "create" | "rename" | "move" | "copy" | "delete";
  path: string;
  dest?: string;
  newName?: string;
  kind?: "material" | "animation-clip" | "animator-controller" | "avatar-mask" | "script" | "scriptable";
  /** kind が scriptable のとき、作る型（CreateAssetMenu の付いた ScriptableObject。AssemblyQualifiedName） */
  typeName?: string;
  /** スクリプトを含むものを動かす・消す（Unity を起動し直して行う） */
  scripts?: boolean;
};

export type AssetDuplicateJobData = {
  name: "asset-duplicate";
  /** 複製するアセット（プロジェクト相対。Assets/ の下のファイル） */
  assetPath: string;
};

export type SceneCreateJobData = {
  name: "scene-create";
  /** 作るシーンのパス（プロジェクト相対） e.g. "Assets/Scenes/Main.unity" */
  scenePath: string;
};

/**
 * 開いているシーンを**開き直さずに**保存する。
 *
 * メニュー実行（Setup Outfit など）の結果は常駐のメモリにしか無く、
 * Unityは保存しない（`dev/done/editor-tool-integration/findings.md` F3）。
 * 常駐は無操作10分で終わるので、保存の口が無いと**黙って消える**。
 * `scene-build` はシーンを開き直すので、この用途には使えない
 */
export type SceneSaveJobData = {
  name: "scene-save";
  scenePath: string;
  /** 操作履歴に出す表示名（任意） */
  label?: string;
};

export type HierarchyDumpJobData = {
  name: "hierarchy-dump";
  /** ダンプ対象のシーンのパス（省略時は自動検出） e.g. "Assets/scene/foo.unity" */
  scenePath?: string;
  /** 指定時はシーンではなくPrefabアセットをダンプする（Phase 2タスク4） */
  prefabPath?: string;
};

export type InspectorDumpJobData = {
  name: "inspector-dump";
  /** シーンモード: GlobalObjectId文字列 / Prefabモード: ヒエラルキーパス（ルートは""） */
  targetId: string;
  /** 対象GameObjectがあるシーンのパス（省略時は自動検出） */
  scenePath?: string;
  /** 指定時はシーンではなくPrefabアセットを対象にする（Phase 2タスク4） */
  prefabPath?: string;
  /** 上の部分（GameObject の欄と Transform）だけ取る。候補の一覧も作らない */
  headerOnly?: boolean;
  /** 上の部分だけのときも中身を入れるコンポーネントの型（typeId を `;` でつなぐ。frontend が自前で描く型） */
  ownTypes?: string;
  /**
   * 入れ子の構造の中身（その中の一覧も）を全部のコンポーネントで出す。Claude の道具が使う
   * （AAO の Merge PhysBone の componentsSet.mainSet のように、一覧が構造の中にあると行を足せなかった）
   */
  deep?: boolean;
};

export type PropertyEdit = {
  /** GameObject.GetComponents<Component>()（null除外後）でのインデックス */
  componentIndex: number;
  /** SerializedProperty.propertyPath */
  path: string;
  /**
   * SerializedPropertyType名。単純型（Integer/Boolean/Float/String）に加え、
   * Vector2/3/4・Quaternion・Color・Enum・LayerMask・ObjectReference に対応する
   * （対応表はUnity側の `IsEditableProperty()` が正）
   */
  type: string;
  /**
   * 新しい値（文字列化されたもの）。複合型はカンマ区切りで表す
   * （Vector3は`0,1.2,0`、Quaternionは**オイラー角**3成分、Enumは選択肢の添字、
   * ObjectReferenceは`GUID:localFileId`）。
   * backendは中身を解釈せずそのままUnityへ渡す
   */
  value: string;
  /**
   * その `componentIndex` にあるはずの型（`"Ns.Type, Asm"`）。**必須**（D24）。
   *
   * componentIndex は**誰も何もしていなくてもずれる**（missing scriptの増減、
   * Prefabアセット側の変更、`[RequireComponent]` の自動追加。実測: findings F9）。
   * 添字だけで送ると、範囲内である限りUnityは**別のコンポーネントに黙って
   * 書き込んで保存する**。食い違いは `stale_view` として拒否される。
   *
   * 値は `GET /api/inspector` の `components[].typeId` をそのまま送り返す
   */
  expectedTypeId: string;
};

/** 値の指し方（アニメーションの曲線と同じ）。アバターからの道筋・型・プロパティ */
export type BindingValue = {
  path: string;
  /** 省略はプロパティから決める（blendShape.* なら SkinnedMeshRenderer） */
  type?: string;
  property: string;
  value: number;
  /** clip だけ: その曲線を消す */
  remove?: boolean;
  /** material だけ: テクスチャの欄に差すアセット（Assets/...）。"" で外す */
  texture?: string;
};

export type ValuesEditJobData = {
  name: "values-edit";
  /** scene = シーンの今の値（ふだんの顔）、clip = .anim の値（表情。無ければ作る） */
  /** material = マテリアルの値（clipPath にマテリアルのアセットの道筋） */
  kind: "scene" | "clip" | "material";
  clipPath?: string;
  /** 当てる先のアバター（GlobalObjectId）。省略はシーンの Humanoid が1つならそれ */
  avatarId?: string;
  scenePath?: string;
  values: BindingValue[];
  label?: string;
};

/** Animation パネルの1操作（UnibridgeAnimationEdit.cs） */
export type AnimEditOp = {
  op: "set-key" | "delete-key" | "move-key" | "delete-curve" | "set-loop";
  path?: string;
  type?: string;
  property?: string;
  time?: number;
  newTime?: number;
  value?: number;
  loop?: boolean;
};

export type BakeJobData = {
  name: "bake";
  kind: "lighting" | "occlusion";
  /** ベイクするシーン（アクティブなシーン）。ベイクの結果（LightingData）の参照がシーンに書かれる */
  scenePath: string;
  label?: string;
};

export type AnimEditJobData = {
  name: "anim-edit";
  clipPath: string;
  ops: AnimEditOp[];
  label?: string;
};

/** Animator パネルの1操作（UnibridgeAnimatorEdit.cs）。使わない欄は省く */
export type AnimatorEditOp = {
  op:
    | "add-param"
    | "remove-param"
    | "set-param-default"
    | "add-state"
    | "delete-state"
    | "rename-state"
    | "set-motion"
    | "set-speed"
    | "set-write-defaults"
    | "set-default-state"
    | "move-state"
    | "add-transition"
    | "delete-transition"
    | "set-transition"
    | "add-layer"
    | "remove-layer"
    | "rename-layer"
    | "set-layer"
    | "move-layer"
    | "add-blendtree-state"
    | "set-blendtree"
    | "add-blend-child"
    | "add-blend-child-tree"
    | "remove-blend-child"
    | "set-blend-child"
    | "add-behaviour"
    | "remove-behaviour"
    | "set-behaviour";
  paramName?: string;
  paramName2?: string;
  /** パラメーターの型・レイヤーのブレンド・ブレンドツリーの種類 */
  paramType?: string;
  toIndex?: number;
  treeId?: string;
  timeScale?: number;
  typeName?: string;
  path?: string;
  propType?: string;
  editValue?: string;
  value?: number;
  flag?: boolean;
  machineId?: string;
  stateId?: string;
  name?: string;
  x?: number;
  y?: number;
  motionPath?: string;
  fromKind?: "state" | "any" | "entry";
  fromId?: string;
  index?: number;
  toKind?: "state" | "exit";
  toId?: string;
  hasExitTime?: boolean;
  exitTime?: number;
  duration?: number;
  conditions?: { parameter: string; mode: string; threshold: number }[];
};

export type AnimatorEditJobData = {
  name: "animator-edit";
  controllerPath: string;
  ops: AnimatorEditOp[];
  label?: string;
};

export type ApplyEditJobData = {
  name: "apply-edit";
  targetId: string;
  scenePath?: string;
  /** 指定時はシーンではなくPrefabアセットを対象にする（Phase 2タスク4） */
  prefabPath?: string;
  edits: PropertyEdit[];
  /**
   * 録画モード（Animation パネルの赤い丸）。あれば値をシーンに書かず、clipPath の time 秒にキーを打つ
   * （rootId はクリップを当てる根の物。曲線の道筋はそこから数える）
   */
  record?: { clipPath: string; rootId: string; time: number };
  /** 操作履歴に出す表示名（任意）。@see HistoryLabel */
  label?: string;
};

/**
 * 操作履歴（`history/store.ts`）に出す表示名。
 *
 * 選択中のGameObjectの名前を知っているのはfrontendだけなので、投入時に添えてもらう。
 * **backendは中身を解釈しない**し、無くても履歴は成立する
 * （何を編集したのかという事実はジョブのデータから作る `detail` の方）。
 */
export type HistoryLabel = { label?: string };

// ---------------------------------------------------------------------------
// 構造的な変更（GameObjectの追加）
//
// 値の編集（apply-edit）と違い、**操作そのものが識別子を変える**。
// 特に「これから作るもの」は操作前には指せないので、追加されたGameObjectのidは
// 結果（GET /api/structural-edit/result）として返す。
//
// **1リクエスト1操作**にしてある。複数の構造変更を1バッチで受けると、
// 各操作が「どの時点のツリーに対する指定なのか」を持ち回る必要が出てくる。
// 1操作なら「成功して保存」か「何も書かずに失敗」の2択にしかならず、
// Phase 2からの「1件でも失敗したら全体を保存しない」がそのまま成り立つ。
// ---------------------------------------------------------------------------

/** Prefabを選択中のGameObjectの配下に追加する */
export type AddPrefabJobData = {
  name: "structural-edit";
  op: "add-prefab";
  /**
   * 追加先の親。シーンモードはGlobalObjectId（必須）、
   * Prefabモードはヒエラルキーパス（ルート自身は""）
   */
  parentId: string;
  /** 追加するPrefabアセットのパス e.g. "Assets/Foo/Costume.prefab" */
  addPrefabPath: string;
  scenePath?: string;
  /** 指定時はシーンではなくPrefabアセットを対象にする（入れ子Prefabになる） */
  prefabPath?: string;
  /** 操作履歴に出す表示名（任意）。@see HistoryLabel */
  label?: string;
};

/**
 * 選択中のGameObjectを削除する。
 *
 * **Undoが無い**（戻す手段はGitパネルだけ）。またシーンのGameObjectは
 * Prefabインスタンスの一部でありうるので、同じ「削除」でも意味が分かれる。
 * 何が起きたのかは結果JSONの `removalKind` で返す。
 */
export type DeleteGameObjectJobData = {
  name: "structural-edit";
  op: "delete-gameobject";
  /**
   * 削除する対象。シーンモードはGlobalObjectId、
   * Prefabモードはヒエラルキーパス（ルート自身""は拒否される）
   */
  targetId: string;
  scenePath?: string;
  /** 指定時はシーンではなくPrefabアセットを対象にする */
  prefabPath?: string;
  /** 操作履歴に出す表示名（任意）。@see HistoryLabel */
  label?: string;
};

/**
 * 隠しているGameObject（`m_RemovedGameObjects` オーバーライド）を1件だけ戻す。
 *
 * **削除の取り消しではない。** 戻せるのは `removalKind` が `removed-override`
 * だったものだけで、実体が消えたもの（`plain`）と追加を取り消したもの
 * （`added-override-removed`）は履歴からの巻き戻しの領分。
 *
 * 履歴の巻き戻しが**ファイル1本の時間を戻す**のに対し、これは
 * **オーバーライド1件だけ**を取り消すので後の変更を巻き込まない。
 */
export type RevertRemovedGameObjectJobData = {
  name: "structural-edit";
  op: "revert-removed-gameobject";
  /**
   * 戻す先のPrefabインスタンスのルート。
   * シーンモードはGlobalObjectId、Prefabモードはヒエラルキーパス（ルート自身は""）
   */
  instanceId: string;
  /**
   * 戻す対象を指すPrefabアセット側の実体のGlobalObjectId
   * （`GET /api/hierarchy` の `removedGameObjects[].assetId`）。
   * **Unity側は一覧の添字ではなくこのidで現物と突き合わせてから戻す**
   */
  assetId: string;
  scenePath?: string;
  /** 指定時はシーンではなくPrefabアセットを対象にする */
  prefabPath?: string;
  /** 操作履歴に出す表示名（任意）。@see HistoryLabel */
  label?: string;
};

/**
 * 隠しているコンポーネント（`m_RemovedComponents` オーバーライド）を1件だけ戻す。
 *
 * GameObject版との違いは**戻す先のGameObjectがツリーに居る**こと
 * （消えているのはInspectorに並ぶはずのコンポーネントだけ）。
 * **いまのunibridgeはコンポーネントを削除できない**ので、これが効くのは
 * Unity本体で消したオーバーライドに対して。
 */
export type RevertRemovedComponentJobData = {
  name: "structural-edit";
  op: "revert-removed-component";
  /** 戻す先のPrefabインスタンスのルート（Prefabモードのルート自身は""） */
  instanceId: string;
  /**
   * 戻す対象を指すPrefabアセット側のコンポーネントのGlobalObjectId
   * （`GET /api/hierarchy` の `removedComponents[].assetId`）
   */
  assetId: string;
  scenePath?: string;
  prefabPath?: string;
  /** 操作履歴に出す表示名（任意）。@see HistoryLabel */
  label?: string;
};

/**
 * 選択中のGameObjectにコンポーネントを1つ追加する。
 *
 * **まずシーンのみ**（Prefabアセット側は後回し）。`prefabPath` が指定された
 * リクエストは投入時に断る——Unityを起動してから「対応していません」を返すと
 * 数十秒待たせることになるため。
 */
export type AddComponentJobData = {
  name: "structural-edit";
  op: "add-component";
  /** 追加先のGameObject（シーンなのでGlobalObjectId） */
  targetId: string;
  /**
   * 追加する型（`"Ns.Type, Asm"`）。`GET /api/component-types` の `types[].id`。
   * **単純名は受け付けない**——単純名が衝突しているComponentが3組7件あり
   * （実測: findings F6）、先勝ちで引くと別のツールの型を掴む
   */
  typeId: string;
  /** 補助の識別子（`types[].scriptGuid`）。あればUnity側が型IDと突き合わせる */
  scriptGuid?: string;
  scenePath?: string;
  /** 操作履歴に出す表示名（任意）。@see HistoryLabel */
  label?: string;
};

/**
 * 選択中のGameObjectからコンポーネントを1つ取り外す。
 *
 * **取り外せるとは限らない。** `[RequireComponent]` に守られていると
 * Unityが拒否するので、結果は `ok=false` + 理由のコードで返る
 * （ジョブとしては成功。落ちたのか断られたのかを区別するため）。
 */
export type RemoveComponentJobData = {
  name: "structural-edit";
  op: "remove-component";
  targetId: string;
  /** Inspectorでの添字 */
  componentIndex: number;
  /** その添字にあるはずの型。食い違えば `stale_view`（D24。@see PropertyEdit） */
  expectedTypeId: string;
  scenePath?: string;
  /** 操作履歴に出す表示名（任意）。@see HistoryLabel */
  label?: string;
};

/** 構造的な変更。**1リクエスト1操作**（値の編集と違いバッチにしない） */
/**
 * GameObject の操作（Unity のショートカットと同じ）。シーンのみ。
 * 作った・複製した・動かした物の id は結果の newIds で返す
 */
export type GameObjectOpJobData = {
  name: "structural-edit";
  op: "gameobject-op";
  action: "create-empty" | "duplicate" | "paste" | "move" | "set-active" | "unpack" | "unpack-completely" | "make-prefab" | "make-variant";
  /** make-prefab・make-variant で書き出すフォルダ（Assets の中） */
  folder?: string;
  /** set-active で揃える値 */
  active?: boolean;
  /** 複製・貼り付け・動かす物（GlobalObjectId） */
  targetIds?: string[];
  /** 作る・置く・動かす先の親（GlobalObjectId）。空はシーンのいちばん上 */
  parentId?: string;
  /** paste の置き場所: same（元と同じ親）/ under（parentId の子）/ root */
  parentMode?: "same" | "under" | "root";
  /** move で、この物（GlobalObjectId）の前・後ろへ並べる（親はこの物の親になり、parentId は見ない） */
  siblingOf?: string;
  place?: "before" | "after";
  /** create-empty の名前 */
  newName?: string;
  scenePath?: string;
  label?: string;
};

export type StructuralEditJobData =
  | GameObjectOpJobData
  | AddPrefabJobData
  | DeleteGameObjectJobData
  | RevertRemovedGameObjectJobData
  | RevertRemovedComponentJobData
  | AddComponentJobData
  | RemoveComponentJobData;

/**
 * 付けられるコンポーネントの一覧を作る（Add Componentの選択肢）。
 *
 * **入力は無い。** 中身が変わるのは「そのプロジェクトに何が入っているか」が
 * 変わったとき——つまりパッケージの追加・更新のときだけなので、
 * frontendは開くたびではなく必要になったときに1度取ればよい。
 */
export type ComponentTypesJobData = {
  name: "component-types";
};

/**
 * メニュー項目の一覧を作る。
 *
 * **`targetId` を渡すかどうかで結果が変わる。** validate関数は `Selection` を
 * 読むので（D9'）、渡さないとアバターに対する項目がほぼ全部 disabled で返る
 * （実測: 選択なし89件 → アバター選択103件。findings F19-2）。
 * 「今これを選んでいる状態で押せるものはどれか」を出したいなら必ず渡す。
 */
export type MenuItemsJobData = {
  name: "menu-items";
  /** 選択状態にするGameObject（GlobalObjectId）。省略＝選択なしで測る */
  targetId?: string;
  scenePath?: string;
};

/**
 * メニュー項目を1つ実行する。
 *
 * **べき等ではない。** リトライ経路から外す（D20）。同じ項目を2回叩くと
 * トグルなら元に戻り、生成系なら生成物が2つできる。
 *
 * **実行・観測・後始末はUnity側の1リクエストで完結する**（F3）。
 * 「実行する」と「結果を見る」を分けたジョブにはしない。分けると、
 * 2手目でシーンが開き直されて生成物が消える。
 */
export type MenuRunJobData = {
  name: "menu-run";
  /** `GET /api/menus/items` の `items[].path`（ホットキーを剥がした実行用のパス） */
  menuPath: string;
  /**
   * その項目が指しているはずのメソッド（`items[].method`）。
   * 食い違えば `stale_view`（D24と同じ考え方。パッケージ更新で
   * 同じ名前の別の処理に差し替わっていることがある）
   */
  expectedMethod: string;
  /** 選択状態にするGameObject。項目によっては無いと実行できない */
  targetId?: string;
  scenePath?: string;
};

/**
 * 浮いた `EditorWindow` へ入力を送る（L3-c）。
 *
 * **押す＝書き込む操作**。押した先がbakeでもアップロードでもありうるので、
 * キューを通し履歴に載せる（plan.md 7.4）。撮る側（キュー外）とは扱いが違う。
 *
 * ★`generation` は必須。常駐が落ちて上がり直すと窓は作り直されるので、
 * 古いスクリーンショットの座標のまま押すと**見ていたのとは違うUIを押す**。
 * 一致しなければUnity側が拒否する（`editor_window_stale_generation`）。
 */
export type EditorWindowInputJobData = {
  name: "editor-window-input";
  /** `GetInstanceID()`。**型名では指さない**（同じ型の窓が何枚も開きうる） */
  windowId: number;
  /** キャプチャが返した世代ID。食い違えば拒否 */
  generation: string;
  /**
   * 送るイベント列。**押し下げと離しは同じジョブにまとめる**
   * （別ジョブに割ると、間に他のジョブが挟まって押しっぱなしになる）。
   * 座標は**窓ローカルの点**（画像ピクセル ÷ `pixelsPerPoint`）
   */
  events: EditorWindowInputEvent[];
  /**
   * 押そうとした部品（撮ったときの種類・文字・位置）。仮の窓だけが使う。
   * 撮ったあとで配置が動いていたら、Unity 側が今の配置で同じ部品を探して点をずらす
   */
  anchor?: EditorWindowInputAnchor;
  /** 履歴の表示名（frontendが付ける。backendは解釈しない） */
  label?: string;
  /**
   * 続けて来た入力を Ctrl+Z の1手にまとめる目印。スライダーを引いている間の送り
   * （`POST /api/editor-windows/:id/live-input`）と、離したときのこのジョブに同じものを付ける
   */
  undoMergeKey?: string;
};

export type EditorWindowInputAnchor = {
  style: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

/** 送れる入力1件。種類はUnity側で白名簿と突き合わせる */
export type EditorWindowInputEvent = {
  type:
    | "MouseDown"
    | "MouseUp"
    | "MouseMove"
    | "MouseDrag"
    | "ScrollWheel"
    | "KeyDown"
    | "KeyUp"
    // フォーカス中のテキスト欄を全選択（エディタのコマンド。OSに依らない）
    | "SelectAll"
    // アセット（assetPath）をこの点に落とす。Project からのドラッグと同じ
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
  /** SetColor で、HDR の色の明るさ（2 の何乗倍か） */
  intensity?: number;
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  command?: boolean;
};

/**
 * レシピを1本走らせる（L4）。
 *
 * ★**中身（ステップの並び）はジョブデータに入れない。** 入れると、
 * キューに積んだ後にレシピを直しても古い並びが走ることになるし、
 * 「画面に出ていた並び」と「走った並び」が食い違ったときに
 * どちらが本当かを追えなくなる。**idだけを渡して、実行の直前に読み直す**。
 *
 * ★**べき等ではない**（`idempotent` を付けない。D20）。同じレシピを2回
 * 走らせると、コンポーネントが2つ付く／生成物が2つできる。
 * 「返事が来なかったのでもう一度」が一番やってはいけない操作になる。
 */
export type ToolAdapterRunJobData = {
  name: "tool-adapter-run";
  /** ファイル名（拡張子なし） */
  adapterId: string;
  /** 適用先のGameObject（`GlobalObjectId`） */
  targetId: string;
  scenePath?: string;
  /** 履歴の表示名（frontendが付ける。backendは解釈しない） */
  label?: string;
};

export type FbxImportJobData = {
  name: "fbx-import";
  /** プロジェクト内の相対パス */
  fbxPath: string;
};

export type SceneBuildJobData = {
  name: "scene-build";
  scenePath: string;
};

export type PackageImportJobData = {
  name: "package-import";
  packagePath: string;
};

export type ListScenesJobData = {
  name: "list-scenes";
};

export type GitPullJobData = {
  name: "git-pull";
  /** pull 対象のプロジェクト絶対パス */
  projectPath: string;
  remote?: string;
  branch?: string;
};

// ---------------------------------------------------------------------------
// VRChatアバターのアップロード（Phase 3）
//
// 起動の詳細は unity/upload.ts。prepare（読み取りだけ）と execute（ビルドと
// アップロード）を分けているのは、その間にブラウザで著作権所有の同意と
// 上書きの確認を取るため。
// ---------------------------------------------------------------------------

export type UploadBuildTargetName = "Win64" | "Android" | "iOS";

export type UploadPrepareJobData = {
  name: "upload-prepare";
  /** 省略時は現在開いているシーン（起動直後は無題なので実質必須） */
  scenePath?: string;
  /** GlobalObjectId。省略時は targetPath → シーン内で一意なアバターを自動選択 */
  targetId?: string;
  targetPath?: string;
  /** 明示するとビルドターゲットの切り替え（アセットの再インポート）が起きる */
  buildTarget?: UploadBuildTargetName;
};

export type UploadBenchJobData = {
  name: "upload-bench";
  scenePath?: string;
  targetId?: string;
  buildTargets: UploadBuildTargetName[];
  /** 送り先ごとの写しで並べる */
  parallel: boolean;
};

export type UploadExecuteJobData = {
  name: "upload-execute";
  scenePath?: string;
  targetId?: string;
  targetPath?: string;
  /** 1プロセス1プラットフォーム。ループはbackend（worker）が回す */
  buildTargets: UploadBuildTargetName[];
  /** ブラウザで同意を取った証。APIレベルで true 以外は受け付けない */
  agreed: true;
  /** 上書きの許可。expectedBlueprintId とセットでなければ受け付けない */
  allowOverwrite?: boolean;
  expectedBlueprintId?: string;
  /** 上げる直前にこのジョブの中でサムネイルを撮り直す（thumbnailPose の視点。省略は自動フレーミング） */
  captureThumbnail?: boolean;
  thumbnailPose?: PreviewPose;
  info?: {
    name?: string;
    description?: string;
    tags?: string[];
    releaseStatus?: string;
    /** 省略時はプレビュー撮影の画像（1280×720のPNG）を使う */
    thumbnailPath?: string;
    /**
     * 上書きでサムネイルを送らない（現在の画像をそのまま残す）。
     * 立っていると thumbnailPath は空のままUnityへ渡る。新規作成では使えない
     */
    keepThumbnail?: boolean;
  };
};

/** 自分が上げたアバターの一覧（名前・サムネイル・Blueprint ID）を VRChat から取る */
export type UploadListAvatarsJobData = {
  name: "upload-list-avatars";
};

/** 名前・説明・タグ・公開範囲・サムネイルだけを更新する（ビルドしない） */
export type UploadUpdateInfoJobData = {
  name: "upload-update-info";
  avatarId: string;
  info: {
    name?: string;
    description?: string;
    tags?: string[];
    releaseStatus?: string;
    /** 指定したときだけサムネイルを送る */
    thumbnailPath?: string;
  };
  /** サムネイルに Scene の最後に撮った絵を使う */
  usePreviewThumbnail?: boolean;
  /** usePreviewThumbnail のとき、送る直前にこのジョブの中で撮り直す（thumbnailPose の視点） */
  captureThumbnail?: boolean;
  thumbnailPose?: PreviewPose;
  scenePath?: string;
};

/** SDKの検査だけを走らせる（何も変えない） */
export type UploadCheckJobData = {
  name: "upload-check";
  scenePath?: string;
  targetId?: string;
  targetPath?: string;
};

/** SDKの検査で見つかった問題を Auto Fix で直す（Control Panel のボタンと同じ） */
export type UploadFixJobData = {
  name: "upload-fix";
  scenePath?: string;
  targetId?: string;
  targetPath?: string;
  issues: string[];
};

/**
 * VRChatへのログイン。
 *
 * **パスワードはここに載せない**（ジョブデータはRedisに残る）。`token` は
 * unity/vrchat-login.ts がメモリに預かった値を引き出すための使い捨ての合言葉
 */
export type VrchatLoginJobData = {
  name: "vrchat-login";
  token: string;
};

// ---------------------------------------------------------------------------
// 操作履歴からの巻き戻し（T2）
//
// **やることは「控えたファイルを対象のパスへコピーで書き戻す」だけで、Unityは
// 起動しない**（T1のH6で、控えを書き戻すとsha256が完全一致することを実証済み）。
// それでもジョブにしているのは、workerが concurrency=1 だからで、
// **他のジョブの実行中にファイルが差し替わらないことがそれだけで保証される**。
// ---------------------------------------------------------------------------

export type HistoryRevertJobData = {
  name: "history-revert";
  /** 巻き戻す履歴エントリのid（＝そのエントリの**操作前**の状態に戻す） */
  entryId: string;
  /**
   * 押した時点で画面が見ていた対象ファイルのsha256（ファイルが無ければ null）。
   *
   * **実行の直前にもう一度突き合わせ、食い違っていたら巻き戻さない。**
   * ジョブは順番待ちをするので、押してから実行されるまでの間に別の操作が
   * 挟まりうる。そのまま進めると**ユーザーが見ていない変更**を消すことになる
   */
  expectedCurrentSha256: string | null;
  /** 操作履歴に出す表示名（任意）。@see HistoryLabel */
  label?: string;
};

export type AnyJobData =
  | ScreenshotJobData
  | FbxImportJobData
  | SceneBuildJobData
  | PackageImportJobData
  | ListScenesJobData
  | GitPullJobData
  | SceneCreateJobData
  | AssetDuplicateJobData
  | AssetRefreshJobData
  | AssetOpJobData
  | UndoOpJobData
  | SceneSaveJobData
  | HierarchyDumpJobData
  | InspectorDumpJobData
  | ComponentTypesJobData
  | MenuItemsJobData
  | MenuRunJobData
  | EditorWindowInputJobData
  | ToolAdapterRunJobData
  | ApplyEditJobData
  | StructuralEditJobData
  | UploadPrepareJobData
  | UploadExecuteJobData
  | UploadBenchJobData
  | VrchatLoginJobData
  | UploadFixJobData
  | UploadCheckJobData
  | UploadUpdateInfoJobData
  | UploadListAvatarsJobData
  | HistoryRevertJobData
  | ValuesEditJobData
  | AnimEditJobData
  | AnimatorEditJobData
  | BakeJobData;
