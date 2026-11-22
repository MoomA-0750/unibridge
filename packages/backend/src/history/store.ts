import crypto from "crypto";
import {
  CodedError,
  apiError,
  type ApiErrorCode,
  type ApiErrorParams,
} from "../api-errors.js";
import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { reportLog } from "../logs/bus.js";
import { getCurrentProject } from "../projects/manager.js";
import type { AnyJobData } from "../jobs/types.js";
import { adapterWritesScene, getToolAdapter } from "../tools/adapters.js";
import { isInside } from "../files/paths.js";

// ---------------------------------------------------------------------------
// 操作履歴の記録と、履歴からの巻き戻し（T1: 記録と表示 / T2: 巻き戻し）
//
// **方式は「操作のたびに、書き換わるファイルをコピーで控える」。**
// 削除の逆操作を実装する方式は採らない（素のGameObjectを子・全コンポーネントごと
// 作り直すのは実質不可能）。検証のたびに手作業でやってきたこと
// （Assetsの外へコピー → sha256で復元）をbackendに任せているだけ。
//
// 成立の根拠（すべて実測済み・dev/done/operation-history/context.md 1章）:
//   - 書き込む操作は全部ジョブを通り、**ジョブのデータに対象ファイルが入っている**
//   - ファイルが小さい（シーン11.8KB、最大のPrefabで160.7KB、全10本で1.1MB）
//   - 常駐Unityを動かしたまま控えから戻しても、次のジョブはディスクから読み直す
//
// 置き場所は PROJECTS_ROOT 直下の隠しディレクトリ（config.historyDir）。
// **Unityプロジェクトの中には置かない**（`.meta` が生える）。
// ---------------------------------------------------------------------------

/** 履歴に残すジョブ種別 */
export type HistoryJobName =
  | "apply-edit"
  | "structural-edit"
  | "upload-execute"
  /**
   * SDK の Auto Fix。**控えるのはシーンだけ**（Constraint の置き換えなどシーン上の変更は戻せるが、
   * アニメーションやテクスチャのインポート設定などアセットの変更は戻せない）
   */
  | "upload-fix"
  /**
   * 浮いたEditorWindowへの入力（L3-c）。
   * **控えは取れない**——押した先が何を書くかはUnityの中でしか分からないので、
   * `assetPath` は null になり `snapshotError` に理由が残る。
   * それでも記録するのは「いつ・どの窓の・どこを押したか」が残らないと、
   * 後から「何が起きたのか」を辿る手がかりが1つも無くなるため
   */
  | "editor-window-input"
  /**
   * レシピ（L4）。
   * **控えを取るのは、シーンを書き換えるステップを含むレシピだけ。**
   * `run-menu-item` だけのレシピは（メニュー実行と同じで）シーンを保存しないので、
   * 控えても前後のsha256が同じ記録が並ぶだけ。しかも `Assets` にできた生成物は
   * 戻せない——**戻せないものを「戻せる」棚に置くこと**になる
   * （同じ判断が `menus/outcomes.ts` の頭にある）
   */
  | "tool-adapter-run"
  /** 巻き戻し自体も記録する（戻したのを戻せるように） */
  | "history-revert"
  /** Unity の Undo／Redo（戻したあとシーンを保存するので、その前を控える） */
  | "undo-op"
  /**
   * メニュー実行の結果をシーンに保存する。**保存する直前のシーンを控える**ので、
   * 「Setup Outfit の前」に戻せる（メニュー実行そのものは控えを取らない）
   */
  | "scene-save"
  /** シーンの値（ふだんの顔）か .anim の値（表情）を変える。控えるのはシーンか .anim */
  | "values-edit"
  /** Animation パネルでキーを打つ・動かす・消す。控えるのは .anim */
  | "anim-edit"
  /** ライト・オクルージョンのベイク。控えるのはシーン（ベイクの結果の参照が書かれる） */
  | "bake"
  /** Animator パネルでステート・遷移・パラメーターを変える。控えるのは .controller */
  | "animator-edit";

