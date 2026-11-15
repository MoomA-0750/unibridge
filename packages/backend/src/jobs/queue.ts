import crypto from "node:crypto";
import { Queue } from "bullmq";
import { redis } from "../redis.js";
import { activeProjectId, isMirrorKey, mirrorKeyFor } from "../projects/scope.js";
import { config } from "../config.js";
import type { AnyJobData } from "./types.js";

export const QUEUE_NAME = "unity-jobs";

// ---------------------------------------------------------------------------
// Unity の仕事の列。★プロジェクトごとに1本ずつ持つ（Unity の常駐がプロジェクトごとなので）。
// 1本だった頃は、別のプロジェクトの仕事も同じ列に並び、別のタブで開いたプロジェクトの仕事が
// 今のプロジェクトの Unity で走りかけた。
//
// `unityQueue` は今の要求のプロジェクト（projects/scope.ts）の列を指す。書き換えずに
// 今までどおり `unityQueue.add(...)` などと使える
// ---------------------------------------------------------------------------

/** プロジェクトの列の名前（Redis の鍵に入るので、使える文字だけにする） */
export function queueNameFor(projectKey: string): string {
  if (!projectKey) return QUEUE_NAME;
  const safe = projectKey.replace(/[^A-Za-z0-9_.-]/g, "_");
  const hash = crypto.createHash("sha1").update(projectKey).digest("hex").slice(0, 6);
  return `${QUEUE_NAME}--${safe}-${hash}`;
}

const queues = new Map<string, Queue<AnyJobData>>();
/** 列を作ったときに呼ぶ（worker.ts がその列の worker を立てる） */
let onQueueCreated: (projectKey: string) => void = () => undefined;
export function setOnQueueCreated(fn: (projectKey: string) => void): void {
  onQueueCreated = fn;
  for (const key of queues.keys()) fn(key);
}

export function queueFor(projectKey: string): Queue<AnyJobData> {
  let q = queues.get(projectKey);
  if (!q) {
    q = new Queue<AnyJobData>(queueNameFor(projectKey), {
      connection: redis,
      defaultJobOptions: {
        attempts: 1, // Unity ジョブは基本的に再試行しない
        removeOnComplete: 100, // 完了済みジョブを最大100件保持
        removeOnFail: 200, // 失敗ジョブを最大200件保持
      },
    });
    queues.set(projectKey, q);
    onQueueCreated(projectKey);
  }
  return q;
}

/** もうある列（無ければ null。見るだけのときに、列と worker を作らずに済ませる） */
export function peekQueue(projectKey: string): Queue<AnyJobData> | null {
  return queues.get(projectKey) ?? null;
}

/** 列のあるプロジェクト */
export function queueKeys(): string[] {
  return [...queues.keys()];
}

/** 今の要求のプロジェクトで、一覧を合わせる列（元の列と、あれば写しの列）。unityQueue の一覧と同じ組 */
export function scopedQueues(): Queue<AnyJobData>[] {
  const key = activeProjectId() ?? "";
  const q = queueFor(key);
  return key && !isMirrorKey(key) && config.uploadMirror.enabled ? [q, queueFor(mirrorKeyFor(key))] : [q];
}

/**
 * 仕事の id。★列ごとに 1 から振ると、別のプロジェクトの仕事と id がぶつかる（終わった知らせ・
 * 同じ仕事を2度走らせない控えは id で見分けている）ので、全体で重ならない id を付ける
 */
function newJobId(): string {
  return `ub-${Date.now().toString(36)}-${crypto.randomBytes(5).toString("hex")}`;
}

/** 写しの Unity で走らせる仕事（元のプロジェクトの Unity を止めずに済む）。projects/mirror.ts */
//   どれも Unity を起動し直す（常駐を止める）仕事で、プロジェクトは書き換えない。Auto Fix（upload-fix）は
//   プロジェクトを直すので元で走らせる
const MIRRORED_JOBS = new Set<string>(["upload-prepare", "upload-execute", "upload-bench", "upload-list-avatars", "upload-update-info"]);

/** 一覧を元の列と写しの列から合わせて返すもの */
const MERGED_LISTS = new Set<PropertyKey>(["getActive", "getWaiting", "getCompleted", "getFailed", "getJobs"]);

/**
 * Unity ジョブキュー（今の要求のプロジェクトの列）。
 * ★アップロード（upload-execute）は写しの列に積む。番号で引く（getJob・getJobLogs）ときは元の列に
 *   無ければ写しの列も見て、一覧は両方を合わせる。呼ぶ側は写しを意識しなくてよい
 */
export const unityQueue: Queue<AnyJobData> = new Proxy({} as Queue<AnyJobData>, {
  get(_target, prop) {
    const key = activeProjectId() ?? "";
    const q = queueFor(key);
    const mirror = key && !isMirrorKey(key) && config.uploadMirror.enabled ? queueFor(mirrorKeyFor(key)) : null;
    if (prop === "add") {
      return (name: string, data: AnyJobData, opts?: Parameters<Queue<AnyJobData>["add"]>[2]) => {
        const target = mirror && MIRRORED_JOBS.has(data?.name) ? mirror : q;
        return target.add(name as never, data as never, { ...opts, jobId: opts?.jobId ?? newJobId() });
      };
    }
    if (mirror && prop === "getJob") {
      return async (id: string) => (await q.getJob(id)) ?? (await mirror.getJob(id));
    }
    if (mirror && prop === "getJobLogs") {
      return async (id: string, start?: number, end?: number, asc?: boolean) => {
        const inMain = await q.getJob(id);
        return (inMain ? q : mirror).getJobLogs(id, start, end, asc);
      };
    }
    if (mirror && MERGED_LISTS.has(prop)) {
      return async (...args: unknown[]) => {
        const call = (x: Queue<AnyJobData>) => (Reflect.get(x, prop, x) as (...a: unknown[]) => Promise<unknown[]>).apply(x, args);
        const [a, b] = await Promise.all([call(q), call(mirror)]);
        return [...a, ...b];
      };
    }
    const v = Reflect.get(q, prop, q);
    return typeof v === "function" ? v.bind(q) : v;
  },
});
