import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { getCurrentProject } from "../projects/manager.js";
import { reportLog } from "../logs/bus.js";
import type { MenuOutcomeRecord, MenuRunResult } from "@unibridge/shared";

// ---------------------------------------------------------------------------
// 「この項目をこのモードで実行したら何が起きたか」の記録（D10''）
//
// **履歴（history/store.ts）には載せない。** 履歴は「1つのファイルの控えを取って
// 書き戻せる」ための仕組みで、メニュー実行はそこに当てはまらない:
//
//   - Unity側はシーンを保存しない。だから対象ファイルは1バイトも変わらず、
//     履歴に載せると `changed: false` の記録が並ぶ
//   - なのに `Assets` 側には生成物が残る。**戻せないものを「戻せる」の棚に
//     置くことになる**——これは無いより悪い
//
// 代わりにここは「振る舞いの観測結果」だけを溜める。巻き戻しには使わない。
//
// **`mode` をキーに含めるのが要点**（plan.md D10''）。batchmodeのモーダルは
// 固まらずすべて否定側に倒れる（findings F13）が、GUIモードでは本物のモーダルが
// 出て誰も押せない。batchで「安全」と記録した項目が、L3でGUIを入れた後に
// 「無反応で固まる」の原因になる。後からキーを足すと過去の記録が全部
// どちらのモードのものか分からなくなるので、最初から分けておく。
// ---------------------------------------------------------------------------

function outcomesPath(projectId: string): string {
  return path.join(config.historyDir, projectId, "menu-outcomes.json");
}

/** `mode` と `path` の両方でキーにする。区切りはパスに出てこないタブ */
function keyOf(record: Pick<MenuOutcomeRecord, "path" | "mode">): string {
  return `${record.mode}\t${record.path}`;
}

function readAll(projectId: string): MenuOutcomeRecord[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(outcomesPath(projectId), "utf-8")) as unknown;
    return Array.isArray(parsed) ? (parsed as MenuOutcomeRecord[]) : [];
  } catch {
    // まだ無い・壊れている。どちらも「記録が無い」として扱う。
    // ここで例外を投げると、記録のためにメニュー実行そのものが失敗する
    return [];
  }
}

function writeAll(projectId: string, records: MenuOutcomeRecord[]): void {
  const dir = path.join(config.historyDir, projectId);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `menu-outcomes.json.tmp-${process.pid}`);
  fs.writeFileSync(tmp, JSON.stringify(records, null, 2), "utf-8");
  fs.renameSync(tmp, outcomesPath(projectId));
}

/** 今のプロジェクトの記録を全部返す（新しい順） */
export function listMenuOutcomes(): MenuOutcomeRecord[] {
  const project = getCurrentProject();
  if (!project) return [];
  return readAll(project.id).sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

/**
 * 1回の実行結果を畳み込む。
 *
 * **`ever*` は一度立ったら下ろさない。** 「前回は何も作らなかった」は
 * 「作らない項目だ」を意味しない（選択や状態しだいで変わる）。
 * 警告として使う以上、**危険側に倒れたまま**にしておくのが正しい。
 */
export function recordMenuOutcome(result: MenuRunResult): void {
  const project = getCurrentProject();
  if (!project) return;

  try {
    const records = readAll(project.id);
    const key = keyOf({ path: result.menuPath, mode: result.mode });
    const prev = records.find((r) => keyOf(r) === key);

    const next: MenuOutcomeRecord = {
      path: result.menuPath,
      mode: result.mode,
      lastAt: new Date().toISOString(),
      runs: (prev?.runs ?? 0) + 1,
      lastFailureCode: result.failureCode,
      lastErrorCount: result.errors.length,
      lastElapsedMs: result.elapsedMs,
      everCreatedAssets: (prev?.everCreatedAssets ?? false) || result.createdAssets.length > 0,
      everAddedSceneRoots:
        (prev?.everAddedSceneRoots ?? false) || result.addedSceneRoots.length > 0,
      everEnteredPlayMode: (prev?.everEnteredPlayMode ?? false) || result.playModeEntered,
    };

    writeAll(project.id, [...records.filter((r) => keyOf(r) !== key), next]);
  } catch (e) {
    // **記録に失敗しても実行そのものは成功している。**握りつぶさずログには出す
    reportLog("unity", `[Menus] 実行結果の記録に失敗しました: ${String(e)}`, "error");
  }
}
