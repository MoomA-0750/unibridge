import crypto from "crypto";
import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { getCurrentProject } from "../projects/manager.js";
import type { AnyJobData } from "../jobs/types.js";

// ---------------------------------------------------------------------------
// 操作履歴の記録（T1: 記録と表示。巻き戻しはT2）
//
// **方式は「操作のたびに、書き換わるファイルをコピーで控える」。**
// 削除の逆操作を実装する方式は採らない（素のGameObjectを子・全コンポーネントごと
// 作り直すのは実質不可能）。検証のたびに手作業でやってきたこと
// （Assetsの外へコピー → sha256で復元）をbackendに任せているだけ。
//
// 成立の根拠（すべて実測済み・dev/active/operation-history/context.md 1章）:
//   - 書き込む操作は全部ジョブを通り、**ジョブのデータに対象ファイルが入っている**
//   - ファイルが小さい（シーン11.8KB、最大のPrefabで160.7KB、全10本で1.1MB）
//   - 常駐Unityを動かしたまま控えから戻しても、次のジョブはディスクから読み直す
//
// 置き場所は PROJECTS_ROOT 直下の隠しディレクトリ（config.historyDir）。
// **Unityプロジェクトの中には置かない**（`.meta` が生える）。
// ---------------------------------------------------------------------------

/** 履歴に残すジョブ種別 */
export type HistoryJobName = "apply-edit" | "structural-edit" | "upload-execute";

export type HistoryDetail =
  | {
      kind: "apply-edit";
      editCount: number;
      /** 表示用。多すぎる場合は切り詰める（truncated が立つ） */
      edits: { componentIndex: number; path: string; type: string; value: string }[];
      truncated: boolean;
    }
  | { kind: "add-prefab"; addPrefabPath: string; parentId: string }
  | { kind: "delete-gameobject"; targetId: string }
  | { kind: "upload-execute"; buildTargets: string[] };

export type HistoryEntry = {
  /** `<タイムスタンプ>-<jobId>`。文字列としてソートすると時系列になる */
  id: string;
  jobId: string;
  /** 操作を開始した時刻（ISO8601） */
  at: string;
  job: HistoryJobName;
  /** プロジェクト相対パス。null = 対象ファイルを特定できなかった */
  assetPath: string | null;
  assetKind: "scene" | "prefab" | null;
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

export function sha256File(absPath: string): string | null {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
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
      console.error(`[History] 控えの削除に失敗: ${e.snapshot}: ${err}`);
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
function resolveAssetPath(data: AnyJobData): string | null {
  switch (data.name) {
    case "apply-edit":
    case "structural-edit":
      return data.prefabPath ?? data.scenePath ?? null;
    case "upload-execute":
      // 成功時に blueprintId をシーンへ書き込む（見落としやすい副作用）
      return data.scenePath ?? null;
    default:
      return null;
  }
}

function buildDetail(data: AnyJobData): HistoryDetail | null {
  switch (data.name) {
    case "apply-edit":
      return {
        kind: "apply-edit",
        editCount: data.edits.length,
        edits: data.edits.slice(0, MAX_STORED_EDITS),
        truncated: data.edits.length > MAX_STORED_EDITS,
      };
    case "structural-edit":
      return data.op === "add-prefab"
        ? { kind: "add-prefab", addPrefabPath: data.addPrefabPath, parentId: data.parentId }
        : { kind: "delete-gameobject", targetId: data.targetId };
    case "upload-execute":
      return { kind: "upload-execute", buildTargets: data.buildTargets };
    default:
      return null;
  }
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
  return name === "apply-edit" || name === "structural-edit" || name === "upload-execute";
}

/** プロジェクトルート外を指す指定は記録しない（files.ts と同じ境界チェック） */
function insideProject(projectPath: string, absPath: string): boolean {
  const rel = path.relative(projectPath, absPath);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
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

  const detail = buildDetail(data);
  if (!detail) return null;

  const project = getCurrentProject();
  if (!project) return null;

  const at = new Date();
  const id = timestampId(at, jobId);
  const assetPath = resolveAssetPath(data);

  const entry: HistoryEntry = {
    id,
    jobId,
    at: at.toISOString(),
    job: data.name,
    assetPath,
    assetKind: assetPath ? (assetPath.endsWith(".prefab") ? "prefab" : "scene") : null,
    detail,
    label: resolveLabel(data),
    snapshot: null,
    snapshotError: assetPath
      ? null
      : "対象ファイルが指定されていません（Unity側の自動検出に任せる操作のため、何を書き換えるかbackendからは確定できません）",
    sha256Before: null,
    sha256After: null,
    changed: false,
    chainBroken: false,
    state: "completed",
    error: null,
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
      entry.snapshotError = `プロジェクトの外を指しています: ${assetPath}`;
      return pending;
    }
    pending.absPath = abs;

    if (!fs.existsSync(abs)) {
      entry.snapshotError = `操作前にファイルが存在しませんでした: ${assetPath}`;
      return pending;
    }

    entry.sha256Before = sha256File(abs);

    const dir = path.join(projectDir(project.id), "files");
    fs.mkdirSync(dir, { recursive: true });
    const snapshotRel = path.join("files", `${id}${path.extname(assetPath)}`);
    fs.copyFileSync(abs, path.join(projectDir(project.id), snapshotRel));
    entry.snapshot = snapshotRel;

    // 直前の同じファイルの記録と食い違えば、その間にunibridge以外からの変更があった
    const previous = readIndex(project.id)
      .filter((e) => e.assetPath === assetPath && e.sha256After)
      .pop();
    if (previous && previous.sha256After !== entry.sha256Before) {
      entry.chainBroken = true;
    }
  } catch (e) {
    entry.snapshot = null;
    entry.snapshotError = `控えの作成に失敗しました: ${e}`;
    console.error(`[History] 控えの作成に失敗: ${assetPath}: ${e}`);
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
    console.error(`[History] 履歴の記録に失敗: ${entry.id}: ${e}`);
  }
}

// ---------------------------------------------------------------------------
// 読み出し（routes/history.ts から）
// ---------------------------------------------------------------------------

export type HistoryListResult = {
  projectId: string;
  /** 新しい順 */
  entries: HistoryEntry[];
  /**
   * 履歴に出てくる各ファイルの**いまの** sha256（消えていれば null）。
   * 「履歴の最後の状態と現物が一致しているか」を画面で言うために返す
   */
  current: Record<string, string | null>;
  /** 保持数の上限（画面に出す） */
  maxEntries: number;
};

export function listHistory(projectId: string, projectPath: string, limit: number): HistoryListResult {
  const all = readIndex(projectId);
  const entries = all.slice(Math.max(0, all.length - limit)).reverse();

  const current: Record<string, string | null> = {};
  for (const e of entries) {
    if (!e.assetPath || e.assetPath in current) continue;
    const abs = path.resolve(projectPath, e.assetPath);
    current[e.assetPath] = insideProject(projectPath, abs) ? sha256File(abs) : null;
  }

  return { projectId, entries, current, maxEntries: config.historyMaxEntries };
}

/** 控えたファイルの絶対パスを返す（存在しなければ null） */
export function snapshotAbsPath(projectId: string, entryId: string): string | null {
  const entry = readIndex(projectId).find((e) => e.id === entryId);
  if (!entry?.snapshot) return null;
  const abs = path.join(projectDir(projectId), entry.snapshot);
  return fs.existsSync(abs) ? abs : null;
}
