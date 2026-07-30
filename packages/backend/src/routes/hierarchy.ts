import { Hono } from "hono";
import fs from "fs";
import path from "path";
import { config } from "../config.js";

// ---------------------------------------------------------------------------
// /api/hierarchy
//
// Unity側UnibridgeTools.DumpHierarchyが出力したhierarchy.jsonを返す。
// ダンプ自体はPOST /api/jobs { name: "hierarchy-dump" } で起動する
// （既存のjobs/*・SSEログストリーミングをそのまま使う。Phase 1のpreviewと同じ設計）。
// ---------------------------------------------------------------------------

export const hierarchyRouter = new Hono();

/** 最後にダンプしたHierarchyのJSONを返す */
hierarchyRouter.get("/", (c) => {
  const jsonPath = path.join(config.screenshotDir, "hierarchy.json");

  if (!fs.existsSync(jsonPath)) {
    return c.json(
      { error: "まだHierarchyがダンプされていません。先に更新を実行してください。" },
      404,
    );
  }

  try {
    const raw = fs.readFileSync(jsonPath, "utf-8");
    return c.json(JSON.parse(raw));
  } catch (e) {
    return c.json({ error: `hierarchy.jsonの解析に失敗しました: ${e}` }, 500);
  }
});
