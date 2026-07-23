import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { config } from "./config.js";
import { jobsRouter } from "./routes/jobs.js";
import { previewRouter } from "./routes/preview.js";
import { filesRouter } from "./routes/files.js";
import { gitRouter } from "./routes/git.js";
import { scenesRouter } from "./routes/scenes.js";
import { projectsRouter } from "./routes/projects.js";
import { vpmRouter } from "./routes/vpm.js";
import { startWorker } from "./jobs/worker.js";
import { getCurrentProject } from "./projects/manager.js";
import { startWatcher } from "./projects/watcher.js";

// ---------------------------------------------------------------------------
// Hono アプリ構築
// ---------------------------------------------------------------------------

const app = new Hono();

// ミドルウェア
app.use("*", logger());
app.use(
  "/api/*",
  cors({
    origin: ["http://localhost:5173", "http://localhost:4173"],
    allowMethods: ["GET", "POST", "PUT", "DELETE"],
  })
);

// ヘルスチェック
app.get("/health", (c) =>
  c.json({ status: "ok", ts: new Date().toISOString() })
);

// API ルート
app.route("/api/projects", projectsRouter);
app.route("/api/vpm", vpmRouter);
app.route("/api/jobs", jobsRouter);
app.route("/api/preview", previewRouter);
app.route("/api/files", filesRouter);
app.route("/api/git", gitRouter);
app.route("/api/scenes", scenesRouter);

// ---------------------------------------------------------------------------
// 起動
// ---------------------------------------------------------------------------

// BullMQ ワーカーを同プロセスで起動（開発時はシンプルにまとめる）
startWorker();

// 前回開いていたプロジェクトのファイル監視を再開
const savedProject = getCurrentProject();
if (savedProject) {
  startWatcher(savedProject.path).catch((e) =>
    console.error("[Startup] watcher 起動失敗:", e)
  );
}

const server = serve({ fetch: app.fetch, port: config.port }, () => {
  console.log(`[Server] listening on http://localhost:${config.port}`);
});

// ポート競合を明示的に報告する
server.on?.("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    console.error(
      `[Server] ポート ${config.port} はすでに使用中です。` +
      `\n  別のプロセスが起動していないか確認してください。` +
      `\n  または環境変数 PORT で別のポートを指定してください。`
    );
    process.exit(1);
  }
  throw err;
});
