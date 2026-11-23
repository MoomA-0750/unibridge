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
import { BlmUnavailable, allowBlmVersion, blmStatus, syncBlm } from "../booth/blm-reader.js";
import { META_MAX_PER_RUN, parseItemId, startMetaFetch } from "../booth/item-meta.js";
import { isValidProjectId } from "../projects/scope.js";
import { readScanGroup, readScanSummary, startScan } from "../booth/library-scan.js";
import { LibraryFileNotFound, downloadLibraryFile, libraryState, libraryStore } from "../booth/library.js";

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

// ---------------------------------------------------------------------------
// ライブラリ（買った物の管理。docs/plans/booth-library.md）
//
//   GET  /api/booth/library/state?refresh=1     一覧（控え）＋タグ・メモ＋ファイルごとの落とした・取り込んだ状態
//   PUT  /api/booth/library/items/:key { tags?, memo? }   タグ・メモ（key は品 id）
//   POST /api/booth/library/download { downloadableId }   ブラウザの画面を動かさずに落とす
// ---------------------------------------------------------------------------

boothRouter.get("/library/state", async (c) => {
  return c.json(await libraryState(c.req.query("refresh") === "1"));
});

boothRouter.put(
  "/library/items/:key",
  zValidator("json", z.object({ tags: z.array(z.string()).max(30).optional(), memo: z.string().max(2000).optional() })),
  (c) => {
    const key = c.req.param("key");
    if (!/^\d+$/.test(key) && !/^https:\/\/booth\.pm\//.test(key)) return c.json(apiError("booth_failed", { detail: "bad item key" }), 400);
    return c.json(libraryStore().setItemUser(key, c.req.valid("json")));
  },
);

boothRouter.post("/library/download", zValidator("json", z.object({ downloadableId: z.number().int().positive() })), async (c) => {
  try {
    return c.json(await downloadLibraryFile(c.req.valid("json").downloadableId));
  } catch (e) {
    if (e instanceof LibraryFileNotFound) return c.json(apiError("booth_failed", { detail: "not in the library" }), 404);
    return c.json(apiError("booth_failed", { detail: String(e instanceof Error ? e.message : e) }), 502);
  }
});

// プロジェクトの中を品ごとに整理して見せる（段階2a。読むだけ・ファイルは動かさない）
//   POST /api/booth/library/scan { project }            調べ直す（裏の仕事。taskId を返す）
//   GET  /api/booth/library/scan?project=               前回の結果の要約（無ければ { at: null }）
//   GET  /api/booth/library/scan/group?project=&key=    1 つの組の中のアセット
boothRouter.post("/library/scan", zValidator("json", z.object({ project: z.string().min(1).max(200) })), (c) => {
  const { project } = c.req.valid("json");
  if (!isValidProjectId(project)) return c.json(apiError("booth_failed", { detail: "bad project id" }), 400);
  return c.json({ taskId: startScan(project).task.id });
});

boothRouter.get("/library/scan", (c) => {
  const s = readScanSummary(c.req.query("project") ?? "");
  return c.json(s ?? { at: null });
});

boothRouter.get("/library/scan/group", (c) => {
  const g = readScanGroup(c.req.query("project") ?? "", c.req.query("key") ?? "");
  return g ? c.json(g) : c.json(apiError("booth_failed", { detail: "no such group" }), 404);
});

// 本人が URL／ID を渡した品の、BOOTH の公開の商品情報（段階3a。Cookie なし・直列・間隔つき。自動では取らない）
//   POST   /api/booth/library/items { inputs: string[] }   品を足して情報を取る（1 回 20 件まで）
//   POST   /api/booth/library/meta  { keys: string[], force? }   指定した品の情報を取り直す
//   DELETE /api/booth/library/added/:id                      足した品を外す（購入済み一覧の控えの品は外せない）
boothRouter.post("/library/items", zValidator("json", z.object({ inputs: z.array(z.string().max(400)).min(1).max(100) })), (c) => {
  const ids: number[] = [];
  const invalid: string[] = [];
  for (const raw of c.req.valid("json").inputs) {
    const id = parseItemId(raw);
    if (id == null) invalid.push(raw.slice(0, 80));
    else if (!ids.includes(id)) ids.push(id);
  }
  const accepted = ids.slice(0, META_MAX_PER_RUN);
  const store = libraryStore();
  const have = store.meta();
  for (const id of accepted) if (!have[String(id)]) store.setMeta(id, { at: 0, status: "pending", added: true });
  const taskId = accepted.length ? startMetaFetch(accepted).task.id : null;
  return c.json({ added: accepted, ignored: ids.slice(META_MAX_PER_RUN).length, invalid, taskId });
});

boothRouter.post("/library/meta", zValidator("json", z.object({ keys: z.array(z.string().max(400)).min(1).max(100), force: z.boolean().optional() })), (c) => {
  const { keys, force } = c.req.valid("json");
  const ids = [...new Set(keys.map((k) => parseItemId(k)).filter((n): n is number => n != null))].slice(0, META_MAX_PER_RUN);
  return c.json({ taskId: ids.length ? startMetaFetch(ids, force === true).task.id : null, count: ids.length });
});

boothRouter.delete("/library/added/:id", (c) => {
  const id = parseItemId(c.req.param("id"));
  if (id == null) return c.json(apiError("booth_failed", { detail: "bad id" }), 400);
  const store = libraryStore();
  if (!store.meta()[String(id)]?.added) return c.json(apiError("booth_failed", { detail: "not an added item" }), 404);
  store.setMeta(id, null);
  return c.json({ ok: true });
});

// BOOTH Library Manager（BLM）のデータの読み取り専用の同期（段階3b。BLM のデータには書かない・動かさない）
//   GET  /api/booth/library/blm            状態（BLM の DB が見つかるか・最後の同期・読めなかった理由）
//   POST /api/booth/library/blm/sync       同期する（押したとき。起動時にも 1 回）
//   POST /api/booth/library/blm/allow { version }   未確認の DB の版を本人が許したとき（その版だけ読む）
boothRouter.get("/library/blm", (c) => c.json(blmStatus()));

boothRouter.post("/library/blm/sync", (c) => {
  try {
    const s = syncBlm();
    return c.json({ ...blmStatus(), synced: s.items.length });
  } catch (e) {
    if (e instanceof BlmUnavailable) return c.json({ ...blmStatus(), synced: 0, reason: e.code }, e.code === "no_db" ? 404 : 409);
    return c.json(apiError("booth_failed", { detail: String(e instanceof Error ? e.message : e) }), 500);
  }
});

boothRouter.post("/library/blm/allow", zValidator("json", z.object({ version: z.number().int().positive() })), (c) => {
  allowBlmVersion(c.req.valid("json").version);
  return c.json(blmStatus());
});
