import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { unityQueue } from "../jobs/queue.js";

// ---------------------------------------------------------------------------
// /api/jobs
// ---------------------------------------------------------------------------

export const jobsRouter = new Hono();

const submitSchema = z.discriminatedUnion("name", [
  z.object({ name: z.literal("screenshot"), scenePath: z.string().optional() }),
  z.object({ name: z.literal("fbx-import"), fbxPath: z.string().min(1) }),
  z.object({ name: z.literal("scene-build"), scenePath: z.string().min(1) }),
  z.object({
    name: z.literal("package-import"),
    packagePath: z.string().min(1),
  }),
  z.object({
    name: z.literal("hierarchy-dump"),
    scenePath: z.string().optional(),
    prefabPath: z.string().optional(),
  }),
  z.object({
    name: z.literal("inspector-dump"),
    // Prefabモードではルート自身を""で表すため、空文字も許容する
    targetId: z.string(),
    scenePath: z.string().optional(),
    prefabPath: z.string().optional(),
  }),
  z.object({
    name: z.literal("apply-edit"),
    targetId: z.string(),
    scenePath: z.string().optional(),
    prefabPath: z.string().optional(),
    edits: z.array(z.object({
      componentIndex: z.number().int().min(0),
      path: z.string().min(1),
      type: z.string().min(1),
      value: z.string(),
    })).min(1),
  }),
]);

/** ジョブ投入 */
jobsRouter.post("/", zValidator("json", submitSchema), async (c) => {
  const data = c.req.valid("json");
  const job = await unityQueue.add(data.name, data);
  return c.json({ id: job.id, name: data.name, status: "queued" }, 201);
});

/** ジョブ一覧（アクティブ + 待機中 + 最近完了した件） */
jobsRouter.get("/", async (c) => {
  const [active, waiting, completed, failed] = await Promise.all([
    unityQueue.getActive(),
    unityQueue.getWaiting(),
    unityQueue.getCompleted(0, 19),
    unityQueue.getFailed(0, 19),
  ]);

  const format = (jobs: typeof active) =>
    jobs.map((j) => ({
      id: j.id,
      name: j.data.name,
      status: j.data.name,
      progress: j.progress,
      timestamp: j.timestamp,
    }));

  return c.json({
    active: format(active),
    waiting: format(waiting),
    completed: format(completed),
    failed: format(failed),
  });
});

// ---------------------------------------------------------------------------
// SSE: ジョブログのリアルタイムストリーミング
// GET /api/jobs/:id/logs/stream
//
// イベント種別:
//   log       — 新しいログ行  { line: string, index: number }
//   state     — 状態変化      { state: string }
//   done      — 完了/失敗     { state: "completed"|"failed", reason?: string }
//   heartbeat — 生存確認（30秒ごと）
// ---------------------------------------------------------------------------
jobsRouter.get("/:id/logs/stream", async (c) => {
  const id = c.req.param("id");

  // ジョブが存在するか先に確認
  const initial = await unityQueue.getJob(id);
  if (!initial) {
    return c.json({ error: "Job not found" }, 404);
  }

  return streamSSE(c, async (stream) => {
    let lastLogCount = 0;
    let lastState = "";
    let heartbeatTimer = 0;
    const POLL_MS = 400;
    const HEARTBEAT_EVERY = Math.ceil(30_000 / POLL_MS); // 約30秒ごと

    while (true) {
      // クライアントが切断したら終了
      if (stream.closed) break;

      const job = await unityQueue.getJob(id);
      if (!job) {
        await stream.writeSSE({ event: "error", data: "job disappeared" });
        break;
      }

      // 新しいログ行だけ送る
      const { logs } = await unityQueue.getJobLogs(id);
      if (logs.length > lastLogCount) {
        for (let i = lastLogCount; i < logs.length; i++) {
          await stream.writeSSE({
            event: "log",
            data: JSON.stringify({ line: logs[i], index: i }),
          });
        }
        lastLogCount = logs.length;
      }

      // 状態変化を通知
      const state = await job.getState();
      if (state !== lastState) {
        await stream.writeSSE({
          event: "state",
          data: JSON.stringify({ state }),
        });
        lastState = state;
      }

      // 完了 or 失敗でストリーム終了
      if (state === "completed" || state === "failed") {
        // failedReasonは上の`job`を取ってから書き込まれることがあるので取り直す。
        // 古いスナップショットのまま返すと理由が空になり、UIに「unknown」としか
        // 出せなくなる（自動再撮影で撮影失敗が目に付きやすくなったため修正）
        const failed =
          state === "failed" ? await unityQueue.getJob(id) : undefined;
        await stream.writeSSE({
          event: "done",
          data: JSON.stringify({
            state,
            reason:
              state === "failed"
                ? (failed?.failedReason || job.failedReason || "unknown")
                : undefined,
          }),
        });
        break;
      }

      // ハートビート（SSE 接続を維持するための空送信）
      heartbeatTimer++;
      if (heartbeatTimer >= HEARTBEAT_EVERY) {
        await stream.writeSSE({ event: "heartbeat", data: String(Date.now()) });
        heartbeatTimer = 0;
      }

      await stream.sleep(POLL_MS);
    }
  });
});

/** 個別ジョブの状態とログ（スナップショット） */
jobsRouter.get("/:id", async (c) => {
  const id = c.req.param("id");
  const job = await unityQueue.getJob(id);
  if (!job) return c.json({ error: "Job not found" }, 404);

  const state = await job.getState();
  const logs = await unityQueue.getJobLogs(id);

  return c.json({
    id: job.id,
    name: job.data.name,
    state,
    progress: job.progress,
    timestamp: job.timestamp,
    processedOn: job.processedOn,
    finishedOn: job.finishedOn,
    failedReason: job.failedReason,
    logs: logs.logs,
  });
});

/** ジョブキャンセル（待機中のみ） */
jobsRouter.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const job = await unityQueue.getJob(id);
  if (!job) return c.json({ error: "Job not found" }, 404);

  await job.remove();
  return c.json({ id, removed: true });
});
