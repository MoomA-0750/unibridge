import fs from "fs";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { apiError } from "../api-errors.js";
import { getXConversation, searchX, xCards, xImage } from "../x/x.js";

// ---------------------------------------------------------------------------
// X を読む（Claude の道具と、返答の投稿カードが使う）。FxTwitter を借りて読むだけ
//
//   GET /api/x/search?q=&feed=latest|top|media&count=&cursor=
//   GET /api/x/posts/:id            投稿・同じ人の続き・返信
//   GET /api/x/cards?ids=1,2,3      返答の投稿カードの中身
//   GET /api/x/image?u=<pbs.twimg.com の URL>&size=small|medium|large   絵（取って控えたもの）
// ---------------------------------------------------------------------------

export const xRouter = new Hono();

const failed = (e: unknown) => apiError("x_failed", { detail: String(e instanceof Error ? e.message : e) });

xRouter.get(
  "/search",
  zValidator(
    "query",
    z.object({
      q: z.string().min(1).max(500),
      feed: z.enum(["latest", "top", "media"]).optional(),
      count: z.coerce.number().int().min(1).max(40).optional(),
      cursor: z.string().max(2000).optional(),
    }),
  ),
  async (c) => {
    const q = c.req.valid("query");
    try {
      return c.json(await searchX({ query: q.q, feed: q.feed, count: q.count, cursor: q.cursor }));
    } catch (e) {
      return c.json(failed(e), 502);
    }
  },
);

xRouter.get("/posts/:id", async (c) => {
  const id = c.req.param("id");
  if (!/^\d{1,25}$/.test(id)) return c.json(apiError("x_failed", { detail: "bad post id" }), 400);
  try {
    return c.json(await getXConversation(id));
  } catch (e) {
    return c.json(failed(e), 502);
  }
});

xRouter.get("/cards", async (c) => {
  const ids = (c.req.query("ids") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^\d{1,25}$/.test(s))
    .slice(0, 30);
  return c.json({ items: await xCards(ids) });
});

xRouter.get("/image", async (c) => {
  const u = c.req.query("u") ?? "";
  const size = c.req.query("size");
  try {
    const { file, type } = await xImage(u, size === "medium" || size === "large" ? size : "small");
    return new Response(fs.readFileSync(file), {
      headers: { "Content-Type": type, "Cache-Control": "public, max-age=604800, immutable" },
    });
  } catch {
    return c.body(null, 404);
  }
});
