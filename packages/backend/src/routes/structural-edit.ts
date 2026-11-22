import { Hono } from "hono";
import { apiError } from "../api-errors.js";
import fs from "fs";
import path from "path";
import { config } from "../config.js";

// ---------------------------------------------------------------------------
// /api/structural-edit
//
// Unity側 AddPrefabInstance / AddPrefabInstanceToPrefab が出力した
// structural-edit.json を返す（routes/inspector.ts と同じ設計）。
// 操作自体は POST /api/jobs { name: "structural-edit" } で起動する。
//
// **このAPIの存在理由は「追加されたGameObjectのidを返すこと」**。
// 値の編集と違い、構造的な変更は対象が操作前には存在しないため、
// idは結果として受け取るしかない。frontendはこのidを使って、
// 取り直したHierarchyの中から追加されたGameObjectを選択する。
//
// 結果ファイルはジョブの実行前にworkerが必ず消すので、ここで読めるのは
// 「直近の実行が成功して書いたもの」だけ（前回の結果が残ることはない）。
// ---------------------------------------------------------------------------

export const structuralEditRouter = new Hono();

structuralEditRouter.get("/result", (c) => {
  const jsonPath = path.join(config.screenshotDir, "structural-edit.json");

  if (!fs.existsSync(jsonPath)) {
    return c.json(
      apiError("structural_edit_no_result"),
      404,
    );
  }

  try {
    const raw = fs.readFileSync(jsonPath, "utf-8");
    return c.json(JSON.parse(raw));
  } catch (e) {
    return c.json(apiError("parse_failed", { file: "structural-edit.json", detail: String(e) }), 500);
  }
});
