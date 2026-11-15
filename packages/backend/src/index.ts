import "./platform/threadpool.js";
import { perfSpan, perfSnapshot, resetPerf, routeName, setPerfEnabled, perfEnabled } from "./perf/trace.js";
import { serve } from "@hono/node-server";
import { forgetAssetScan } from "./files/asset-scan.js";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { config } from "./config.js";
import { raiseTimerResolution } from "./platform/timer-resolution.js";
import { reportLog } from "./logs/bus.js";
import { browserRouter } from "./routes/browser.js";
import { boothRouter } from "./routes/booth.js";
import { resumeInterruptedRuns } from "./assistant/claude.js";
import { startAssetWatch } from "./unity/asset-watch.js";
import { xRouter } from "./routes/x.js";
import { migrateLegacyConfigLocations } from "./config-migration.js";
import { jobsRouter } from "./routes/jobs.js";
import { operationsRouter } from "./routes/operations.js";
import { previewRouter } from "./routes/preview.js";
import { tasksRouter } from "./routes/tasks.js";
import { filesRouter } from "./routes/files.js";
import { gitRouter } from "./routes/git.js";
import { scenesRouter } from "./routes/scenes.js";
import { projectsRouter } from "./routes/projects.js";
import { vpmRouter } from "./routes/vpm.js";
import { hierarchyRouter } from "./routes/hierarchy.js";
import { inspectorRouter } from "./routes/inspector.js";
import { prefabsRouter } from "./routes/prefabs.js";
import { structuralEditRouter } from "./routes/structural-edit.js";
import { componentTypesRouter } from "./routes/component-types.js";
import { menusRouter } from "./routes/menus.js";
import { unityRouter } from "./routes/unity.js";
import { uploadRouter } from "./routes/upload.js";
import { historyRouter } from "./routes/history.js";
import { settingsRouter } from "./routes/settings.js";
import { logsRouter } from "./routes/logs.js";
import { layoutsRouter } from "./routes/layouts.js";
import { editorWindowsRouter } from "./routes/editor-windows.js";
import { toolAdaptersRouter } from "./routes/tool-adapters.js";
import { assistantRouter } from "./routes/assistant.js";
import { animationRouter } from "./routes/animation.js";
import { startWorker } from "./jobs/worker.js";
import { getCurrentProject } from "./projects/manager.js";
import { apiError } from "./api-errors.js";
import { PROJECT_HEADER, isValidProjectId, runInProject } from "./projects/scope.js";
import { projectPathFor } from "./projects/manager.js";
import fs from "fs";
import path from "path";
import { startDaemonLimit } from "./unity/daemon-limit.js";
// アップロード用の写しの道筋を引けるようにする（読み込むだけで登録する）
import "./projects/mirror.js";
import { ensureToolData } from "./tools/tool-data.js";

// ---------------------------------------------------------------------------
// Hono アプリ構築
// ---------------------------------------------------------------------------

const app = new Hono();

// 処理の回数と時間（perf/trace.ts。測っている間だけ）。プロジェクトの名乗りより外に置き、名乗りの確かめも数える
app.use("/api/*", async (c, next) => {
  if (!perfEnabled() || c.req.path.startsWith("/api/perf")) return next();
  const project = c.req.header(PROJECT_HEADER) ?? c.req.query("project") ?? null;
  await perfSpan("req", routeName(c.req.method, c.req.path), project, () => next(), () => c.res.status);
});

// ミドルウェア
app.use("*", logger());
// 書き換える要求（GET 以外）のあとは、シーンとプレハブの一覧を必ずたどり直させる
// （ファイルの追加・複製・新しいシーン。続けて一覧を頼まれて古い結果を返さないように）
app.use("*", async (c, next) => {
  await next();
  if (c.req.method !== "GET") forgetAssetScan();
});

// CORS。
// 通常frontend（Next.js）は next.config.ts の rewrites で `/api/*` を
// このサーバーへ中継するため、ブラウザから見たオリジンは1つだけになり
// CORSプリフライトは発生しない。この設定は「frontendを通さず直接叩く」
// 開発時のデバッグ用の保険。
//
// アクセス制御はTailscaleのネットワークレベルで行う方針（アプリ側の認証は無し）
// なので、ここでオリジンを絞ることはセキュリティ境界にはなっていない。
app.use(
  "/api/*",
  cors({
    origin: (origin) => {
      // Originヘッダ無し（curl等）は許可
      if (!origin) return origin;
      try {
        const { hostname } = new URL(origin);
        // localhost / LAN / Tailscale(CGNAT 100.64.0.0/10) / MagicDNS を許可
        if (hostname === "localhost" || hostname === "127.0.0.1") return origin;
        if (hostname.endsWith(".ts.net")) return origin;
        if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return origin;
        if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(hostname)) return origin;
      } catch {
        // パース不能なOriginは拒否
      }
      return null;
    },
    allowMethods: ["GET", "POST", "PUT", "DELETE"],
    allowHeaders: ["Content-Type", PROJECT_HEADER],
  })
);

