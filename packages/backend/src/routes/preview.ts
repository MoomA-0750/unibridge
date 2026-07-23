import { Hono } from "hono";
import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { isUnityRunning } from "../unity/process.js";

// ---------------------------------------------------------------------------
// /api/preview
// ---------------------------------------------------------------------------

export const previewRouter = new Hono();

/** 最新のスクリーンショットを返す */
previewRouter.get("/", async (c) => {
  const screenshotPath = path.join(config.screenshotDir, "latest.png");

  if (!fs.existsSync(screenshotPath)) {
    return c.json({ error: "No screenshot available yet" }, 404);
  }

  const stat = fs.statSync(screenshotPath);
  const buf = fs.readFileSync(screenshotPath);

  c.header("Content-Type", "image/png");
  c.header("Content-Length", String(buf.length));
  c.header("Last-Modified", stat.mtime.toUTCString());
  c.header("Cache-Control", "no-cache");

  return c.body(buf);
});

/** スクリーンショットのメタ情報（タイムスタンプなど） */
previewRouter.get("/meta", (c) => {
  const screenshotPath = path.join(config.screenshotDir, "latest.png");

  if (!fs.existsSync(screenshotPath)) {
    return c.json({ available: false, unityRunning: isUnityRunning() });
  }

  const stat = fs.statSync(screenshotPath);
  return c.json({
    available: true,
    lastModified: stat.mtime.toISOString(),
    unityRunning: isUnityRunning(),
  });
});
