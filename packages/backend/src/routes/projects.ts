import { Hono } from "hono";
import { apiError, CodedError } from "../api-errors.js";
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
  projectPathFor,
} from "../projects/manager.js";
import { isValidProjectId, runInProject, scopedProjectId } from "../projects/scope.js";
import { dropView, noteView, viewerCount, viewedProjects } from "../projects/viewers.js";
import { closePreview, limitNotice } from "../unity/daemon-limit.js";
import { unityInstances } from "./tasks.js";
import { listOperations } from "../operations.js";
import { assistantActivity } from "../assistant/claude.js";
import { createProject } from "../projects/create.js";
import { readProjectMeta } from "../projects/meta.js";
import { unityQueue } from "../jobs/queue.js";
import { pushLog } from "../logs/bus.js";
import { killUnity } from "../unity/process.js";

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
// GET /api/projects/activity?ids=a,b
// プロジェクトごとの今の様子（一覧の画面に出す）: Unity（常駐・アップロード用の写し）の状態と仕事、
// 開いている作業画面の数、VPM・Git の操作、Claude の返答、上限で閉じる知らせ。
// ★一覧の画面からは、どのプロジェクトが開いていて何をしているかが見えなかった（2026-11-18、本人の要望）
// ---------------------------------------------------------------------------
projectsRouter.get("/activity", async (c) => {
  const unities = await unityInstances("", new Map());
  const asked = (c.req.query("ids") ?? "").split(",").filter((id) => id && isValidProjectId(id));
  const ids = new Set([...asked, ...unities.map((u) => u.projectId), ...viewedProjects()]);
  const projects: Record<string, unknown> = {};
  for (const id of ids) {
    const mine = unities.filter((u) => u.projectId === id);
    const daemon = mine.find((u) => !u.mirror) ?? null;
    const { ops, assistant } = runInProject(id, () => ({
      ops: listOperations().filter((o) => o.finishedAt === null && o.projectId === id),
      assistant: assistantActivity(),
    }));
    const viewers = viewerCount(id);
    const notice = limitNotice(id);
    if (!daemon && mine.length === 0 && viewers === 0 && ops.length === 0 && !assistant && !notice) continue;
    projects[id] = {
      unity: daemon ? { state: daemon.state, mode: daemon.mode, lastUsedAt: daemon.lastUsedAt, jobs: daemon.jobs } : null,
      mirrors: mine.filter((u) => u.mirror).map((u) => ({ target: u.mirrorTarget, state: u.state, jobs: u.jobs })),
      viewers,
      operations: ops.map((o) => ({ kind: o.kind, label: o.label, startedAt: o.startedAt })),
      assistant: assistant ? { title: assistant.title, startedAt: assistant.startedAt } : null,
      limit: notice,
    };
  }
  const running = unities.filter((u) => !u.mirror && u.state !== "stopped").length;
  return c.json({ maxDaemons: config.unityDaemon.maxDaemons, running, projects });
});

// ---------------------------------------------------------------------------
// GET /api/projects/:id/close-preview
// そのプロジェクトの Unity を起こすと上限を超えるとき、代わりに閉じることになる Unity。超えなければ null
// ---------------------------------------------------------------------------
projectsRouter.get("/:id/close-preview", async (c) => {
  const id = c.req.param("id");
  if (!isValidProjectId(id)) return c.json(apiError("project_not_found"), 404);
  return c.json({ preview: await closePreview(id) });
});

// ---------------------------------------------------------------------------
// POST /api/projects/viewing { tabId, projectId?, leaving? }
// 作業画面が「このプロジェクトを開いている」と 30 秒おきに名乗る（projects/viewers.ts）。
// 閉じるときは sendBeacon（ヘッダを付けられない）で leaving を送るので、プロジェクトは本文でも受ける
// ---------------------------------------------------------------------------
projectsRouter.post(
  "/viewing",
  zValidator("json", z.object({ tabId: z.string().min(1).max(100), projectId: z.string().optional(), leaving: z.boolean().optional() })),
  (c) => {
    const { tabId, projectId, leaving } = c.req.valid("json");
    if (leaving) {
      dropView(tabId);
      return c.json({ ok: true });
    }
    const id = projectId ?? scopedProjectId();
    if (!id || !isValidProjectId(id)) return c.json(apiError("project_not_selected"), 409);
    noteView(id, tabId);
    return c.json({ ok: true });
  },
);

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
      // ★前のプロジェクトの常駐は止めない。常駐はプロジェクトごとにあり、別のタブ・端末が前の
      //   プロジェクトを開いたままかもしれない（以前はここで止めていて、別のタブで別のプロジェクトを
      //   開くと、元のタブの Unity が止まった）。使われない常駐は無操作の自動終了と、
      //   立てられる数の上限（UNITY_MAX_DAEMONS。古い方から止める）で片付く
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
    /** 使う Git アカウント（git/accounts.ts）。無ければホストが合うもの */
    accountId: z.string().max(100).optional(),
  })),
  async (c) => {
    const { url, name, accountId } = c.req.valid("json");

    // ★記録つき・1つずつ（`operations.ts`）。ページを更新しても続きが読める
    return operationSSE(c, "project-create", `clone ${url}`, async (stream) => {
      // SSEにだけ書くと接続が切れた瞬間に消える。集約バスにも同じ行を流す
      pushLog("project", `[Project] git clone ${url}`);
      try {
        const project = await cloneProject(
          { url, name, accountId },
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
// GET /api/projects/:id/thumbnail
// プロジェクトのサムネイル画像を返す
// ---------------------------------------------------------------------------
projectsRouter.get("/:id/thumbnail", (c) => {
  const id = c.req.param("id");
  // ★ 2026-11-15: id を確かめずにパスに入れていた（`..%2F` でサムネイルのフォルダの外の .png を読めた）
  if (!isValidProjectId(id)) return c.notFound();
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
  if (!isValidProjectId(id) || !fs.existsSync(path.join(projectPathFor(id), "Assets"))) {
    return c.json(apiError("project_not_found"), 404);
  }
  // そのプロジェクトの仕事として積む（今のプロジェクトは選び直さない。ほかのタブの選択を変えない）
  const job = await runInProject(id, () => unityQueue.add("screenshot" as never, { name: "screenshot" } as never));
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

  // pull ジョブを BullMQ に投入（プロジェクトパスを明示）。
  // ★ 2026-11-15: 頼んだタブのプロジェクトの列に積んでいたので、worker が止める Unity が別のプロジェクトのものになった。
  //   :id のプロジェクトの列に積む（サムネイルの撮り直しと同じ）
  const job = await runInProject(id, () =>
    unityQueue.add("git-pull" as never, {
      name: "git-pull",
      projectPath: project.path,
    } as never),
  );

  return c.json({ id: job.id, status: "queued", projectId: id }, 202);
});