export type HistoryDetail =
  | { kind: "undo-op"; action: string }
  | { kind: "gameobject-op"; action: string; count: number }
  | {
      kind: "apply-edit";
      editCount: number;
      /** 表示用。多すぎる場合は切り詰める（truncated が立つ） */
      edits: { componentIndex: number; path: string; type: string; value: string }[];
      truncated: boolean;
    }
  | { kind: "add-prefab"; addPrefabPath: string; parentId: string }
  | {
      kind: "values-edit";
      target: "scene" | "clip" | "material";
      clipPath: string | null;
      count: number;
      /** 表示用（多すぎれば切り詰める） */
      values: { path: string; property: string; value: number; remove?: boolean; texture?: string }[];
      truncated: boolean;
    }
  | { kind: "anim-edit"; clipPath: string; count: number; ops: string[] }
  | { kind: "bake"; what: "lighting" | "occlusion" }
  | { kind: "animator-edit"; controllerPath: string; count: number; ops: string[] }
  | { kind: "delete-gameobject"; targetId: string }
  | {
      /** 隠していたGameObjectを1件だけ戻した（削除の取り消しではない） */
      kind: "revert-removed-gameobject";
      /** 戻した先のPrefabインスタンス */
      instanceId: string;
      /** 戻した対象（Prefabアセット側の実体のid） */
      assetId: string;
    }
  | {
      /** 隠していたコンポーネントを1件だけ戻した */
      kind: "revert-removed-component";
      instanceId: string;
      assetId: string;
    }
  | {
      /** コンポーネントを1つ足した */
      kind: "add-component";
      targetId: string;
      /** `"Ns.Type, Asm"`。表示名はfrontendが型IDの前半から作る */
      typeId: string;
    }
  | {
      /** コンポーネントを1つ外した */
      kind: "remove-component";
      targetId: string;
      componentIndex: number;
      /** 外した型。**添字だけだと後から何を外したのか分からない** */
      expectedTypeId: string;
    }
  | {
      /** レシピを1本走らせた（L4） */
      kind: "tool-adapter-run";
      adapterId: string;
      /** 何ステップのレシピだったか。**走った数ではない**（結果は戻り値の側） */
      stepCount: number;
      /** 申告。実際に何が起きたかは `adapter-outcomes.json` の側 */
      writes: string;
    }
  | { kind: "upload-execute"; buildTargets: string[] }
  | { kind: "upload-fix"; issues: string[] }
  | { kind: "scene-save" }
  | {
      /** EditorWindowを押した（L3-c） */
      kind: "editor-window-input";
      windowId: number;
      /** 送った種類（"MouseDown" 等）。座標まで残す */
      events: { type: string; x: number; y: number }[];
      truncated: boolean;
    }
  | {
      kind: "history-revert";
      /** どのエントリの直前へ戻したか */
      targetEntryId: string;
      /** その操作の時刻（エントリが保持数を超えて消えても、いつに戻したかは残る） */
      targetAt: string | null;
      targetLabel: string | null;
      /** 巻き戻しで捨てた変更の件数（**何を捨てたのかを記録に残す**） */
      discardedChanges: number;
    };

export type HistoryEntry = {
  /** `<タイムスタンプ>-<jobId>`。文字列としてソートすると時系列になる */
  id: string;
  jobId: string;
  /** 操作を開始した時刻（ISO8601） */
  at: string;
  job: HistoryJobName;
  /** プロジェクト相対パス。null = 対象ファイルを特定できなかった */
  assetPath: string | null;
  assetKind: "scene" | "prefab" | "clip" | "controller" | null;
  /** ジョブのデータ由来の事実（backendが知っていること） */
  detail: HistoryDetail;
  /**
   * 画面用の表示名。frontendが付ける任意の文字列で、**backendは中身を解釈しない**。
   * 無くても履歴は成立する（detail の方が事実）
   */
  label: string | null;
  /** historyDir/<projectId>/ からの相対パス。null = 控えなし */
  snapshot: string | null;
  /** 控えを取れなかった理由（取れた場合は null）。画面に出して隠さない */
  snapshotError: string | null;
  sha256Before: string | null;
  sha256After: string | null;
  /** Before ≠ After。false は「ファイルは1バイトも変わっていない」 */
  changed: boolean;
  /**
   * 同じファイルの直前のエントリの sha256After と、今回の sha256Before が食い違った。
   * ＝**この間にunibridge以外からの変更があった**（Unityを直接触った・git pull・
   * ファイルのアップロード等）。T2ではここが巻き戻しの警告になる
   */
  chainBroken: boolean;
  state: "completed" | "failed";
  error: string | null;
  /** Claude パネルの返答の中で Claude の道具が頼んだ操作なら、その返答の印（返答ぶんをまとめて戻す） */
  replyId?: string;
};

/** worker がジョブの実行前に作り、実行後に確定させる途中の状態 */
export type PendingHistoryEntry = {
  projectId: string;
  projectPath: string;
  entry: HistoryEntry;
  /** 対象ファイルの絶対パス（特定できなかった場合は null） */
  absPath: string | null;
};

const MAX_STORED_EDITS = 50;

// ---------------------------------------------------------------------------
// 基本操作
// ---------------------------------------------------------------------------

