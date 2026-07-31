/**
 * backend（packages/backend）のレスポンス型。
 * backend側の型定義をそのまま共有パッケージにする案もあるが、Phase 1の間は
 * backendの改修が続く見込みなので、まずはfrontend側で必要な形だけを定義する。
 */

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
export type VpmPackage = {
  id: string;
  displayName: string;
  installedVersion: string | null;
  latestVersion: string;
  updateAvailable: boolean;
  installed: boolean;
};

/** `GET /api/vpm/status` */
export type VpmStatusResponse = {
  engine: "vrc-get" | "http";
  installed: number;
  updatable: number;
  packages: VpmPackage[];
  error?: string;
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
  branch: string;
  remotes: { name: string; url: string }[];
  files: GitChangedFile[];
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

/** `GET /api/hierarchy` */
export type HierarchyResponse = {
  scenePath: string;
  prefabPath: string;
  roots: GameObjectNode[];
};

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
  value: string;
  path: string;
  type: string;
  editable: boolean;
  /**
   * 配列要素の場合、その配列プロパティのpath。トップレベルのプロパティでは空文字。
   * Inspectorはこれを見て配列要素を親行の下に畳んで表示する。
   * 古いダンプJSONには存在しないため省略可能にしてある。
   */
  arrayOwnerPath?: string;
};

/** `GET /api/inspector` の各コンポーネント */
export type ComponentDetail = {
  type: string;
  properties: PropertyEntry[];
};

/** `GET /api/inspector` */
export type InspectorResponse = {
  id: string;
  name: string;
  components: ComponentDetail[];
};

/** `POST /api/jobs` の apply-edit ジョブの edits[] */
export type PropertyEdit = {
  componentIndex: number;
  path: string;
  type: string;
  value: string;
};
