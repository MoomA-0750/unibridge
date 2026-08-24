import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { getCurrentProject } from "../projects/manager.js";
import { reportLog } from "../logs/bus.js";
import type { ToolAdapterOutcomeRecord, ToolAdapterRunResult } from "@unibridge/shared";

// ---------------------------------------------------------------------------
// 「このレシピをこのモードで実行したら何が起きたか」の記録（L4 / D26）
//
// `menus/outcomes.ts` と同じ考え方で、**別のファイル**に溜める。
// 一緒にしないのは、キーが違う（メニューはパス、レシピはid）ことと、
// レシピには**申告（`writes`）がある**——つまり
// 「申告より広く書き換えたか」という、メニューには存在しない観測項目があるため。
//
// **履歴（history/store.ts）とは役割が別。** 履歴は戻すためのもので、
// ここは「次に押す前の判断材料」を溜めるだけ。巻き戻しには使わない。
// ---------------------------------------------------------------------------

function outcomesPath(projectId: string): string {
  return path.join(config.historyDir, projectId, "adapter-outcomes.json");
}

/** `mode` と `id` の両方でキーにする。区切りはidに出てこないタブ */
function keyOf(record: Pick<ToolAdapterOutcomeRecord, "id" | "mode">): string {
  return `${record.mode}\t${record.id}`;
}

function readAll(projectId: string): ToolAdapterOutcomeRecord[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(outcomesPath(projectId), "utf-8")) as unknown;
    return Array.isArray(parsed) ? (parsed as ToolAdapterOutcomeRecord[]) : [];
  } catch {
    // まだ無い・壊れている。どちらも「記録が無い」として扱う
    return [];
  }
}

function writeAll(projectId: string, records: ToolAdapterOutcomeRecord[]): void {
  const dir = path.join(config.historyDir, projectId);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `adapter-outcomes.json.tmp-${process.pid}`);
  fs.writeFileSync(tmp, JSON.stringify(records, null, 2), "utf-8");
  fs.renameSync(tmp, outcomesPath(projectId));
}

export function listToolAdapterOutcomes(): ToolAdapterOutcomeRecord[] {
  const project = getCurrentProject();
  if (!project) return [];
  return readAll(project.id).sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

/**
 * 1回の実行結果を畳み込む。
 *
 * **`ever*` は一度立ったら下ろさない**（`menus/outcomes.ts` と同じ）。
 * 「前回は `Assets` に何も作らなかった」は「作らないレシピだ」を意味しない。
 * 警告として使う以上、危険側に倒れたままにしておくのが正しい。
 *
 * **失敗させない。** これは観測の蓄積であって実行の一部ではない。
 * 記録が取れなかったからといって、成功した実行を失敗として報告する理由は無い。
 */
export function recordToolAdapterOutcome(result: ToolAdapterRunResult): void {
  const project = getCurrentProject();
  if (!project) return;

  try {
    const records = readAll(project.id);
    const key = keyOf({ id: result.adapterId, mode: result.mode });
    const prev = records.find((r) => keyOf(r) === key);

    const next: ToolAdapterOutcomeRecord = {
      id: result.adapterId,
      mode: result.mode,
      lastAt: new Date().toISOString(),
      runs: (prev?.runs ?? 0) + 1,
      lastCompletedSteps: result.completedSteps,
      lastTotalSteps: result.steps.length,
      lastFailedStep: result.failedStep,
      everExceededDeclaration:
        (prev?.everExceededDeclaration ?? false) || result.exceededDeclaration,
      everCreatedAssets: (prev?.everCreatedAssets ?? false) || result.createdAssets.length > 0,
      everAddedSceneRoots:
        (prev?.everAddedSceneRoots ?? false) || result.addedSceneRoots.length > 0,
      everEnteredPlayMode: (prev?.everEnteredPlayMode ?? false) || result.playModeEntered,
    };

    writeAll(project.id, [...records.filter((r) => keyOf(r) !== key), next]);
  } catch (e) {
    reportLog("unity", `[ToolAdapters] 実行結果の記録に失敗しました: ${String(e)}`, "error");
  }
}