function projectDir(projectId: string): string {
  return path.join(config.historyDir, projectId);
}

function indexPath(projectId: string): string {
  return path.join(projectDir(projectId), "entries.json");
}

/**
 * ハッシュを、ファイルの更新時刻と大きさが同じ間だけ覚えておく。
 *
 * **編集1回ごとにシーンを丸ごと読んでハッシュを取っていた**（前と後で2回。History パネルを
 * 開くたびにも、出てくるファイルを全部）。前の操作の「後」はたいてい次の操作の「前」と
 * 同じファイルなので、変わっていなければ読まずに済む
 */
const hashCache = new Map<string, { mtimeMs: number; size: number; hash: string }>();

export function sha256File(absPath: string): string | null {
  try {
    const st = fs.statSync(absPath);
    const seen = hashCache.get(absPath);
    if (seen && seen.mtimeMs === st.mtimeMs && seen.size === st.size) return seen.hash;
    const hash = crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
    hashCache.set(absPath, { mtimeMs: st.mtimeMs, size: st.size, hash });
    return hash;
  } catch {
    return null;
  }
}

/** 索引を読む（古い順）。壊れていた場合は空として扱う */
function readIndex(projectId: string): HistoryEntry[] {
  try {
    const raw = fs.readFileSync(indexPath(projectId), "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as HistoryEntry[]) : [];
  } catch {
    return [];
  }
}

/** 索引を書く。一時ファイル + rename（同一ディレクトリなので EXDEV にならない） */
function writeIndex(projectId: string, entries: HistoryEntry[]): void {
  const dir = projectDir(projectId);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `entries.json.tmp-${process.pid}`);
  fs.writeFileSync(tmp, JSON.stringify(entries, null, 2), "utf-8");
  fs.renameSync(tmp, indexPath(projectId));
}

/**
 * 保持数の上限を超えた分を古い方から消す（控えのファイルも一緒に消す）。
 * **索引だけ消して控えを残すと、ディスクを食う孤児になる。**
 */
function pruneEntries(projectId: string, entries: HistoryEntry[]): HistoryEntry[] {
  const max = config.historyMaxEntries;
  if (max <= 0 || entries.length <= max) return entries;

  const removed = entries.slice(0, entries.length - max);
  for (const e of removed) {
    if (!e.snapshot) continue;
    try {
      fs.rmSync(path.join(projectDir(projectId), e.snapshot), { force: true });
    } catch (err) {
      reportLog("history", `[History] 控えの削除に失敗: ${e.snapshot}: ${err}`, "error");
    }
  }
  return entries.slice(entries.length - max);
}

// ---------------------------------------------------------------------------
// ジョブのデータから「何を書き換えるのか」を割り出す
// ---------------------------------------------------------------------------

/**
 * 対象ファイル（プロジェクト相対）を返す。
 *
 * **`scenePath` が省略されている場合は null を返す**（Unity側の自動検出に任せる経路）。
 * ここで推測して別のファイルを控えると、T2で**まったく違うファイルを巻き戻す**ことになる。
 */
function resolveAssetPath(data: AnyJobData, entries: HistoryEntry[]): string | null {
  switch (data.name) {
    case "apply-edit":
      // 録画モード（Animation パネル）では、シーンではなくクリップにキーを打つ
      if (data.record) return data.record.clipPath;
      return data.prefabPath ?? data.scenePath ?? null;
    case "structural-edit":
      // 付け外し（add/remove-component）はシーンのみなので prefabPath を持たない。
      // 持っている op だけ見るために in で確かめる
      return (
        ("prefabPath" in data ? data.prefabPath : undefined) ?? data.scenePath ?? null
      );
    case "upload-execute":
      // 成功時に blueprintId をシーンへ書き込む（見落としやすい副作用）
      return data.scenePath ?? null;
    case "upload-fix":
      return data.scenePath ?? null;
    case "scene-save":
      return data.scenePath;
    case "tool-adapter-run":
      // ★シーンを書き換えないレシピでは**控えを取らない**（null を返す）。
      //   理由は HistoryJobName の側に書いた
      return adapterWritesScene(data.adapterId) ? (data.scenePath ?? null) : null;
    case "undo-op":
      return data.action === "state" ? null : (data.scenePath ?? null);
    case "history-revert":
      // 巻き戻しが書き換えるのは、戻す先のエントリと同じファイル
      return entries.find((e) => e.id === data.entryId)?.assetPath ?? null;
    case "values-edit":
      return data.kind === "scene" ? (data.scenePath ?? null) : (data.clipPath ?? null);
    case "anim-edit":
      return data.clipPath;
    case "bake":
      return data.scenePath;
    case "animator-edit":
      return data.controllerPath;
    default:
      return null;
  }
}

