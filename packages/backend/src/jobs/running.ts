import { unityQueue } from "./queue.js";
import type { AnyJobData, JobName } from "./types.js";

// ---------------------------------------------------------------------------
// 動いている（待っている）ジョブを探す・同じものを二重に積まない。
//
// ★画面は押した結果をメモリでしか追っていなかったので、ページを更新すると進み具合も結果も消え、
//   ボタンがまた押せた。押すとメニューの実行・レシピ・取り込みなどが二重に走る（コンポーネントが
//   2つ付く等）。そこで:
//   - 積むときに「同じもの」の目印（runKey）を付け、同じ目印のものが走っていれば新しく積まずにそれを返す
//   - 画面は開いたときに `GET /api/jobs/running` で走っているものを探して、続きから追う
//   別の端末から開いても同じように見つかる。
// ---------------------------------------------------------------------------

/** 画面に返してよいジョブ（データに秘密が無いもの）。ログインは含めない（トークンを持つ） */
export const RESUMABLE_JOB_NAMES: readonly JobName[] = [
  "menu-run",
  "tool-adapter-run",
  "package-import",
  "upload-update-info",
  "upload-fix",
  "upload-check",
  "upload-list-avatars",
] as const;

export type RunningJob = {
  id: string;
  name: JobName;
  state: "active" | "waiting";
  /** 同じものかどうかの目印（メニューのパス、取り込む包みの場所など） */
  runKey: string;
  timestamp: number;
  /** 画面が出し分けに使う最小限の中身 */
  data: Record<string, unknown>;
};

/** 画面に返す中身（必要なものだけ） */
function visibleData(data: AnyJobData): Record<string, unknown> {
  const d = data as unknown as Record<string, unknown>;
  switch (data.name) {
    case "menu-run":
      return { menuPath: d.menuPath };
    case "tool-adapter-run":
      return { adapterId: d.adapterId, targetId: d.targetId, label: d.label };
    case "package-import":
      return { packageName: d.packageName, sourcePath: d.sourcePath };
    case "upload-update-info":
      return { avatarId: d.avatarId };
    case "upload-fix":
    case "upload-check":
      return { scenePath: d.scenePath, targetId: d.targetId };
    default:
      return {};
  }
}

export async function listRunningJobs(names: readonly JobName[] = RESUMABLE_JOB_NAMES): Promise<RunningJob[]> {
  const [active, waiting] = await Promise.all([unityQueue.getActive(), unityQueue.getWaiting()]);
  const out: RunningJob[] = [];
  for (const [state, jobs] of [["active", active], ["waiting", waiting]] as const) {
    for (const j of jobs) {
      if (!j?.data || !names.includes(j.data.name)) continue;
      out.push({
        id: String(j.id),
        name: j.data.name,
        state,
        runKey: String((j.data as { runKey?: string }).runKey ?? ""),
        timestamp: j.timestamp,
        data: visibleData(j.data),
      });
    }
  }
  return out.sort((a, b) => a.timestamp - b.timestamp);
}

/** 同じ目印で走っている（待っている）ジョブがあれば、その番号 */
export async function findRunningJob(name: JobName, runKey: string): Promise<string | null> {
  const running = await listRunningJobs([name]);
  return running.find((j) => j.runKey === runKey)?.id ?? null;
}

/**
 * 同じ目印のものが走っていなければ積む。走っていればそれを返す（`existing: true`）。
 * ★確かめてから積むまでの間に同じものが来ると2つになりうるが、画面からの押し直し（人の速さ）には十分
 */
export async function addUnlessRunning<T extends AnyJobData>(
  data: T,
  runKey: string,
): Promise<{ id: string; existing: boolean }> {
  const found = await findRunningJob(data.name, runKey);
  if (found) return { id: found, existing: true };
  const job = await unityQueue.add(data.name, { ...data, runKey } as never);
  return { id: String(job.id), existing: false };
}
