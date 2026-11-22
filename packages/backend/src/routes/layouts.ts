import { Hono } from "hono";
import { apiError } from "../api-errors.js";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  LayoutStoreError,
  createLayout,
  deleteLayout,
  isLayoutScope,
  layoutsFilePath,
  listLayouts,
  updateLayout,
} from "../layouts/store.js";

// ---------------------------------------------------------------------------
// /api/layouts — 保存したパネルの並び
//
// 中身の説明は layouts/store.ts。
//
// **上書きは PUT だけ。** 呼び出し中のレイアウトを自動で書き換える経路は
// backendにも作らない（元メモp.18「勝手にやらない」）。
// ---------------------------------------------------------------------------

export const layoutsRouter = new Hono();

const STATUS: Record<LayoutStoreError["kind"], ContentfulStatusCode> = {
  invalid: 400,
  notFound: 404,
  conflict: 409,
};

/** 保存できなかった理由をそのまま画面に出す（「保存しました」と言わせないため） */
function fail(e: unknown) {
  if (e instanceof LayoutStoreError) {
    return { body: e.body(), status: STATUS[e.kind] };
  }
  const message = e instanceof Error ? e.message : String(e);
  return {
    body: apiError("layout_save_failed", {
      path: layoutsFilePath(),
      detail: message,
    }),
    status: 500 as ContentfulStatusCode,
  };
}

/** その画面で保存したものだけ返す。`?scope=manage|editor` は必須 */
layoutsRouter.get("/", (c) => {
  const scope = c.req.query("scope");
  if (!isLayoutScope(scope)) {
    return c.json(apiError("bad_scope"), 400);
  }
  return c.json({ layouts: listLayouts(scope) });
});

layoutsRouter.post("/", async (c) => {
  const body = await c.req.json().catch(() => null);
  if (typeof body !== "object" || body === null) {
    return c.json(apiError("bad_body"), 400);
  }
  const { name, scope, savedWidth, grid } = body as Record<string, unknown>;
  if (!isLayoutScope(scope)) {
    return c.json(apiError("bad_scope"), 400);
  }
  try {
    return c.json({ layout: createLayout({ name, scope, savedWidth, grid }) });
  } catch (e) {
    const { body: errorBody, status } = fail(e);
    return c.json(errorBody, status);
  }
});

/** 上書き保存。名前を送れば改名も兼ねる */
layoutsRouter.put("/:id", async (c) => {
  const body = await c.req.json().catch(() => null);
  if (typeof body !== "object" || body === null) {
    return c.json(apiError("bad_body"), 400);
  }
  const { name, savedWidth, grid } = body as Record<string, unknown>;
  try {
    return c.json({
      layout: updateLayout(c.req.param("id"), { name, savedWidth, grid }),
    });
  } catch (e) {
    const { body: errorBody, status } = fail(e);
    return c.json(errorBody, status);
  }
});

layoutsRouter.delete("/:id", (c) => {
  try {
    deleteLayout(c.req.param("id"));
    return c.json({ deleted: true });
  } catch (e) {
    const { body: errorBody, status } = fail(e);
    return c.json(errorBody, status);
  }
});
