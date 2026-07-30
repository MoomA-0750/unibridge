import { Hono } from "hono";
import fs from "fs";
import path from "path";
import { config } from "../config.js";

// ---------------------------------------------------------------------------
// /api/inspector
//
// Unity側UnibridgeTools.DumpGameObjectDetailが出力したinspector.jsonを返す。
// ダンプ自体はPOST /api/jobs { name: "inspector-dump", targetId } で起動する
// （routes/hierarchy.tsと同じ設計）。
// ---------------------------------------------------------------------------

export const inspectorRouter = new Hono();

/** 最後にダンプしたGameObjectの詳細を返す */
inspectorRouter.get("/", (c) => {
  const jsonPath = path.join(config.screenshotDir, "inspector.json");

  if (!fs.existsSync(jsonPath)) {
    return c.json(
      { error: "まだInspectorがダンプされていません。GameObjectを選択してください。" },
      404,
    );
  }

  try {
    const raw = fs.readFileSync(jsonPath, "utf-8");
    return c.json(JSON.parse(raw));
  } catch (e) {
    return c.json({ error: `inspector.jsonの解析に失敗しました: ${e}` }, 500);
  }
});
