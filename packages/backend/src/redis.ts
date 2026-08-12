import IORedis from "ioredis";
import { config } from "./config.js";
import { reportLog } from "./logs/bus.js";

// BullMQ が要求する maxRetriesPerRequest: null を設定
export const redis = new IORedis({
  host: config.redis.host,
  port: config.redis.port,
  maxRetriesPerRequest: null,
});

redis.on("connect", () => {
  reportLog("system", "[Redis] connected");
});

redis.on("error", (err) => {
  reportLog("system", `[Redis] error: ${err.message}`, "error");
});
