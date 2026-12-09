import { Hono } from "hono";
import { Job as BullJob, type Queue } from "bullmq";
import { redis } from "../redis.js";
import { peekQueue, queueKeys, scopedQueues, unityQueue } from "../jobs/queue.js";
import type { AnyJobData } from "../jobs/types.js";
import { isQuietJob } from "../jobs/quiet.js";
import { listOperations } from "../operations.js";
import { browserSession } from "../browser/session.js";
import { listTasks } from "../tasks/registry.js";
import { assistantActivity, runningSessionId } from "../assistant/claude.js";
import { mirrorSnapshot } from "../projects/mirror.js";
import { activeProjectId, baseProjectOf, isMirrorKey, isValidProjectId } from "../projects/scope.js";
import { createDaemonKeys, daemonLastUsed, peekDaemonStatus } from "../unity/daemon.js";
import { persistedDaemonKeys } from "../unity/daemon-limit.js";
import { getCurrentProject } from "../projects/manager.js";
import { listHistory } from "../history/store.js";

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

async function lastLog(id: string, q: Pick<typeof unityQueue, "getJobLogs"> = unityQueue): Promise<string | null> {
  try {
    const { logs } = await q.getJobLogs(id, -1, -1);
    return logs[logs.length - 1] ?? null;
  } catch {
    return null;
  }
}

/** 取り込みの件数（Unity のログの「Importing N items」） */
function importingCount(logs: string[]): number | null {
  for (const l of logs) {
    const m = /Importing (\d+) items/.exec(l);
    if (m) return Number(m[1]);
  }
  return null;
}

/**
 * 走っている仕事のログ（1回の要求で1度だけ読む）。★最後の行・取り込みの件数・アップロードの段階で
 * 別々に全部を読み直していた（アップロードのログは数千行。2026-11-15 のレビュー）
 */
async function readLogs(id: string, q: Pick<typeof unityQueue, "getJobLogs"> = unityQueue): Promise<string[]> {
  try {
    return (await q.getJobLogs(id, 0, -1)).logs;
  } catch {
    return [];
  }
}

/**
 * アップロードの段階を組み立てるための行（画面の lib/upload-steps.ts が照合する行だけ）と、
 * 何をどこへ上げているかの概要。★右上の一覧では進まないバーしか出ず、何をしているか分からなかった
 */
const UPLOAD_LINE = /^\[(UnibridgeUpload|Upload)\] /;
async function uploadProgress(j: Job, allLogs: string[]): Promise<{
  lines: string[];
  buildTargets: string[];
  thumbnail: boolean;
  overwrite: boolean;
  avatarName: string | null;
  scene: string | null;
  /** 写しを揃えた時刻（この時点の内容で上げている）。写しを使わない・まだ揃えていなければ null */
  snapshotAt: number | null;
  /** 揃えた後に、元のプロジェクトで操作履歴に載った変更の数（上げるものには入らない） */
  changedSince: number;
} | null> {
  const d = j.data as unknown as Record<string, unknown>;
  if (j.data.name !== "upload-execute" && j.data.name !== "upload-prepare") return null;
  const lines = allLogs.filter((l) => UPLOAD_LINE.test(l)).slice(-400);
  const info = (d.info ?? {}) as Record<string, unknown>;
  const targets = Array.isArray(d.buildTargets) ? (d.buildTargets as string[]) : typeof d.buildTarget === "string" ? [d.buildTarget as string] : [];
  const snap = mirrorSnapshot(activeProjectId() ?? "");
  const snapshotAt = snap && snap.jobId === String(j.id) ? snap.at : null;
  let changedSince = 0;
  const project = getCurrentProject();
  if (snapshotAt && project) {
    try {
      changedSince = listHistory(project.id, project.path, 100).entries.filter((e) => Date.parse(e.at) > snapshotAt).length;
    } catch {
      // 数えられなければ 0
    }
  }
  return {
    snapshotAt,
    changedSince,
    lines,
    buildTargets: targets,
    thumbnail: d.captureThumbnail === true,
    overwrite: d.allowOverwrite === true,
    avatarName: typeof info.name === "string" && info.name ? info.name : typeof d.targetPath === "string" ? (d.targetPath as string).split("/").pop() ?? null : null,
    scene: typeof d.scenePath === "string" ? (d.scenePath as string).split("/").pop()?.replace(/\.unity$/, "") ?? null : null,
  };
}

/**
 * 起動している Unity（プロジェクトごとの常駐と、アップロード用の写し）と、それぞれに積まれた仕事。
 * ★右上の一覧は今のタブのプロジェクトの仕事しか出さず、Unity がいくつ動いていて何をしているかが
 *   見えなかった（2026-11-15、本人の要望）。止まっていて仕事も無いものは出さない
 */