function buildDetail(data: AnyJobData, entries: HistoryEntry[]): HistoryDetail | null {
  switch (data.name) {
    case "animator-edit":
      return { kind: "animator-edit", controllerPath: data.controllerPath, count: data.ops.length, ops: data.ops.slice(0, MAX_STORED_EDITS).map((o) => o.op) };
    case "bake":
      return { kind: "bake", what: data.kind };
    case "anim-edit":
      return { kind: "anim-edit", clipPath: data.clipPath, count: data.ops.length, ops: data.ops.slice(0, MAX_STORED_EDITS).map((o) => o.op) };
    case "values-edit":
      return {
        kind: "values-edit",
        target: data.kind,
        clipPath: data.clipPath ?? null,
        count: data.values.length,
        values: data.values.slice(0, MAX_STORED_EDITS).map((v) => ({ path: v.path, property: v.property, value: v.value, ...(v.remove ? { remove: true } : {}), ...(v.texture !== undefined ? { texture: v.texture } : {}) })),
        truncated: data.values.length > MAX_STORED_EDITS,
      };
    case "apply-edit":
      return {
        kind: "apply-edit",
        editCount: data.edits.length,
        edits: data.edits.slice(0, MAX_STORED_EDITS),
        truncated: data.edits.length > MAX_STORED_EDITS,
      };
    case "structural-edit":
      switch (data.op) {
        case "add-prefab":
          return {
            kind: "add-prefab",
            addPrefabPath: data.addPrefabPath,
            parentId: data.parentId,
          };
        case "delete-gameobject":
          return { kind: "delete-gameobject", targetId: data.targetId };
        case "gameobject-op":
          return { kind: "gameobject-op", action: data.action, count: data.targetIds?.length ?? 1 };
        case "revert-removed-gameobject":
          return {
            kind: "revert-removed-gameobject",
            instanceId: data.instanceId,
            assetId: data.assetId,
          };
        case "revert-removed-component":
          return {
            kind: "revert-removed-component",
            instanceId: data.instanceId,
            assetId: data.assetId,
          };
        case "add-component":
          return {
            kind: "add-component",
            targetId: data.targetId,
            typeId: data.typeId,
          };
        case "remove-component":
          return {
            kind: "remove-component",
            targetId: data.targetId,
            componentIndex: data.componentIndex,
            expectedTypeId: data.expectedTypeId,
          };
      }
      return null;
    case "upload-execute":
      return { kind: "upload-execute", buildTargets: data.buildTargets };
    case "upload-fix":
      return { kind: "upload-fix", issues: data.issues.slice(0, MAX_STORED_EDITS) };
    case "tool-adapter-run": {
      const adapter = getToolAdapter(data.adapterId);
      return {
        kind: "tool-adapter-run",
        adapterId: data.adapterId,
        stepCount: adapter?.steps.length ?? 0,
        writes: adapter?.writes ?? "",
      };
    }
    case "scene-save":
      return { kind: "scene-save" };
    case "undo-op":
      return { kind: "undo-op", action: data.action };
    case "editor-window-input":
      return {
        kind: "editor-window-input",
        windowId: data.windowId,
        events: data.events
          .slice(0, MAX_STORED_EDITS)
          .map((e) => ({ type: e.type, x: e.x, y: e.y })),
        truncated: data.events.length > MAX_STORED_EDITS,
      };
    case "history-revert": {
      // **書き戻す前の索引で数える**（これが「捨てた変更」の件数そのもの）
      const target = entries.find((e) => e.id === data.entryId);
      return {
        kind: "history-revert",
        targetEntryId: data.entryId,
        targetAt: target?.at ?? null,
        targetLabel: target?.label ?? null,
        discardedChanges: target ? countDiscardedChanges(entries, target) : 0,
      };
    }
    default:
      return null;
  }
}

/**
 * その操作の直前へ戻したときに失う変更の件数。
 *
 * **その操作自身も数に入る**（「この操作の直前に戻す」＝この操作の変更も無かったことになる）。
 * ファイルを1バイトも変えていない記録（失敗したジョブなど）は数えない。
 */
function countDiscardedChanges(entries: HistoryEntry[], target: HistoryEntry): number {
  const from = entries.findIndex((e) => e.id === target.id);
  if (from < 0) return 0;
  return entries
    .slice(from)
    .filter((e) => e.assetPath === target.assetPath && e.changed).length;
}

/**
 * 画面用の表示名。編集・構造変更はfrontendが付けたものをそのまま使い
 * （選択中のGameObject名を知っているのはfrontendだけ）、
 * アップロードはジョブのデータにあるアバター名を使う。
 */
