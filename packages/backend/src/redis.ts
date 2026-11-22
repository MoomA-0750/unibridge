import IORedis from "ioredis";
import { config } from "./config.js";
import { reportLog } from "./logs/bus.js";
import { instrumentRedis } from "./perf/trace.js";

// BullMQ が要求する maxRetriesPerRequest: null を設定
export const redis = new IORedis({
  host: config.redis.host,
  port: config.redis.port,
  password: config.redis.password,
  maxRetriesPerRequest: null,
});

// 測っている間、仕事の列（BullMQ）が Redis を何回呼んだかを数える（perf/trace.ts）
instrumentRedis(redis as never);

redis.on("connect", () => {
  reportLog("system", "[Redis] connected");
});

redis.on("error", (err) => {
  reportLog("system", `[Redis] error: ${err.message}`, "error");
});
