import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import fs from "fs";
import path from "path";
import { apiError } from "../api-errors.js";
import { config } from "../config.js";
import { requireCurrentProjectPath, ProjectNotOpenError } from "../projects/manager.js";
import { unityQueue } from "../jobs/queue.js";

// ---------------------------------------------------------------------------
// /api/scenes
// ---------------------------------------------------------------------------

export const scenesRouter = new Hono();

// ---------------------------------------------------------------------------
// ファイルシステムを直接スキャンして .unity ファイルを列挙する
// Unity の起動が不要で高速（数十ms 程度）
// ---------------------------------------------------------------------------

type SceneEntry = {
  /** Assets/ 以降の相対パス（Unity に渡す形式） e.g. "Assets/scene/ama.unity" */
  assetPath: string;
  /** ファイル名 */
  name: string;
  /** 最終更新日時（ISO 8601） */
  lastModified: string;
  /** バイト数 */
  size: number;
};

function scanScenes(dir: string, projectRoot: string, depth = 0): SceneEntry[] {
  if (depth > 8) return []; // 深すぎる場合は打ち切り

  let results: SceneEntry[] = [];
  let entries: fs.Dirent[];

  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const entry of entries) {
    // Library・Temp・Logs などはスキップ
    if (
      entry.isDirectory() &&
      ["Library", "Temp", "Logs", "obj", ".git", "node_modules"].includes(entry.name)
    ) {
      continue;
    }

    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      results = results.concat(scanScenes(fullPath, projectRoot, depth + 1));
    } else if (entry.isFile() && entry.name.endsWith(".unity")) {
      const stat = fs.statSync(fullPath);
      // プロジェクトルートからの相対パスを Unix スラッシュで表現
      const relative = path.relative(projectRoot, fullPath).replace(/\\/g, "/");
      results.push({
        assetPath: relative,
        name: entry.name.replace(/\.unity$/, ""),
        lastModified: stat.mtime.toISOString(),
        size: stat.size,
      });
    }
  }

  return results;
}

// ---------------------------------------------------------------------------
// GET /api/scenes
// ファイルシステムスキャンによるシーン一覧（高速）
// ---------------------------------------------------------------------------
scenesRouter.get("/", (c) => {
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

  const scenes = scanScenes(assetsDir, projectRoot);

  // 最終更新日時の新しい順にソート
  scenes.sort((a, b) =>
    new Date(b.lastModified).getTime() - new Date(a.lastModified).getTime()
  );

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
