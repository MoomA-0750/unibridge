import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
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
import { readProjectMeta } from "../projects/meta.js";
import { watchEmitter, getWatchedProject, type WatchEvent } from "../projects/watcher.js";
import { unityQueue } from "../jobs/queue.js";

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
    return c.json({ current: null, message: "プロジェクトが開かれていません" });
  }
  return c.json({ current: project });
});

// ---------------------------------------------------------------------------
// PUT /api/projects/current
// プロジェクトを開く（切り替え）
// ---------------------------------------------------------------------------
projectsRouter.put(
  "/current",
  zValidator("json", z.object({ id: z.string().min(1) })),
  (c) => {
    const { id } = c.req.valid("json");
    try {
      const project = setCurrentProject(id);

      // 常駐Unityの先読み起動を兼ねた自動キャプチャ。
      // プロジェクトを選んだ時点で常駐を起こしておくと、以降のプレビュー撮影・
      // Hierarchy取得・Inspector取得が待ち時間なし（0.4〜0.6秒）で始められる。
      // 撮れた画像はそのままサムネイルにも初回プレビューにもなるので、
      // 「サムネイルが無ければ」ではなく選択のたびに毎回積む。
      // キューに積むだけでレスポンスはブロックしない（失敗はログに出して握り潰す）。
      unityQueue.add("screenshot" as never, { name: "screenshot" } as never)
        .catch((e) => console.error("[Projects] auto-capture queue error:", e));

      return c.json({ current: project });
    } catch (e) {
      return c.json({ error: String(e) }, 404);
    }
  }
);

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
  if (!project) return c.json({ error: "プロジェクトが見つかりません" }, 404);

  const current = getCurrentProject();
  return c.json({ ...project, isCurrent: current?.id === id });
});

// ---------------------------------------------------------------------------
// GET /api/projects/current/meta
// 現在のプロジェクトのメタ情報
// ---------------------------------------------------------------------------
projectsRouter.get("/current/meta", (c) => {
  const project = getCurrentProject();
  if (!project) return c.json({ error: "プロジェクトが開かれていません" }, 409);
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
  if (!project) return c.json({ error: "プロジェクトが見つかりません" }, 404);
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

    return streamSSE(c, async (stream) => {
      try {
        const project = await cloneProject(
          { url, name },
          async (line) => {
            await stream.writeSSE({ event: "progress", data: line });
          }
        );
        await stream.writeSSE({
          event: "done",
          data: JSON.stringify({ success: true, project }),
        });
      } catch (e) {
        await stream.writeSSE({
          event: "done",
          data: JSON.stringify({ success: false, error: String(e) }),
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
  if (!project) return c.json({ error: "プロジェクトが開かれていません" }, 409);

  return streamSSE(c, async (stream) => {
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
  if (!project) return c.json({ error: "プロジェクトが見つかりません" }, 404);
  if (!project.hasGit) return c.json({ error: "git リポジトリではありません" }, 400);

  // pull ジョブを BullMQ に投入（プロジェクトパスを明示）
  const job = await unityQueue.add("git-pull" as never, {
    name: "git-pull",
    projectPath: project.path,
  } as never);

  return c.json({ id: job.id, status: "queued", projectId: id }, 202);
});
