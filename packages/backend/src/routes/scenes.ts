import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import fs from "fs";
import path from "path";
import { apiError, CodedError } from "../api-errors.js";
import { runUnityJob } from "../unity/process.js";
import { config } from "../config.js";
import { requireCurrentProjectPath, ProjectNotOpenError } from "../projects/manager.js";
import { unityQueue } from "../jobs/queue.js";
import { scanAssets } from "../files/asset-scan.js";

// ---------------------------------------------------------------------------
// /api/scenes
// ---------------------------------------------------------------------------

export const scenesRouter = new Hono();

// ---------------------------------------------------------------------------
// シーンの一覧はファイルを直接たどって作る（`files/asset-scan.ts`。Unity の起動が要らない）
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// GET /api/scenes
// ファイルシステムスキャンによるシーン一覧（高速）
// ---------------------------------------------------------------------------
scenesRouter.get("/", async (c) => {
  let projectRoot: string;
  try {
    projectRoot = requireCurrentProjectPath();
  } catch (e) {
    if (e instanceof ProjectNotOpenError) return c.json({ error: e.message }, 409);
    throw e;
  }

  const assetsDir = path.join(projectRoot, "Assets");
  if (!fs.existsSync(assetsDir)) {
    return c.json({ error: "Assets directory not found" }, 404);
  }

  // 最終更新日時の新しい順
  const { scenes } = await scanAssets(projectRoot);

  return c.json({
    projectPath: projectRoot,
    count: scenes.length,
    scenes,
  });
});

// ---------------------------------------------------------------------------
// POST /api/scenes
// 空のシーンを作る。
//
// **`-createProject` で作ったプロジェクトにはシーンが1つも無い**
// （Unity Hubのテンプレートを通らないため）。シーンが無いと
// Hierarchyもプレビューもアップロードも使えないので、ここから作れるようにする。
// ---------------------------------------------------------------------------
scenesRouter.post(
  "/",
  zValidator("json", z.object({
    /** プロジェクト相対。`Assets/` の下だけを許す */
    scenePath: z.string().min(1).max(255),
  })),
  async (c) => {
    const { scenePath } = c.req.valid("json");

    let projectRoot: string;
    try {
      projectRoot = requireCurrentProjectPath();
    } catch (e) {
      if (e instanceof ProjectNotOpenError) return c.json(apiError("project_not_open"), 409);
      throw e;
    }

    // **プロジェクトの外に書かせない。** `..` や絶対パスを弾く。
    // 履歴の巻き戻しで同じ穴を塞いだのと同じ考え方（`revert_outside_project`）
    const normalized = path.posix.normalize(scenePath.replace(/\\/g, "/"));
    if (
      !normalized.startsWith("Assets/") ||
      normalized.includes("..") ||
      !normalized.endsWith(".unity")
    ) {
      return c.json(apiError("bad_scene_path", { path: scenePath }), 400);
    }

    // **すでにあるものは潰さない。** Unity側でも見ているが、
    // ここで断れば20秒待たせずに理由を返せる
    if (fs.existsSync(path.join(projectRoot, normalized))) {
      return c.json(apiError("scene_exists", { path: normalized }), 409);
    }

    const job = await unityQueue.add("scene-create", {
      name: "scene-create" as never,
      scenePath: normalized,
    } as never);

    return c.json({ id: job.id, status: "queued", scenePath: normalized }, 202);
  }
);

// ---------------------------------------------------------------------------
// GET /api/scenes/cached
// UnibridgeTools.ListScenes が出力した scenes.json を返す（Unity 経由・詳細版）
// ---------------------------------------------------------------------------
scenesRouter.get("/cached", (c) => {
  const jsonPath = path.join(config.screenshotDir, "scenes.json");

  if (!fs.existsSync(jsonPath)) {
    return c.json(
      { error: "scenes.json not found. Run POST /api/scenes/refresh first." },
      404
    );
  }

  try {
    const raw = fs.readFileSync(jsonPath, "utf-8");
    const paths: string[] = JSON.parse(raw);
    return c.json({ count: paths.length, scenes: paths });
  } catch (e) {
    return c.json({ error: `Failed to parse scenes.json: ${e}` }, 500);
  }
});

// ---------------------------------------------------------------------------
// POST /api/scenes/refresh
// Unity を起動して AssetDatabase 経由のシーン一覧を scenes.json に出力する
// （ファイルシステムスキャンでは取れない Meta 情報が必要な場合に使う）
// ---------------------------------------------------------------------------
scenesRouter.post("/refresh", async (c) => {
  const job = await unityQueue.add("list-scenes", {
    name: "list-scenes" as never,
  });
  return c.json(
    { id: job.id, status: "queued", message: "Unity ListScenes job queued" },
    202
  );
});


// ---------------------------------------------------------------------------
// POST /api/scenes/additive { op: "add" | "close" | "activate", scenePath, activeScenePath? }
//
// シーンを重ねて開く・閉じる・アクティブにする（Unity の Hierarchy の Open Scene Additive・Remove Scene・
// Set Active Scene）。閉じるときは、変わっていれば保存してから閉じる
// ---------------------------------------------------------------------------
scenesRouter.post("/additive", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const op = body.op;
  const scenePath = typeof body.scenePath === "string" ? body.scenePath : "";
  if ((op !== "add" && op !== "close" && op !== "activate") || !/^Assets\/.+\.unity$/.test(scenePath) || scenePath.split("/").includes("..")) {
    return c.json({ error: "op (add|close|activate) and scenePath (Assets/....unity) are required" }, 400);
  }
  const lines: string[] = [];
  try {
    const active = typeof body.activeScenePath === "string" && /^Assets\/.+\.unity$/.test(body.activeScenePath) ? body.activeScenePath : "";
    await runUnityJob(
      {
        executeMethod: "UnibridgeTools.SceneOp",
        extraArgs: ["-op", op, "-targetScene", scenePath, ...(active && op !== "activate" ? ["-scenePath", active] : [])],
      },
      (l) => lines.push(l),
    );
  } catch (e) {
    if (e instanceof CodedError) return c.json(e.body(), 409);
    return c.json({ error: e instanceof Error ? e.message : String(e), logs: lines.slice(-10) }, 500);
  }
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// POST /api/scenes/bake/cancel { kind } — 動いているベイクをやめる（仕事は、止まったのを見て終わる）
// POST /api/scenes/bake/clear  { kind, scenePath } — ベイクした結果を消してシーンを保存する
// ---------------------------------------------------------------------------
scenesRouter.post("/bake/:op", async (c) => {
  const op = c.req.param("op");
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const kind = body.kind === "occlusion" ? "occlusion" : "lighting";
  if (op !== "cancel" && op !== "clear") return c.json({ error: "op must be cancel or clear" }, 400);
  const scenePath = typeof body.scenePath === "string" && /^Assets\/.+\.unity$/.test(body.scenePath) ? body.scenePath : "";
  const lines: string[] = [];
  try {
    await runUnityJob(
      { executeMethod: "UnibridgeTools.BakeOp", extraArgs: ["-op", op, "-kind", kind, ...(scenePath ? ["-scenePath", scenePath] : [])] },
      (l) => lines.push(l),
    );
  } catch (e) {
    if (e instanceof CodedError) return c.json(e.body(), 409);
    return c.json({ error: e instanceof Error ? e.message : String(e), logs: lines.slice(-10) }, 500);
  }
  return c.json({ ok: true });
});