// この要求がどのプロジェクトのものか（projects/scope.ts）。画面はタブごとに開いたプロジェクトを
// ヘッダで名乗る。ヘッダを付けられない要求（img の src・EventSource）は `?project=` で名乗る。
// 名乗らない要求は、従来どおり最後に選ばれたプロジェクトのもの
app.use("/api/*", async (c, next) => {
  const id = c.req.header(PROJECT_HEADER) ?? c.req.query("project") ?? "";
  if (!id) return next();
  if (!isValidProjectId(id) || !fs.existsSync(path.join(projectPathFor(id), "Assets"))) {
    return c.json(apiError("project_not_found"), 404);
  }
  return runInProject(id, () => next());
});

// 処理の回数と時間を見る・始める・止める・消す（perf/trace.ts）
app.get("/api/perf", (c) => c.json(perfSnapshot(Number(c.req.query("since") ?? 0))));
app.post("/api/perf", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { enabled?: boolean; reset?: boolean };
  if (body.reset) resetPerf();
  if (typeof body.enabled === "boolean") setPerfEnabled(body.enabled);
  return c.json({ enabled: perfEnabled() });
});

// ヘルスチェック
app.get("/health", (c) =>
  c.json({ status: "ok", ts: new Date().toISOString() })
);

// API ルート
app.route("/api/projects", projectsRouter);
app.route("/api/vpm", vpmRouter);
app.route("/api/jobs", jobsRouter);
app.route("/api/operations", operationsRouter);
app.route("/api/preview", previewRouter);
app.route("/api/tasks", tasksRouter);
app.route("/api/files", filesRouter);
app.route("/api/git", gitRouter);
app.route("/api/scenes", scenesRouter);
app.route("/api/hierarchy", hierarchyRouter);
app.route("/api/inspector", inspectorRouter);
app.route("/api/prefabs", prefabsRouter);
app.route("/api/structural-edit", structuralEditRouter);
app.route("/api/component-types", componentTypesRouter);
app.route("/api/menus", menusRouter);
app.route("/api/animation", animationRouter);
app.route("/api/unity", unityRouter);
app.route("/api/upload", uploadRouter);
app.route("/api/history", historyRouter);
app.route("/api/settings", settingsRouter);
app.route("/api/logs", logsRouter);
app.route("/api/layouts", layoutsRouter);
app.route("/api/editor-windows", editorWindowsRouter);
app.route("/api/tool-adapters", toolAdaptersRouter);
app.route("/api/assistant", assistantRouter);
app.route("/api/browser", browserRouter);
app.route("/api/booth", boothRouter);
app.route("/api/x", xRouter);

// ---------------------------------------------------------------------------
// 起動
// ---------------------------------------------------------------------------

// 旧い置き場（PROJECTS_ROOT直下の .unibridge-*）から ~/.unibridge/ へ移す。
// **状態ファイルを読む前に済ませる**（getCurrentProject が新しい場所を見るため）
migrateLegacyConfigLocations();

// ツール固有の知識の置き場（D17）。既定値を置くだけで、既にあるものは触らない。
// 起動時にやるのは、ユーザーが「どこを直せばいいか」を探せるようにするため
// （使われるまで作られないと、存在に気づけない）
ensureToolData();

// BullMQ ワーカーを同プロセスで起動（開発時はシンプルにまとめる）
startWorker();
startAssetWatch();
// 常駐を立てる数の上限（古い方から止める）
startDaemonLimit();
// Windows のタイマーを 1ms 刻みにする（配信の 60Hz の刻みのため。platform/timer-resolution.ts）
void raiseTimerResolution();

const server = serve({ fetch: app.fetch, port: config.port }, () => {
  reportLog("system", `[Server] listening on http://localhost:${config.port}`);
  // 作り直しで途中で止まった Claude の返答に、続きを頼む（道具が backend を呼べるよう、待ち受けてから）
  setTimeout(() => {
    try {
      resumeInterruptedRuns();
    } catch (e) {
      reportLog("system", `[Assistant] 止まった返答を確かめられませんでした: ${e instanceof Error ? e.message : String(e)}`, "warn");
    }
  }, 3000);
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