function resolveLabel(data: AnyJobData): string | null {
  if (data.name === "upload-execute") return data.info?.name ?? null;
  const label = (data as { label?: string }).label;
  return label && label.trim() ? label : null;
}

function isRecorded(name: AnyJobData["name"]): name is HistoryJobName {
  return (
    name === "apply-edit" ||
    name === "structural-edit" ||
    name === "upload-execute" ||
    name === "upload-fix" ||
    name === "editor-window-input" ||
    name === "tool-adapter-run" ||
    name === "history-revert" ||
    name === "scene-save" ||
    name === "undo-op" ||
    name === "values-edit" ||
    name === "anim-edit" ||
    name === "bake" ||
    name === "animator-edit"
  );
}

/**
 * シーンの物の id（GlobalObjectId_V1-2-<シーンの GUID>-…）から、その物のシーンのパスを引く。
 * Assets の下の .unity.meta の guid を見る（見つからなければ null。結果は GUID ごとに覚える）
 */
const sceneByGuid = new Map<string, string | null>();
function sceneOfGlobalId(projectPath: string, id: string): string | null {
  const m = /^GlobalObjectId_V1-2-([0-9a-f]{32})-/.exec(id);
  if (!m) return null;
  const key = `${projectPath}|${m[1]}`;
  if (sceneByGuid.has(key)) return sceneByGuid.get(key) ?? null;
  let found: string | null = null;
  const walk = (dir: string, depth: number) => {
    if (found || depth > 12) return;
    let list: fs.Dirent[];
    try {
      list = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of list) {
      if (found) return;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs, depth + 1);
      else if (e.name.endsWith(".unity.meta")) {
        try {
          if (fs.readFileSync(abs, "utf-8").includes(`guid: ${m[1]}`))
            found = path.relative(projectPath, abs.slice(0, -".meta".length)).replace(/\\/g, "/");
        } catch {
          // 読めない .meta は飛ばす
        }
      }
    }
  };
  walk(path.join(projectPath, "Assets"), 0);
  sceneByGuid.set(key, found);
  return found;
}

/** プロジェクトルート外を指す指定は記録しない（files.ts と同じ境界チェック） */
function insideProject(projectPath: string, absPath: string): boolean {
  return isInside(projectPath, absPath, false);
}

function timestampId(at: Date, jobId: string): string {
  const iso = at.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  return `${iso}-${jobId}`;
}

// ---------------------------------------------------------------------------
// worker から呼ぶ2つ
// ---------------------------------------------------------------------------

/**
 * ジョブの実行前に、書き換わるファイルを控える。
 *
 * **履歴の失敗でユーザーの操作を失敗させない。** 控えが取れなかった場合も
 * エントリ自体は作り、理由を `snapshotError` に残して画面に出す
 * （黙って「戻せる」ふりをするのが一番まずい）。
 */
