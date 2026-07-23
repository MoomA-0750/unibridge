import IORedis from "ioredis";
import { config } from "./config.js";

// BullMQ が要求する maxRetriesPerRequest: null を設定
export const redis = new IORedis({
  host: config.redis.host,
  port: config.redis.port,
  maxRetriesPerRequest: null,
});

redis.on("connect", () => {
  console.log("[Redis] connected");
});

redis.on("error", (err) => {
  console.error("[Redis] error:", err.message);
});
