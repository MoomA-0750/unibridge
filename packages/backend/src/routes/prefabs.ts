import { Hono } from "hono";
import fs from "fs";
import path from "path";
import { requireCurrentProjectPath, ProjectNotOpenError } from "../projects/manager.js";

// ---------------------------------------------------------------------------
// /api/prefabs
//
// ファイルシステムを直接スキャンして .prefab ファイルを列挙する
// （Unityの起動が不要で高速。routes/scenes.tsのscanScenesと同じ設計）。
// Phase 2 タスク4（Prefab対応）でHierarchy/Inspectorの対象選択に使う。
// ---------------------------------------------------------------------------

export const prefabsRouter = new Hono();

type PrefabEntry = {
  assetPath: string;
  name: string;
  lastModified: string;
  size: number;
};

function scanPrefabs(dir: string, projectRoot: string, depth = 0): PrefabEntry[] {
  if (depth > 8) return [];

  let results: PrefabEntry[] = [];
  let entries: fs.Dirent[];

  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const entry of entries) {
    if (
      entry.isDirectory() &&
      ["Library", "Temp", "Logs", "obj", ".git", "node_modules"].includes(entry.name)
    ) {
      continue;
    }

    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      results = results.concat(scanPrefabs(fullPath, projectRoot, depth + 1));
    } else if (entry.isFile() && entry.name.endsWith(".prefab")) {
      const stat = fs.statSync(fullPath);
      const relative = path.relative(projectRoot, fullPath).replace(/\\/g, "/");
      results.push({
        assetPath: relative,
        name: entry.name.replace(/\.prefab$/, ""),
        lastModified: stat.mtime.toISOString(),
        size: stat.size,
      });
    }
  }

  return results;
}

prefabsRouter.get("/", (c) => {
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

  const prefabs = scanPrefabs(assetsDir, projectRoot);
  prefabs.sort(
    (a, b) => new Date(b.lastModified).getTime() - new Date(a.lastModified).getTime(),
  );

  return c.json({
    projectPath: projectRoot,
    count: prefabs.length,
    prefabs,
  });
});
