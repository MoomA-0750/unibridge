import fs from "fs";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { apiError } from "../api-errors.js";
import {
  BOOTH_CATEGORIES,
  BoothLoginRequired,
  boothCards,
  boothImage,
  boothLibrary,
  boothLibraryAll,
  getBoothItem,
  searchBooth,
} from "../booth/booth.js";

// ---------------------------------------------------------------------------
// BOOTH を読む（Claude の道具と、返答の商品カードが使う）。読むだけで、スキ・カート・購入はしない
//
//   GET /api/booth/search?q=&category=&tags=a,b&minPrice=&maxPrice=&sort=&page=
//   GET /api/booth/items/:id
//   GET /api/booth/library?page=&gifts=1&all=1   買った物（画面のブラウザのログインを使う。all=1 で全ページ）
//   GET /api/booth/cards?ids=1,2,3            返答の商品カードの中身
//   GET /api/booth/image?u=<booth.pximg.net の URL>   サムネイル（取って控えたもの）
// ---------------------------------------------------------------------------

export const boothRouter = new Hono();

const num = z.coerce.number().int().min(0).optional();

boothRouter.get(
  "/search",
  zValidator(
    "query",
    z.object({
      q: z.string().optional(),
      category: z.string().optional(),
      tags: z.string().optional(),
      minPrice: num,
      maxPrice: num,
      sort: z.enum(["popular", "new", "wish_lists", "price_asc", "price_desc"]).optional(),
      page: z.coerce.number().int().min(1).max(50).optional(),
    }),
  ),
  async (c) => {
    const q = c.req.valid("query");
    try {
      const r = await searchBooth({
        query: q.q,
        category: q.category,
        tags: q.tags ? q.tags.split(",").map((t) => t.trim()).filter(Boolean) : [],
        minPrice: q.minPrice,
        maxPrice: q.maxPrice,
        sort: q.sort,
        page: q.page,
      });
      return c.json({ ...r, categories: BOOTH_CATEGORIES });
    } catch (e) {
      return c.json(apiError("booth_failed", { detail: String(e instanceof Error ? e.message : e) }), 502);
    }
  },
);

boothRouter.get("/items/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json(apiError("booth_failed", { detail: "bad item id" }), 400);
  try {
    return c.json(await getBoothItem(id));
  } catch (e) {
    return c.json(apiError("booth_failed", { detail: String(e instanceof Error ? e.message : e) }), 502);
  }
});

// 返答の商品カード用: ?ids=1,2,3 → 名前・値段・ショップ・絵・スキ数（買った物なら owned）
boothRouter.get("/cards", async (c) => {
  const ids = (c.req.query("ids") ?? "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0)
    .slice(0, 30);
  return c.json({ items: await boothCards(ids) });
});

boothRouter.get("/library", async (c) => {
  const page = Math.max(1, Number(c.req.query("page") ?? 1) || 1);
  const gifts = c.req.query("gifts") === "1";
  try {
    // all=1: 全ページ（10 分控える）。refresh=1 で読み直す
    if (c.req.query("all") === "1") {
      const items = await boothLibraryAll({ gifts, refresh: c.req.query("refresh") === "1" });
      return c.json({ items, hasNext: false });
    }
    return c.json(await boothLibrary({ page, gifts }));
  } catch (e) {
    if (e instanceof BoothLoginRequired) return c.json(apiError("booth_login_required"), 401);
    return c.json(apiError("booth_failed", { detail: String(e instanceof Error ? e.message : e) }), 502);
  }
});

boothRouter.get("/image", async (c) => {
  const u = c.req.query("u") ?? "";
  try {
    const { file, type } = await boothImage(u);
    return new Response(fs.readFileSync(file), {
      headers: { "Content-Type": type, "Cache-Control": "public, max-age=604800, immutable" },
    });
  } catch {
    return c.body(null, 404);
  }
});