export async function unityInstances(currentKey: string, knownLast: Map<string, string | null>) {
  const keys = new Set(
    [...createDaemonKeys(), ...persistedDaemonKeys(), ...queueKeys()].filter((k) => k && (isMirrorKey(k) || isValidProjectId(k))),
  );
  const out = await Promise.all(
    [...keys].map(async (key) => {
      const status = peekDaemonStatus(key);
      // ★列の無いプロジェクトに、見るためだけに列と worker を作らない（2026-11-15 のレビュー）
      const q = peekQueue(key);
      const [active, waiting] = q
        ? await Promise.all([q.getActive().catch(() => [] as Job[]), q.getWaiting().catch(() => [] as Job[])])
        : [[] as Job[], [] as Job[]];
      const jobs = [...active, ...waiting].filter((j) => j?.data);
      if (status.state === "stopped" && jobs.length === 0) return null;
      // 送り先ごとの写し「<id>~<送り先>@upload」の送り先
      const target = isMirrorKey(key) ? (key.replace(/@upload$/, "").split("~")[1] ?? null) : null;
      return {
        key,
        projectId: baseProjectOf(key),
        mirror: isMirrorKey(key),
        mirrorTarget: target,
        current: key === currentKey,
        state: status.state,
        mode: status.mode ?? null,
        pid: status.pid ?? null,
        lastUsedAt: daemonLastUsed(key) || null,
        jobs: await Promise.all(
          jobs.map(async (j) => {
            const isActive = active.includes(j);
            return {
              id: String(j.id),
              name: j.data.name,
              state: isActive ? "active" : "waiting",
              quiet: isQuietJob(j.data),
              detail: jobDetail(j.data),
              startedAt: j.processedOn ?? null,
              queuedAt: j.timestamp,
              lastLog:
                isActive && !isQuietJob(j.data)
                  ? knownLast.has(String(j.id))
                    ? (knownLast.get(String(j.id)) ?? null)
                    : await lastLog(String(j.id), q!)
                  : null,
            };
          }),
        ),
      };
    }),
  );
  return out
    .filter((u): u is NonNullable<typeof u> => u !== null)
    .sort((a, b) => Number(b.current) - Number(a.current) || a.projectId.localeCompare(b.projectId) || Number(a.mirror) - Number(b.mirror));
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

/**
 * 終わった仕事は中身が変わらないので控える（列・id ごと）。
 * ★前は一覧のたびに終わった 30 件ずつを全部 Redis から読み直していた（1回で約 32 回の呼び出し。
 *   ほとんどは 30 分より前に終わって捨てるもの）。終わった時刻の順の集合から、30 分以内の id だけを引き、
 *   控えに無いものだけ読む
 */
const finishedCache = new Map<string, Job>();
const FINISHED_CACHE_MAX = 400;

async function recentFinished(state: "completed" | "failed", now: number): Promise<Job[]> {
  const lists = await Promise.all(
    scopedQueues().map(async (q: Queue<AnyJobData>) => {
      const ids = await redis.zrevrangebyscore(q.toKey(state), "+inf", String(now - RECENT_MS), "LIMIT", 0, 30);
      const jobs = await Promise.all(
        ids.map(async (id) => {
          const ck = `${q.name}:${state}:${id}`;
          const hit = finishedCache.get(ck);
          if (hit) return hit;
          const j = (await BullJob.fromId(q, id)) as Job | undefined;
          if (j?.finishedOn) {
            finishedCache.set(ck, j);
            if (finishedCache.size > FINISHED_CACHE_MAX) finishedCache.delete(finishedCache.keys().next().value as string);
          }
          return j ?? null;
        }),
      );
      return jobs.filter((j): j is Job => j !== null);
    }),
  );
  return lists.flat();
}

tasksRouter.get("/", async (c) => {
  const now = Date.now();
  const [active, waiting, completed, failed] = await Promise.all([
    unityQueue.getActive(),
    unityQueue.getWaiting(),
    recentFinished("completed", now),
    recentFinished("failed", now),
  ]);
  /** 走っている仕事の最後の行（Unity ごとの一覧でも使い回す） */
  const lastLines = new Map<string, string | null>();
  const view = async (j: Job, state: "active" | "waiting" | "completed" | "failed") => {
    const logs = state === "active" ? await readLogs(String(j.id)) : [];
    const last = state === "active" ? (logs[logs.length - 1] ?? null) : null;
    if (state === "active") lastLines.set(String(j.id), last);
    return {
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
      lastLog: last,
      importing: state === "active" && j.data.name === "package-import" ? importingCount(logs) : null,
      upload: state === "active" ? await uploadProgress(j, logs) : null,
    };
  };
  const recent = [...completed, ...failed]
      .filter((j) => j?.data && !isQuietJob(j.data) && j.finishedOn && now - j.finishedOn < RECENT_MS)
    .sort((a, b) => (b.finishedOn ?? 0) - (a.finishedOn ?? 0))
    .slice(0, 15);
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
        progress: o.progress,
      })),
    tasks: listTasks(),
    downloads: browserSession.activeDownloads(),
    assistant: assistantActivity(),
    unities: await unityInstances(activeProjectId() ?? "", lastLines),
  });
});
