import { Hono } from "hono";
import { apiError, CodedError } from "../api-errors";
import { streamSSEUnbuffered } from "./sse.js";
import { operationSSE } from "../operations.js";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import fs from "fs";
import path from "path";
import { config } from "../config.js";
import {
  scanProjects,
  getCurrentProject,
  setCurrentProject,
  cloneProject,
} from "../projects/manager.js";
import { createProject } from "../projects/create.js";
import { readProjectMeta } from "../projects/meta.js";
import { watchEmitter, getWatchedProject, type WatchEvent } from "../projects/watcher.js";
import { unityQueue } from "../jobs/queue.js";
import { pushLog } from "../logs/bus.js";
import { killUnity } from "../unity/process.js";
import { stopUnityDaemonSaving } from "../unity/daemon.js";

export const projectsRouter = new Hono();

// ---------------------------------------------------------------------------
// GET /api/projects
// PROJECTS_ROOT 内の Unity プロジェクト一覧
// ---------------------------------------------------------------------------
projectsRouter.get("/", async (c) => {
  const projects = await scanProjects();
  const current = getCurrentProject();
  return c.json({
    currentId: current?.id ?? null,
    count: projects.length,
    projects,
  });
});

// ---------------------------------------------------------------------------
// GET /api/projects/current
// 現在開いているプロジェクト
// ---------------------------------------------------------------------------
projectsRouter.get("/current", (c) => {
  const project = getCurrentProject();
  if (!project) {
    return c.json({ current: null, message: "No project is open" });
  }
  return c.json({ current: project });
});

// ---------------------------------------------------------------------------
// PUT /api/projects/current
// 操作対象のプロジェクトを選ぶ（切り替え）。Unityは起動しない
// ---------------------------------------------------------------------------
projectsRouter.put(
  "/current",
  zValidator("json", z.object({ id: z.string().min(1) })),
  async (c) => {
    const { id } = c.req.valid("json");
    try {
      // 別のプロジェクトに移るなら、その場で常駐を落とす。
      //
      // 落とさなくても次にUnityを使う操作が来た時点で落ちるが、それまで
      // **もう見ていないプロジェクトのUnityが2GBを抱えたまま**になる。
      // 画面から「Unityを閉じる」を無くした（＝常駐は自動終了に任せる）以上、
      // 「別のプロジェクトを選んだ」という明確な合図はここで拾う。
      const previous = getCurrentProject();
      if (previous && previous.id !== id) {
        // 未保存のシーンは保存してから止める（黙って消えていた）
        await stopUnityDaemonSaving("別のプロジェクトが選ばれたため");
      }

      const project = setCurrentProject(id);

      // ここではUnityを起動しない。管理画面（プロジェクト選択・ファイル・VPM・Git）の
      // 操作はどれも常駐Unityを落とすため（git pull・チェックアウト・ファイル書き換え・
      // VPM操作）、選択と同時に起こしても捨てることになる。
      // 常駐の起動は「Unityで開く」（POST /current/open）まで遅らせる。
      return c.json({ current: project });
    } catch (e) {
      return c.json({ error: String(e) }, 404);
    }
  }
);

// ---------------------------------------------------------------------------
// POST /api/projects/current/open
// 選択中のプロジェクトをUnityで開く（常駐の起動＋初回プレビューの撮影）
// ---------------------------------------------------------------------------
projectsRouter.post("/current/open", async (c) => {
  const project = getCurrentProject();
  if (!project) {
    return c.json(apiError("project_not_selected"), 409);
  }

  // screenshotジョブを積むだけでよい。workerが runUnityJob → ensureDaemon で
  // 常駐を起こすので、「常駐の起動」と「初回プレビュー」が1件でまかなえる。
  // 起動には20秒ほどかかるため、ここでは待たずにジョブIDだけ返す
  // （frontendは /api/jobs/:id/logs/stream で進捗を追える）。
  const job = await unityQueue.add(
    "screenshot" as never,
    { name: "screenshot" } as never
  );

  return c.json({ jobId: job.id, current: project });
});

