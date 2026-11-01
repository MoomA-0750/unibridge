import { Hono } from "hono";
import fs from "fs";
import path from "path";
import { requireCurrentProjectPath, ProjectNotOpenError } from "../projects/manager.js";
import { scanAssets } from "../files/asset-scan.js";

// ---------------------------------------------------------------------------
// /api/prefabs
//
// ファイルを直接たどって .prefab を列挙する（`files/asset-scan.ts`。シーンと1回の走査で集める）。
// Phase 2 タスク4（Prefab対応）でHierarchy/Inspectorの対象選択に使う。
// ---------------------------------------------------------------------------

export const prefabsRouter = new Hono();

prefabsRouter.get("/", async (c) => {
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
  const { prefabs } = await scanAssets(projectRoot);

  return c.json({
    projectPath: projectRoot,
    count: prefabs.length,
    prefabs,
  });
});
