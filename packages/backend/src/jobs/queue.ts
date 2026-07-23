import { Queue } from "bullmq";
import { redis } from "../redis.js";
import type { AnyJobData } from "./types.js";

export const QUEUE_NAME = "unity-jobs";

/** Unity ジョブキュー（API サーバー側から投入する） */
export const unityQueue = new Queue<AnyJobData>(QUEUE_NAME, {
  connection: redis,
  defaultJobOptions: {
    attempts: 1,           // Unity ジョブは基本的に再試行しない
    removeOnComplete: 100, // 完了済みジョブを最大100件保持
    removeOnFail: 200,     // 失敗ジョブを最大200件保持
  },
});