export function beginHistoryEntry(
  data: AnyJobData,
  jobId: string,
): PendingHistoryEntry | null {
  if (!isRecorded(data.name)) return null;
  // Undo の名前を聞くだけの問い合わせは何も書かない（記録すると Edit メニューを開くたびに履歴が増える）
  if (data.name === "undo-op" && data.action === "state") return null;

  const project = getCurrentProject();
  if (!project) return null;

  // 巻き戻しは「戻す先のエントリ」から対象ファイルと件数を引くので、索引を先に読む
  const existing = readIndex(project.id);

  const detail = buildDetail(data, existing);
  if (!detail) return null;

  const at = new Date();
  const id = timestampId(at, jobId);
  let assetPath = resolveAssetPath(data, existing);
  // 重ねて開いたシーン（Additive）の物を直したときは、その物のシーンを控える（Unity もそのシーンを保存する）
  if (data.name === "apply-edit" && !data.record && !data.prefabPath && data.targetId) {
    const own = sceneOfGlobalId(project.path, data.targetId);
    if (own) assetPath = own;
  }

  const entry: HistoryEntry = {
    id,
    jobId,
    at: at.toISOString(),
    job: data.name,
    assetPath,
    assetKind: assetPath
      ? assetPath.endsWith(".prefab")
        ? "prefab"
        : assetPath.endsWith(".anim")
          ? "clip"
          : assetPath.endsWith(".controller")
            ? "controller"
            : "scene"
      : null,
    detail,
    label: resolveLabel(data),
    snapshot: null,
    snapshotError: assetPath
      ? null
      : data.name === "history-revert"
        ? "The record to restore was not found (it may have fallen off the retention limit)"
        : "No target file was given (this operation lets Unity detect it, so the backend cannot tell what will be written)",
    sha256Before: null,
    sha256After: null,
    changed: false,
    chainBroken: false,
    state: "completed",
    error: null,
    ...((data as { assistantReplyId?: string }).assistantReplyId
      ? { replyId: (data as { assistantReplyId?: string }).assistantReplyId }
      : {}),
  };

  const pending: PendingHistoryEntry = {
    projectId: project.id,
    projectPath: project.path,
    entry,
    absPath: null,
  };

  if (!assetPath) return pending;

  try {
    const abs = path.resolve(project.path, assetPath);
    if (!insideProject(project.path, abs)) {
      entry.snapshotError = `It points outside the project: ${assetPath}`;
      return pending;
    }
    pending.absPath = abs;

    if (!fs.existsSync(abs)) {
      entry.snapshotError = `The file did not exist before the operation: ${assetPath}`;
      return pending;
    }

    entry.sha256Before = sha256File(abs);

    const dir = path.join(projectDir(project.id), "files");
    fs.mkdirSync(dir, { recursive: true });
    const snapshotRel = path.join("files", `${id}${path.extname(assetPath)}`);
    fs.copyFileSync(abs, path.join(projectDir(project.id), snapshotRel));
    entry.snapshot = snapshotRel;

    // 直前の同じファイルの記録と食い違えば、その間にunibridge以外からの変更があった
    const previous = existing
      .filter((e) => e.assetPath === assetPath && e.sha256After)
      .pop();
    if (previous && previous.sha256After !== entry.sha256Before) {
      entry.chainBroken = true;
    }
  } catch (e) {
    entry.snapshot = null;
    entry.snapshotError = `Could not create the snapshot: ${e}`;
    reportLog("history", `[History] 控えの作成に失敗: ${assetPath}: ${e}`, "error");
  }

  return pending;
}

/**
 * ジョブの実行後に、操作後のsha256を測ってエントリを確定させる。
 *
 * **失敗したジョブも記録する。** 「押したのに何も起きていない」ことが履歴で分かる方が
 * 正しく、`changed: false` は1バイトも書いていない証拠にもなる。
 */
export function finishHistoryEntry(
  pending: PendingHistoryEntry | null,
  outcome: { state: "completed" | "failed"; error?: string },
): void {
  if (!pending) return;

  const { entry } = pending;
  entry.state = outcome.state;
  entry.error = outcome.error ?? null;

  if (pending.absPath) {
    entry.sha256After = sha256File(pending.absPath);
  }
  entry.changed =
    entry.sha256Before !== null &&
    entry.sha256After !== null &&
    entry.sha256Before !== entry.sha256After;

  try {
    const entries = readIndex(pending.projectId);
    entries.push(entry);
    writeIndex(pending.projectId, pruneEntries(pending.projectId, entries));
  } catch (e) {
    reportLog("history", `[History] 履歴の記録に失敗: ${entry.id}: ${e}`, "error");
  }
}

// ---------------------------------------------------------------------------
// 読み出し（routes/history.ts から）
// ---------------------------------------------------------------------------

/**
 * その行から巻き戻せるか（T2）。**判定はbackendが持つ。**
 *
 * frontendが `snapshot` の有無だけで推測すると、控えのファイルが実際には
 * 消えている場合（保持数の上限超過）や対象ファイルが消えている場合に、
 * **押せるふりをする**ことになる。
 */
export type HistoryRevertability = {
  canRevert: boolean;
  /** 巻き戻せない理由（canRevert=false のときだけ）。押せないボタンを黙って置かない */
  blockedReason: string | null;
  /** frontendが訳すためのコード（`blockedReason` はその落ちどころ） */
  blockedCode?: ApiErrorCode;
  blockedParams?: ApiErrorParams;
  /** 巻き戻すと失う変更の件数（**その操作自身も含む**） */
  discardedChanges: number;
  /** 失う変更の中に、unibridge以外からの変更をまたぐものがある */
  discardedChainBroken: boolean;
  /** いまの現物が履歴の最後の記録と食い違う＝控えの無い変更が混ざっている */
  driftedNow: boolean;
  /** いまの現物がこの控えと同一（＝戻す意味がない） */
  alreadyAtThisState: boolean;
};

export type HistoryListResult = {
  projectId: string;
  /** 新しい順 */
  entries: HistoryEntry[];
  /**
   * 履歴に出てくる各ファイルの**いまの** sha256（消えていれば null）。
   * 「履歴の最後の状態と現物が一致しているか」を画面で言うために返す
   */
  current: Record<string, string | null>;
  /** エントリidごとの「巻き戻せるか」（T2） */
  revert: Record<string, HistoryRevertability>;
  /** 保持数の上限（画面に出す） */
  maxEntries: number;
};

