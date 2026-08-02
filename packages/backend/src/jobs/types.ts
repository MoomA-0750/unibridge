// ---------------------------------------------------------------------------
// ジョブの種類と入力データの型定義
// ---------------------------------------------------------------------------

export type JobName =
  | "screenshot"      // スクリーンショット取得
  | "fbx-import"      // FBX インポート
  | "scene-build"     // Scene ビルド・保存
  | "package-import"  // unitypackage インポート
  | "list-scenes"    // シーン一覧を scenes.json に出力
  | "git-pull"       // プロジェクトの git pull
  | "hierarchy-dump" // GameObject階層をJSONにダンプ（Phase 2）
  | "inspector-dump" // 指定GameObjectのコンポーネント・プロパティをJSONにダンプ（Phase 2）
  | "apply-edit"     // 指定GameObjectのプロパティを編集して保存（Phase 2）
  | "upload-prepare" // VRChatアバターのアップロード前の下調べ（Phase 3）
  | "upload-execute";// VRChatアバターのビルドとアップロード（Phase 3）

export type ScreenshotJobData = {
  name: "screenshot";
  /** 撮影するシーンのパス（省略時は自動検出） e.g. "Assets/scene/foo.unity" */
  scenePath?: string;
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
};

export type ApplyEditJobData = {
  name: "apply-edit";
  targetId: string;
  scenePath?: string;
  /** 指定時はシーンではなくPrefabアセットを対象にする（Phase 2タスク4） */
  prefabPath?: string;
  edits: PropertyEdit[];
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

export type UploadBuildTargetName = "Win64" | "Android";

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

export type AnyJobData =
  | ScreenshotJobData
  | FbxImportJobData
  | SceneBuildJobData
  | PackageImportJobData
  | ListScenesJobData
  | GitPullJobData
  | HierarchyDumpJobData
  | InspectorDumpJobData
  | ApplyEditJobData
  | UploadPrepareJobData
  | UploadExecuteJobData;
