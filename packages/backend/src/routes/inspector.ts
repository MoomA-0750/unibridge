import { Hono } from "hono";
import { apiError } from "../api-errors.js";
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
      apiError("inspector_not_dumped"),
      404,
    );
  }

  try {
    const raw = fs.readFileSync(jsonPath, "utf-8");
    return c.json(JSON.parse(raw));
  } catch (e) {
    return c.json(apiError("parse_failed", { file: "inspector.json", detail: String(e) }), 500);
  }
});