// ---------------------------------------------------------------------------
// POST /api/projects/current/close
// Unityを閉じる（常駐を終了させる）。プロジェクトの選択自体は解除しない
// ---------------------------------------------------------------------------
projectsRouter.post("/current/close", async (c) => {
  await killUnity();
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// DELETE /api/projects/current
// プロジェクトを閉じる（選択解除）
// ---------------------------------------------------------------------------
projectsRouter.delete("/current", (c) => {
  // state ファイルに null を書く
  setCurrentProject(""); // manager 側で id=="" は null 扱いになるよう後述の修正で対応
  return c.json({ current: null });
});

// ---------------------------------------------------------------------------
// GET /api/projects/:id
// 個別プロジェクトの情報
// ---------------------------------------------------------------------------
projectsRouter.get("/:id", async (c) => {
  const id = c.req.param("id");
  const projects = await scanProjects();
  const project = projects.find((p) => p.id === id);
  if (!project) return c.json(apiError("project_not_found"), 404);

  const current = getCurrentProject();
  return c.json({ ...project, isCurrent: current?.id === id });
});

// ---------------------------------------------------------------------------
// GET /api/projects/current/meta
// 現在のプロジェクトのメタ情報
// ---------------------------------------------------------------------------
projectsRouter.get("/current/meta", (c) => {
  const project = getCurrentProject();
  if (!project) return c.json(apiError("project_not_open"), 409);
  const meta = readProjectMeta(project.id, project.path);
  return c.json(meta);
});

// ---------------------------------------------------------------------------
// GET /api/projects/:id/meta
// 指定プロジェクトのメタ情報（開かなくても取得可能）
// ---------------------------------------------------------------------------
projectsRouter.get("/:id/meta", async (c) => {
  const id = c.req.param("id");
  const projects = await scanProjects();
  const project = projects.find((p) => p.id === id);
  if (!project) return c.json(apiError("project_not_found"), 404);
  const meta = readProjectMeta(project.id, project.path);
  return c.json(meta);
});

// ---------------------------------------------------------------------------
// POST /api/projects/clone
// git clone して PROJECTS_ROOT に追加する（SSE でリアルタイム進捗）
// ---------------------------------------------------------------------------
projectsRouter.post(
  "/clone",
  zValidator("json", z.object({
    url: z.string().url(),
    name: z.string().regex(/^[a-zA-Z0-9._-]+$/).optional(),
  })),
  async (c) => {
    const { url, name } = c.req.valid("json");

    // ★記録つき・1つずつ（`operations.ts`）。ページを更新しても続きが読める
    return operationSSE(c, "project-create", `clone ${url}`, async (stream) => {
      // SSEにだけ書くと接続が切れた瞬間に消える。集約バスにも同じ行を流す
      pushLog("project", `[Project] git clone ${url}`);
      try {
        const project = await cloneProject(
          { url, name },
          async (line) => {
            pushLog("project", line);
            if (!stream.closed) await stream.writeSSE({ event: "progress", data: line });
          }
        );
        pushLog("project", `[Project] clone しました: ${project.path}`);
        await stream.writeSSE({
          event: "done",
          data: JSON.stringify({ success: true, project }),
        });
      } catch (e) {
        pushLog("project", `[失敗] git clone ${url}: ${e}`, "error");
        await stream.writeSSE({
          event: "done",
          data: JSON.stringify({ success: false, error: String(e) }),
        });
      }
    });
  }
);

// ---------------------------------------------------------------------------
// POST /api/projects/create
// 新しいUnityプロジェクトを作ってVRChat SDKを入れる（SSEで進捗）
//
// cloneと同じ形にしてある。**ジョブにしていない**のは、これが「今の
// プロジェクト」に対する操作ではないため（workerのUnityジョブは常駐と
// 選択中プロジェクトを前提にしている）。接続が切れても処理は続き、
// 進捗は集約バス＝ログパネルで読める。
// ---------------------------------------------------------------------------
projectsRouter.post(
  "/create",
  zValidator("json", z.object({
    name: z.string().min(1).max(64),
    kind: z.enum(["avatar", "world"]),
  })),
  async (c) => {
    const { name, kind } = c.req.valid("json");

    // ★記録つき・1つずつ（`operations.ts`）。数分かかり、更新すると進み具合も結果も消えていた
    return operationSSE(c, "project-create", `create ${name}`, async (stream) => {
      pushLog("project", `[Project] 新規作成 ${name}（${kind}）`);
      try {
        const created = await createProject({ name, kind }, async (line) => {
          pushLog("project", line);
          if (!stream.closed) await stream.writeSSE({ event: "progress", data: line });
        });
        pushLog("project", `[Project] 作成しました: ${created.path}`);
        await stream.writeSSE({
          event: "done",
          data: JSON.stringify({ success: true, project: created }),
        });
      } catch (e) {
        pushLog("project", `[失敗] 新規作成 ${name}: ${e}`, "error");
        // **コードで返す。** 画面に出る文章はfrontendが訳す（S9）。
        // コードを持たない失敗（Unityの終了コード等）は英語の文章だけになる
        const body =
          e instanceof CodedError
            ? e.body()
            : { error: String(e) };
        await stream.writeSSE({
          event: "done",
          data: JSON.stringify({ success: false, ...body }),
        });
      }
    });
  }
);

// ---------------------------------------------------------------------------
// GET /api/projects/current/watch
// 現在のプロジェクトのファイル変更を SSE でリアルタイム通知
//
// イベント種別:
//   change  — ファイル追加・変更・削除  { type, path, timestamp }
//   ready   — 監視開始（接続直後に1回）
//   heartbeat — 生存確認（30秒ごと）
// ---------------------------------------------------------------------------
projectsRouter.get("/current/watch", async (c) => {
  const project = getCurrentProject();
  if (!project) return c.json(apiError("project_not_open"), 409);

  return streamSSEUnbuffered(c, async (stream) => {
    // 接続時点の監視中プロジェクトを通知
    await stream.writeSSE({
      event: "ready",
      data: JSON.stringify({ projectId: project.id, watchedPath: getWatchedProject() }),
    });

    let heartbeatCount = 0;
    const HEARTBEAT_INTERVAL_MS = 30_000;

    // ファイル変更イベントをそのまま SSE で流す
    const onChange = async (event: WatchEvent) => {
      if (stream.closed) return;
      await stream.writeSSE({
        event: "change",
        data: JSON.stringify(event),
      });
    };

    watchEmitter.on("change", onChange);

    // ハートビート
    const timer = setInterval(async () => {
      if (stream.closed) {
        clearInterval(timer);
        return;
      }
      heartbeatCount++;
      await stream.writeSSE({
        event: "heartbeat",
        data: String(Date.now()),
      });
    }, HEARTBEAT_INTERVAL_MS);

    // クライアント切断まで待機
    await new Promise<void>((resolve) => {
      const checkClosed = setInterval(() => {
        if (stream.closed) {
          clearInterval(checkClosed);
          resolve();
        }
      }, 1000);
    });

    watchEmitter.off("change", onChange);
    clearInterval(timer);
  });
});

// ---------------------------------------------------------------------------
// GET /api/projects/:id/thumbnail
// プロジェクトのサムネイル画像を返す
// ---------------------------------------------------------------------------
projectsRouter.get("/:id/thumbnail", (c) => {
  const id = c.req.param("id");
  const thumbPath = path.join(config.thumbnailsDir, `${id}.png`);
  if (!fs.existsSync(thumbPath)) return c.notFound();
  const buf = fs.readFileSync(thumbPath);
  const stat = fs.statSync(thumbPath);
  c.header("Content-Type", "image/png");
  c.header("Content-Length", String(buf.length));
  c.header("Cache-Control", "public, max-age=60");
  c.header("Last-Modified", stat.mtime.toUTCString());
  return c.body(buf);
});

// ---------------------------------------------------------------------------
// POST /api/projects/:id/thumbnail/capture
// サムネイルを再キャプチャする（現在のプロジェクトとして開いてから Unity を起動）
// ---------------------------------------------------------------------------
projectsRouter.post("/:id/thumbnail/capture", async (c) => {
  const id = c.req.param("id");
  const current = getCurrentProject();
  if (!current || current.id !== id) {
    try {
      setCurrentProject(id);
    } catch (e) {
      return c.json({ error: String(e) }, 404);
    }
  }
  const job = await unityQueue.add("screenshot" as never, { name: "screenshot" } as never);
  return c.json({ jobId: job.id, status: "queued" }, 202);
});

// ---------------------------------------------------------------------------
// POST /api/projects/:id/pull
// プロジェクトの git pull（開かずに実行できる）
// ---------------------------------------------------------------------------
projectsRouter.post("/:id/pull", async (c) => {
  const id = c.req.param("id");
  const projects = await scanProjects();
  const project = projects.find((p) => p.id === id);
  if (!project) return c.json(apiError("project_not_found"), 404);
  if (!project.hasGit) return c.json(apiError("not_a_git_repo"), 400);

  // pull ジョブを BullMQ に投入（プロジェクトパスを明示）
  const job = await unityQueue.add("git-pull" as never, {
    name: "git-pull",
    projectPath: project.path,
  } as never);

  return c.json({ id: job.id, status: "queued", projectId: id }, 202);
});