/**
 * 1件分の「巻き戻せるか」を組み立てる。
 *
 * **止めるのは4つだけ**（控えが無い / 控えのファイルが消えた / 対象ファイルが無い /
 * すでにその状態）。`chainBroken` と現物のずれは**警告して進める**
 * ——巻き戻しが要るのはまさに状態が壊れているときなので、そこで止めるのは本末転倒
 * （2026-08-06、ユーザー決定）。
 */
function describeRevertability(
  projectId: string,
  all: HistoryEntry[],
  entry: HistoryEntry,
  currentSha: string | null,
): HistoryRevertability {
  const from = all.findIndex((e) => e.id === entry.id);
  const after = from < 0 ? [] : all.slice(from).filter((e) => e.assetPath === entry.assetPath);

  // そのファイルのいちばん新しい「操作後」の記録と現物を突き合わせる
  const newestAfter = all
    .filter((e) => e.assetPath === entry.assetPath && e.sha256After)
    .pop()?.sha256After;

  const base: Omit<HistoryRevertability, "canRevert" | "blockedReason"> = {
    discardedChanges: after.filter((e) => e.changed).length,
    discardedChainBroken: after.some((e) => e.chainBroken),
    driftedNow:
      currentSha !== null && newestAfter !== undefined && currentSha !== newestAfter,
    alreadyAtThisState: currentSha !== null && currentSha === entry.sha256Before,
  };

  /**
   * 断る理由は**コードで返す**（S9）。`blockedReason` は英語の落ちどころで、
   * 画面に出るのはfrontendが訳した方（`error.<code>` を引く）。
   * 理由は**それだけで読める短い文**にする（画面側が「巻き戻せません: 」を付ける）
   */
  const blocked = (
    code: ApiErrorCode,
    params?: ApiErrorParams,
  ): HistoryRevertability => ({
    ...base,
    canRevert: false,
    blockedReason: apiError(code, params).error,
    blockedCode: code,
    blockedParams: params,
  });

  if (!entry.snapshot) {
    return blocked("revert_no_snapshot", {
      detail: entry.snapshotError ?? "no reason was recorded",
    });
  }
  if (!fs.existsSync(path.join(projectDir(projectId), entry.snapshot))) {
    return blocked("revert_snapshot_gone");
  }
  if (currentSha === null) {
    // 書き戻すと `.meta` が再生成され、GUIDが変わって参照が壊れる
    return blocked("revert_file_missing", { path: entry.assetPath ?? "" });
  }
  if (base.alreadyAtThisState) {
    return blocked("revert_already_at_state");
  }

  return { ...base, canRevert: true, blockedReason: null };
}

export function listHistory(projectId: string, projectPath: string, limit: number): HistoryListResult {
  const all = readIndex(projectId);
  const entries = all.slice(Math.max(0, all.length - limit)).reverse();

  const current: Record<string, string | null> = {};
  for (const e of entries) {
    if (!e.assetPath || e.assetPath in current) continue;
    const abs = path.resolve(projectPath, e.assetPath);
    current[e.assetPath] = insideProject(projectPath, abs) ? sha256File(abs) : null;
  }

  const revert: Record<string, HistoryRevertability> = {};
  for (const e of entries) {
    // **件数と食い違いは索引の全件で数える**（表示の上限で切った分は見えないだけ）
    revert[e.id] = describeRevertability(
      projectId,
      all,
      e,
      e.assetPath ? (current[e.assetPath] ?? null) : null,
    );
  }

  return { projectId, entries, current, revert, maxEntries: config.historyMaxEntries };
}

// ---------------------------------------------------------------------------
// 巻き戻し（T2）
// ---------------------------------------------------------------------------

export type RevertPlan = {
  entry: HistoryEntry;
  assetPath: string;
  /** 対象ファイルの絶対パス */
  absPath: string;
  /** 控えの絶対パス */
  snapshotAbs: string;
  currentSha256: string;
  revertability: HistoryRevertability;
};

