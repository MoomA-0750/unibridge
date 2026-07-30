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
  | "apply-edit";    // 指定GameObjectのプロパティを編集して保存（Phase 2）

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
  /** SerializedPropertyType名（Integer/Boolean/Float/Stringのみ対応） */
  type: string;
  /** 新しい値（文字列化されたもの） */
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

export type AnyJobData =
  | ScreenshotJobData
  | FbxImportJobData
  | SceneBuildJobData
  | PackageImportJobData
  | ListScenesJobData
  | GitPullJobData
  | HierarchyDumpJobData
  | InspectorDumpJobData
  | ApplyEditJobData;
