import { Hono } from "hono";
import { apiError, CodedError } from "../api-errors.js";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import fs from "fs";
import path from "path";
import { getCurrentProject } from "../projects/manager.js";
import { listHistory, planReplyRevert, planRevert, snapshotAbsPath } from "../history/store.js";
import { unityQueue } from "../jobs/queue.js";

// ---------------------------------------------------------------------------
// /api/history
//
// 記録そのものは worker が行う（history/store.ts）。ここは読み出しと、
// 巻き戻しジョブの投入（T2）。
//
// **巻き戻しの実行はここではしない。** ジョブとして投入し、worker
// （concurrency=1）に順番を守らせる。実行中の別のジョブの足元でファイルが
// 差し替わらないことが、それだけで保証される。
// ---------------------------------------------------------------------------

export const historyRouter = new Hono();

/** 現在のプロジェクトの操作履歴（新しい順） */
historyRouter.get("/", (c) => {
  const project = getCurrentProject();
  if (!project) {
    return c.json(apiError("project_not_open"), 409);
  }

  const limitRaw = Number(c.req.query("limit") ?? 100);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 500) : 100;

  return c.json(listHistory(project.id, project.path, limit));
});

/**
 * 控えたファイルそのものをダウンロードする。
 * 巻き戻す前に中身を確かめられるようにしておくためのもの（T2の保険にもなる）。
 */
historyRouter.get("/:id/snapshot", (c) => {
  const project = getCurrentProject();
  if (!project) {
    return c.json(apiError("project_not_open"), 409);
  }

  const id = c.req.param("id");
  const abs = snapshotAbsPath(project.id, id);
  if (!abs) {
    return c.json(apiError("history_snapshot_missing"), 404);
  }

  // シーン・PrefabはテキストのYAMLだが、ブラウザに解釈させる必要はないので
  // そのままバイト列として返す
  const body = fs.readFileSync(abs);
  c.header("Content-Type", "application/octet-stream");
  c.header(
    "Content-Disposition",
    `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(abs))}`,
  );
  return c.body(new Uint8Array(body));
});

const revertSchema = z.object({
  /**
   * 押した時点で画面が見ていた対象ファイルのsha256。
   * **必須**にしてある（省略できると「何を消すか確かめずに投げる」経路ができる）
   */
  expectedCurrentSha256: z.string().min(1),
  label: z.string().max(200).optional(),
});

/**
 * その操作の**直前**の状態へファイルを書き戻す（T2）。
 *
 * ここでは投入前の判定だけを行い、実行は worker に任せる。
 * **同じ判定を実行の直前にもう一度行う**（順番待ちの間に状況が変わりうるため）。
 * それでも入口で見るのは、無理だと分かっている操作をキューに積んで
 * ジョブの失敗として見せないため。
 */
historyRouter.post("/:id/revert", zValidator("json", revertSchema), async (c) => {
  const project = getCurrentProject();
  if (!project) {
    return c.json(apiError("project_not_open"), 409);
  }

  const id = c.req.param("id");
  const { expectedCurrentSha256, label } = c.req.valid("json");

  let plan;
  try {
    plan = planRevert(project.id, project.path, id);
  } catch (e) {
    // 「控えがない」「対象ファイルが無い」等。
    // **コードを落とさない。** `{ error: メッセージ }` に潰していたので、
    // `CodedError` で投げた分まで訳せなくなっていた（S9の穴）
    if (e instanceof CodedError) return c.json(e.body(), 409);
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 409);
  }

  if (plan.currentSha256 !== expectedCurrentSha256) {
    return c.json(apiError("revert_stale_view", { path: plan.assetPath }), 409);
  }

  const job = await unityQueue.add("history-revert", {
    name: "history-revert",
    entryId: id,
    expectedCurrentSha256,
    label,
  });

  return c.json({ id: job.id, name: "history-revert", status: "queued" }, 201);
});

/**
 * Claude の1回の返答ぶんの変更をまとめて戻す。返答が触ったファイルごとに、返答の最初の操作の直前へ戻す
 * 仕事（history-revert）を積む。戻した仕事も履歴に載るので、戻したこと自体も History から戻せる
 */
historyRouter.post("/reply/:replyId/revert", async (c) => {
  const project = getCurrentProject();
  if (!project) return c.json(apiError("project_not_open"), 409);
  const replyId = c.req.param("replyId");
  let plan;
  try {
    plan = planReplyRevert(project.id, project.path, replyId);
  } catch (e) {
    if (e instanceof CodedError) return c.json(e.body(), 409);
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 409);
  }
  const jobs = [];
  for (const f of plan.files) {
    const job = await unityQueue.add("history-revert", {
      name: "history-revert",
      entryId: f.entryId,
      expectedCurrentSha256: f.currentSha256,
      // 画面が訳す取り決めの形（api-errors.ts の CODED_TEXT。ジョブの名前は `job_label.*`）
      label: "ub:job_label.revert_claude_reply{} Revert Claude's reply",
    });
    jobs.push({ id: job.id, assetPath: f.assetPath, count: f.count });
  }
  return c.json({ jobs }, 201);
});
