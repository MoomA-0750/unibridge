import { Hono } from "hono";
import { apiError } from "../api-errors.js";
import { listOperations, replayOperation, type OperationKind } from "../operations.js";

// ---------------------------------------------------------------------------
// ジョブにしていない長い操作（VPM・プロジェクトの作成・Git）の、走っているもの・終わったばかりのもの。
// 画面は開いたときにこれを見て、ページを更新する前に始めた操作の続き（進み具合と結果）を出す
// ---------------------------------------------------------------------------

export const operationsRouter = new Hono();

const KINDS: readonly OperationKind[] = ["vpm", "project-create", "git", "migration"];

/** GET /api/operations?kind=vpm — 新しい順 */
operationsRouter.get("/", (c) => {
  const kind = c.req.query("kind") as OperationKind | undefined;
  return c.json({ items: listOperations(kind && KINDS.includes(kind) ? kind : undefined) });
});

/** GET /api/operations/:id/stream — 送った出来事を最初から流し直し、終わるまで続きを流す */
operationsRouter.get("/:id/stream", (c) => {
  return replayOperation(c, c.req.param("id")) ?? c.json(apiError("operation_not_found"), 404);
});
