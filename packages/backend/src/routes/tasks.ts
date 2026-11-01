import { Hono } from "hono";
import { unityQueue } from "../jobs/queue.js";
import type { AnyJobData } from "../jobs/types.js";
import { listOperations } from "../operations.js";
import { browserSession } from "../browser/session.js";
import { listTasks } from "../tasks/registry.js";
import { loadSession, runningSessionId } from "../assistant/claude.js";

// ---------------------------------------------------------------------------
// GET /api/tasks — 裏で動いている仕事をまとめて返す（右上の Unity の状態から開く一覧）
//
// 仕事は4つの所にばらばらにある:
//   - Unity の仕事の列（取り込み・アップロード・メニューの実行・Hierarchy の読み込みなど）
//   - 列を通さない長い操作（VPM・Git・プロジェクトの作成。`operations.ts`）
//   - backend の中の短い仕事（zip の展開。`tasks/registry.ts`）
//   - 画面の中のブラウザのダウンロード
// どれもダイアログやパネルを閉じても進むが、閉じると様子が見えなくなっていた
// ---------------------------------------------------------------------------

export const tasksRouter = new Hono();

/**
 * 人が頼んだのではなく、画面が自分で読みに行く短い仕事。走っている間は出すが、
 * 数には入れず、終わったものの一覧にも出さない（並び替えのたびに何十件も並ぶ）
 */
export const QUIET_JOBS = new Set([
  "hierarchy-dump",
  "inspector-dump",
  "menu-items",
  "component-types",
  "editor-window-input",
  "list-scenes",
  "asset-refresh",
  "upload-list-avatars",
  // Scene の自動の撮影（開いたとき・変えたあと）
  "screenshot",
]);

/** 画面が自分で頼む仕事か（元に戻すの「次に戻す操作の名前」を聞くだけのものも含む） */
export function isQuietJob(data: AnyJobData): boolean {
  if (QUIET_JOBS.has(data.name)) return true;
  return data.name === "undo-op" && (data as { action?: string }).action === "state";
}

/** 終わったものを残す時間 */
const RECENT_MS = 30 * 60 * 1000;

/** 画面に出してよい中身だけ（ログインのトークンなどは出さない） */
function jobDetail(data: AnyJobData): string | null {
  const d = data as unknown as Record<string, unknown>;
  const pick = (k: string) => (typeof d[k] === "string" && d[k] ? String(d[k]) : null);
  switch (data.name) {
    case "package-import":
      return pick("packageName") ?? pick("sourcePath");
    case "menu-run":
      return pick("menuPath");
    case "tool-adapter-run":
      return pick("label") ?? pick("adapterId");
    case "fbx-import":
      return pick("fileName") ?? pick("filePath");
    case "vrchat-login":
      return null;
    default:
      return pick("label") ?? (pick("scenePath")?.split("/").pop() ?? null);
  }
}

type Job = Awaited<ReturnType<typeof unityQueue.getActive>>[number];

async function lastLog(id: string): Promise<string | null> {
  try {
    const { logs } = await unityQueue.getJobLogs(id, -1, -1);
    return logs[logs.length - 1] ?? null;
  } catch {
    return null;
  }
}

/** 取り込みの件数（Unity のログの「Importing N items」） */
async function importingCount(id: string): Promise<number | null> {
  try {
    const { logs } = await unityQueue.getJobLogs(id, 0, -1);
    for (const l of logs) {
      const m = /Importing (\d+) items/.exec(l);
      if (m) return Number(m[1]);
    }
  } catch {
    // 読めなければ出さない
  }
  return null;
}

export type BackgroundCounts = { running: number };

/** 人が頼んだ仕事のうち、走っている（待っている）ものの数。右上の状態に添える */
export async function countBackground(): Promise<number> {
  const [active, waiting] = await Promise.all([unityQueue.getActive(), unityQueue.getWaiting()]);
  const jobs = [...active, ...waiting].filter((j) => j?.data && !isQuietJob(j.data)).length;
  const ops = listOperations().filter((o) => o.finishedAt === null).length;
  const local = listTasks().filter((t) => t.state === "running").length;
  const downloads = browserSession.activeDownloads().filter((d) => d.state === "inProgress").length;
  const assistant = runningSessionId() ? 1 : 0;
  return jobs + ops + local + downloads + assistant;
}

tasksRouter.get("/", async (c) => {
  const now = Date.now();
  const [active, waiting, completed, failed] = await Promise.all([
    unityQueue.getActive(),
    unityQueue.getWaiting(),
    unityQueue.getCompleted(0, 30),
    unityQueue.getFailed(0, 30),
  ]);
  const view = async (j: Job, state: "active" | "waiting" | "completed" | "failed") => ({
    id: String(j.id),
    name: j.data.name,
    state,
    quiet: isQuietJob(j.data),
    detail: jobDetail(j.data),
    queuedAt: j.timestamp,
    startedAt: j.processedOn ?? null,
    finishedAt: j.finishedOn ?? null,
    error: state === "failed" ? (j.failedReason ?? null) : null,
    // 走っているものだけ、いま何をしているか（Unity のログの最後の行）
    lastLog: state === "active" ? await lastLog(String(j.id)) : null,
    importing: state === "active" && j.data.name === "package-import" ? await importingCount(String(j.id)) : null,
  });
  const recent = [...completed, ...failed]
      .filter((j) => j?.data && !isQuietJob(j.data) && j.finishedOn && now - j.finishedOn < RECENT_MS)
    .sort((a, b) => (b.finishedOn ?? 0) - (a.finishedOn ?? 0))
    .slice(0, 15);
  const sid = runningSessionId();
  return c.json({
    jobs: [
      ...(await Promise.all(active.filter((j) => j?.data).map((j) => view(j, "active")))),
      ...(await Promise.all(waiting.filter((j) => j?.data).map((j) => view(j, "waiting")))),
    ],
    recentJobs: await Promise.all(recent.map((j) => view(j, failed.includes(j) ? "failed" : "completed"))),
    operations: listOperations()
      .filter((o) => o.finishedAt === null || now - o.finishedAt < RECENT_MS)
      .map((o) => ({
        id: o.id,
        kind: o.kind,
        label: o.label,
        startedAt: o.startedAt,
        finishedAt: o.finishedAt,
        ok: o.finishedAt === null ? null : (o.done as { success?: boolean } | null)?.success === true,
        error: (o.done as { error?: string } | null)?.error ?? null,
      })),
    tasks: listTasks(),
    downloads: browserSession.activeDownloads(),
    assistant: sid ? { sessionId: sid, title: loadSession(sid)?.title ?? "" } : null,
  });
});