/** 巻き戻しが成立するかを確かめる。成立しない場合は理由を持つ Error を投げる */
export function planRevert(
  projectId: string,
  projectPath: string,
  entryId: string,
): RevertPlan {
  const all = readIndex(projectId);
  const entry = all.find((e) => e.id === entryId);
  if (!entry) {
    throw new CodedError("revert_entry_gone");
  }
  if (!entry.assetPath) {
    throw new CodedError("revert_no_asset_path", {
      detail: entry.snapshotError ?? "",
    });
  }

  const abs = path.resolve(projectPath, entry.assetPath);
  if (!insideProject(projectPath, abs)) {
    throw new CodedError("revert_outside_project", { path: entry.assetPath ?? "" });
  }

  const revertability = describeRevertability(projectId, all, entry, sha256File(abs));
  if (!revertability.canRevert) {
    throw new CodedError("revert_blocked", { reason: revertability.blockedReason ?? "" });
  }

  return {
    entry,
    assetPath: entry.assetPath,
    absPath: abs,
    // canRevert が立っている時点で控えも現物も存在する（describeRevertability が確認済み）
    snapshotAbs: path.join(projectDir(projectId), entry.snapshot as string),
    currentSha256: sha256File(abs) as string,
    revertability,
  };
}

/**
 * 控えたファイルを対象のパスへ書き戻す。**Unityは起動しない。**
 *
 * `expectedCurrentSha256` は**押した時点で画面が見ていた現物**のsha256。
 * ジョブは順番待ちをするので、押してから実行されるまでの間に別の操作が挟まりうる。
 * 食い違ったまま進めると**ユーザーが見ていない変更**を消すことになるので、
 * ここで止める。
 *
 * 一時ファイル + rename は使わない。`Assets` の中に一時ファイルを作ると
 * `.meta` が生えるため（T1のH6・H13が実証しているのも直接の上書きの方）。
 */
export function revertToEntry(
  entryId: string,
  expectedCurrentSha256: string | null,
): { assetPath: string; restoredSha256: string; discardedChanges: number } {
  const project = getCurrentProject();
  if (!project) throw new CodedError("project_not_open");

  const plan = planRevert(project.id, project.path, entryId);

  if (expectedCurrentSha256 !== plan.currentSha256) {
    throw new CodedError("revert_stale_view", { path: plan.assetPath });
  }

  fs.copyFileSync(plan.snapshotAbs, plan.absPath);

  const restored = sha256File(plan.absPath);
  if (restored === null) {
    throw new CodedError("revert_reread_failed", { path: plan.assetPath });
  }
  if (restored !== plan.entry.sha256Before) {
    // 控えのsha256は記録と一致するはず。ずれたら黙って成功にしない
    throw new CodedError("revert_sha_mismatch", {
      // 記録が無いケースは上の revertability で弾かれているが、
      // 型としては null を取りうるので落とさずに済む形にしておく
      expected: plan.entry.sha256Before ?? "-",
      actual: restored,
    });
  }

  return {
    assetPath: plan.assetPath,
    restoredSha256: restored,
    discardedChanges: plan.revertability.discardedChanges,
  };
}

/**
 * Claude の1回の返答ぶんをまとめて戻す計画。返答が触ったファイルごとに、その返答の最初の操作の直前へ戻す。
 * ★同じファイルを、その返答のあとに別の操作（本人の手・別の返答）が書き換えていたら戻さない
 *   （戻すとその変更も消える）。何が挟まっているかを返して、本人に選んでもらう
 */
export function planReplyRevert(
  projectId: string,
  projectPath: string,
  replyId: string,
): { files: { entryId: string; assetPath: string; currentSha256: string; count: number }[] } {
  const all = readIndex(projectId);
  const mine = all.filter((e) => e.replyId === replyId && e.state === "completed" && e.changed && e.assetPath);
  if (!mine.length) throw new CodedError("revert_reply_nothing");
  const byFile = new Map<string, HistoryEntry[]>();
  for (const e of mine) {
    const l = byFile.get(e.assetPath!) ?? [];
    l.push(e);
    byFile.set(e.assetPath!, l);
  }
  const files: { entryId: string; assetPath: string; currentSha256: string; count: number }[] = [];
  for (const [assetPath, list] of byFile) {
    const first = list.reduce((a, b) => (a.id < b.id ? a : b));
    const others = all.filter((e) => e.assetPath === assetPath && e.id > first.id && e.replyId !== replyId && e.changed);
    if (others.length) {
      throw new CodedError("revert_reply_blocked", {
        path: assetPath,
        others: others.map((e) => e.label ?? e.job).slice(0, 5).join(", "),
      });
    }
    const plan = planRevert(projectId, projectPath, first.id);
    files.push({ entryId: first.id, assetPath, currentSha256: plan.currentSha256, count: list.length });
  }
  return { files };
}

/** 控えたファイルの絶対パスを返す（存在しなければ null） */
export function snapshotAbsPath(projectId: string, entryId: string): string | null {
  const entry = readIndex(projectId).find((e) => e.id === entryId);
  if (!entry?.snapshot) return null;
  const abs = path.join(projectDir(projectId), entry.snapshot);
  return fs.existsSync(abs) ? abs : null;
}
