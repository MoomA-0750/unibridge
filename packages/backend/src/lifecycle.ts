// ---------------------------------------------------------------------------
// アプリとして止める・更新するための「止まる準備」と「今止めてよいか」（routes/lifecycle.ts が呼ぶ）。
//
// 常駐アプリ（トレイ）とインストーラーが呼ぶ。止めると壊すもの（走っている仕事・Claude の返答など）が
// あれば、止めてよくないと答える。止める側は、止めてよくなるまで待つか、本人に確かめて force で止める。
// 止めるときは Unity の常駐を（未保存のシーンを保存して）閉じてから終わる。
// 閉じずに backend だけが終わると、Unity が誰にも把握されない孤児になる（daemon.ts の stopUnityDaemon のコメント）
// ---------------------------------------------------------------------------

import { browserSession } from "./browser/session.js";
import { anyAssistantBusy } from "./assistant/claude.js";
import { isQuietJob, isReadOnlyJob } from "./jobs/quiet.js";
import { peekQueue, queueKeys } from "./jobs/queue.js";
import { redis } from "./redis.js";
import { listOperations } from "./operations.js";
import { reportLog } from "./logs/bus.js";
import { runInProject } from "./projects/scope.js";
import { listTasks } from "./tasks/registry.js";
import { runningDaemonKeys } from "./unity/daemon-limit.js";
import { stopUnityDaemonSaving } from "./unity/daemon.js";

export type BusyReason = { kind: "job" | "operation" | "task" | "download" | "assistant"; count: number };

/** 止めると壊す（やり直しが利かない）ものの数。読むだけの仕事は止まってもやり直すので数えない */
export async function stopBlockers(): Promise<BusyReason[]> {
  const out: BusyReason[] = [];
  let jobs = 0;
  if (redis.status === "ready") {
    // Redis に届かない・詰まっているときも各列を直列で 3 秒ずつ待たないよう並列に聞く
    const read = <T,>(p: Promise<T[]>): Promise<T[]> =>
      Promise.race([
        p.catch(() => [] as T[]),
        new Promise<T[]>((r) => setTimeout(() => r([]), 3000).unref()),
      ]);
    const counts = await Promise.all(
      queueKeys().map(async (key) => {
        const q = peekQueue(key);
        if (!q) return 0;
        const [active, waiting] = await Promise.all([read(q.getActive()), read(q.getWaiting())]);
        return [...active, ...waiting].filter((j) => j?.data && !isQuietJob(j.data) && !isReadOnlyJob(j.data)).length;
      }),
    );
    jobs = counts.reduce((sum, n) => sum + n, 0);
  }
  if (jobs) out.push({ kind: "job", count: jobs });
  const ops = listOperations().filter((o) => o.finishedAt === null).length;
  if (ops) out.push({ kind: "operation", count: ops });
  const tasks = listTasks().filter((t) => t.state === "running").length;
  if (tasks) out.push({ kind: "task", count: tasks });
  const downloads = browserSession.activeDownloads().filter((d) => d.state === "inProgress").length;
  if (downloads) out.push({ kind: "download", count: downloads });
  if (anyAssistantBusy()) out.push({ kind: "assistant", count: 1 });
  return out;
}

let preparing: Promise<void> | null = null;

/** 動いている Unity の常駐を、未保存のシーンを保存して全部閉じる。二重に呼んでも1回だけ */
export function closeUnityDaemons(reason: string): Promise<void> {
  preparing ??= (async () => {
    const keys = runningDaemonKeys();
    const results = await Promise.allSettled(keys.map((k) => runInProject(k, () => stopUnityDaemonSaving(reason))));
    results.forEach((r, i) => {
      if (r.status === "rejected") reportLog("system", `[Server] Unity（${keys[i]}）を閉じられませんでした: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`, "warn");
    });
  })().finally(() => {
    preparing = null;
  });
  return preparing;
}

let exiting = false;

/** Unity を閉じてから終わる（signal を受けたとき・トレイが頼んだとき） */
export async function shutdown(reason: string, exit: (code: number) => void = process.exit): Promise<void> {
  if (exiting) return;
  exiting = true;
  reportLog("system", `[Server] 止まります: ${reason}`);
  await closeUnityDaemons(reason).catch(() => undefined);
  exit(0);
}

export function isExiting(): boolean {
  return exiting;
}
