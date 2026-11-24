import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { apiError } from "../api-errors.js";
import {
  BOOTH_CATEGORIES,
  boothCards,
  boothImage,
  getBoothItem,
  searchBooth,
} from "../booth/booth.js";
import { BlmUnavailable, allowBlmVersion, blmStatus, syncBlm } from "../booth/blm-reader.js";
import { META_MAX_PER_RUN, parseItemId, startMetaFetch } from "../booth/item-meta.js";
import { isValidProjectId } from "../projects/scope.js";
import { readScanGroup, readScanSummary, startScan } from "../booth/library-scan.js";
import { reportLog } from "../logs/bus.js";
import { browserSession, setBlmDelegate } from "../browser/session.js";
import { libraryState, libraryStore } from "../booth/library.js";
import { downloadsOfItem, integrateItemToBlm } from "../booth/blm-integrate.js";
import { BlmWriteRefused, isBlmRunning } from "../booth/blm-writer.js";

// ---------------------------------------------------------------------------
// BOOTH を読む（Claude の道具と、返答の商品カードが使う）。読むだけで、スキ・カート・購入はしない
//
//   GET /api/booth/search?q=&category=&tags=a,b&minPrice=&maxPrice=&sort=&page=
//   GET /api/booth/items/:id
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
//   GET  /api/booth/library/state               一覧（過去の控え・BLM・足した品）＋タグ・メモ＋ファイルごとの落とした・取り込んだ状態（BOOTH には行かない）
//   PUT  /api/booth/library/items/:key { tags?, memo? }   タグ・メモ（key は品 id）
// ---------------------------------------------------------------------------

boothRouter.get("/library/state", (c) => c.json(libraryState()));

boothRouter.put(
  "/library/items/:key",
  zValidator("json", z.object({ tags: z.array(z.string()).max(30).optional(), memo: z.string().max(2000).optional() })),
  (c) => {
    const key = c.req.param("key");
    if (!/^\d+$/.test(key) && !/^https:\/\/booth\.pm\//.test(key)) return c.json(apiError("booth_failed", { detail: "bad item key" }), 400);
    return c.json(libraryStore().setItemUser(key, c.req.valid("json")));
  },
);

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
//   POST   /api/booth/library/items { inputs: string[] }   品を足す（全部「待ち」。情報を取るのは先頭の 20 件だけ）
//   POST   /api/booth/library/meta/next                      待ちの次の 20 件の情報を取る
//   POST   /api/booth/library/legacy                         過去の控えの品を「待ち」に足す（1 回きり）
//   POST   /api/booth/library/meta  { keys: string[], force? }   指定した品の情報を取り直す
//   DELETE /api/booth/library/added/:id                      足した品を外す（購入済み一覧の控えの品は外せない）
boothRouter.post("/library/items", zValidator("json", z.object({ inputs: z.array(z.string().max(400)).min(1).max(5000) })), (c) => {
  const ids: number[] = [];
  const invalid: string[] = [];
  for (const raw of c.req.valid("json").inputs) {
    const id = parseItemId(raw);
    if (id == null) invalid.push(raw.slice(0, 80));
    else if (!ids.includes(id)) ids.push(id);
  }
  // 貼った ID は全部「待ち」として受ける。情報を取るのは先頭の 20 件だけ（残りは本人が「次の 20 件を取る」を押して進める）
  const store = libraryStore();
  const added = store.addPending(ids, true);
  const first = store.pendingIds().filter((id) => ids.includes(id)).slice(0, META_MAX_PER_RUN);
  const taskId = first.length ? startMetaFetch(first).task.id : null;
  return c.json({ added, invalid: invalid.slice(0, 20), invalidCount: invalid.length, taskId, pending: store.pendingIds().length });
});

// 待ちの品の情報を、次の 20 件だけ取る（本人が押したときだけ。自動では進めない）
boothRouter.post("/library/meta/next", (c) => {
  const ids = libraryStore().pendingIds().slice(0, META_MAX_PER_RUN);
  return c.json({ taskId: ids.length ? startMetaFetch(ids).task.id : null, count: ids.length, pending: libraryStore().pendingIds().length });
});

// 過去の控え（snapshot.json。読み取り専用で残している）の品の ID を、BOOTH の情報の「待ち」に足す（本人が 1 回押す。BOOTH には行かない）
boothRouter.post("/library/legacy", (c) => {
  const store = libraryStore();
  const ids = (store.snapshot()?.items ?? []).map((i) => i.id).filter((n): n is number => n != null);
  const registered = store.addPending(ids, false);
  return c.json({ registered, pending: store.pendingIds().length });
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

// 「BLM に任せる」: 「BLM で DL」の deeplink を、このサーバーの BLM へ渡す（切ると、サーバーが自分で落とす）
boothRouter.post("/library/blm/delegate", zValidator("json", z.object({ delegate: z.boolean() })), (c) => {
  const store = libraryStore();
  store.saveBlmSettings({ ...store.blmSettings(), delegate: c.req.valid("json").delegate });
  return c.json({ ...blmStatus(), delegate: c.req.valid("json").delegate });
});
setBlmDelegate({
  active: () => libraryStore().blmSettings().delegate === true && process.platform === "win32",
  launch: (url, size) => {
    reportLog("system", "[BLM] deeplink を OS で開く");
    const dir = libraryStore().blm()?.directory ?? null;
    const track = browserSession.trackExternal("BLM でダウンロード中…");
    void watchBlmDownload(dir, track, size).catch(() => track.fail());
    execFile("rundll32", ["url.dll,FileProtocolHandler", url], (e) => {
      if (e) {
        reportLog("system", `[BLM] 開けなかった: ${e.message}`, "error");
        track.fail();
      }
    });
  },
});

// 連携（1 品ずつ・本人が押したときだけ）: BLM の DB へその品を足し、unibridge 側のファイルを BLM の b<品 id> へ移す。
//   GET  /api/booth/library/blm/integrate/:id   連携の前の確認（BLM が動いているか・移すファイル）
//   POST /api/booth/library/blm/integrate { id, stopBlm? }   stopBlm を付けたときだけ、動いている BLM を止める
boothRouter.get("/library/blm/integrate/:id", (c) => {
  const id = parseItemId(c.req.param("id"));
  if (id == null) return c.json(apiError("booth_failed", { detail: "bad id" }), 400);
  return c.json({ id, blmRunning: isBlmRunning(), files: downloadsOfItem(id) });
});
boothRouter.post("/library/blm/integrate", zValidator("json", z.object({ id: z.number().int().positive(), stopBlm: z.boolean().optional() })), async (c) => {
  const { id, stopBlm } = c.req.valid("json");
  try {
    return c.json(await integrateItemToBlm(id, { stopBlm }));
  } catch (e) {
    if (e instanceof BlmWriteRefused) return c.json({ ...apiError("booth_failed", { detail: e.message }), reason: e.code }, e.code === "running" || e.code === "exists" || e.code === "conflict" ? 409 : 422);
    reportLog("system", `[BLM] 連携に失敗: ${e instanceof Error ? e.message : String(e)}`, "error");
    return c.json(apiError("booth_failed", { detail: String(e instanceof Error ? e.message : e) }), 500);
  }
});

boothRouter.post("/library/blm/allow", zValidator("json", z.object({ version: z.number().int().positive() })), (c) => {
  allowBlmVersion(c.req.valid("json").version);
  return c.json(blmStatus());
});

/** BLM の保存先の `b<品 id>` を、開いた時から見て、増えた（新しい・大きくなった）フォルダの大きさを進み具合として出す */
function dirSize(d: string): number {
  let n = 0;
  try {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      n += e.isDirectory() ? dirSize(p) : fs.statSync(p).size;
    }
  } catch {
    /* 消えた */
  }
  return n;
}
async function watchBlmDownload(dir: string | null, track: { update(r: number, t?: number, n?: string): void; done(): void; fail(): void }, sizeP: Promise<number | null> | null) {
  let total = 0;
  void sizeP?.then((n) => {
    if (n) total = n;
  });
  if (!dir) return track.fail();
  const snap = () => {
    const m = new Map<string, number>();
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory() && /^b\d+$/.test(e.name)) m.set(e.name, dirSize(path.join(dir, e.name)));
    } catch {
      /* 保存先が無い */
    }
    return m;
  };
  const before = snap();
  const startedAt = Date.now();
  const deadline = startedAt + 15 * 60_000;
  const dbMtime = (): number => {
    try {
      const db = libraryStore().blm()?.db;
      return db ? fs.statSync(db).mtimeMs : 0;
    } catch {
      return 0;
    }
  };
  let current: string | null = null;
  let label = "";
  let named = false;
  let last = -1;
  let stable = 0;
  let grewAt = 0;
  let lastNameTry = 0;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
    const now = snap();
    if (!current) {
      for (const [k, v] of now) if (!before.has(k) || v !== before.get(k)) current = k;
      if (!current) continue;
      label = `BLM: ${current}`;
    }
    // 登録済みの品に、まだ無いファイルを足す落とし方もあるので、落とし始める前からあった分は引く
    const base = before.get(current) ?? 0;
    const size = Math.max(0, (now.get(current) ?? 0) - base);
    // 品の名前は、BLM が DB に登録したあと（落とし始めてすぐ）読める。取れるまで 4 秒おきに試す
    if (!named && Date.now() - lastNameTry > 4000) {
      lastNameTry = Date.now();
      try {
        const id = Number(current.slice(1));
        const it = syncBlm().items.find((x) => x.id === id);
        if (it) {
          label = `${it.renamed ?? it.name}`;
          named = true;
        }
      } catch {
        /* 読めなければ、番号のままにする */
      }
    }
    track.update(total ? Math.min(size, total) : size, total || undefined, label);
    if (size !== last) {
      if (last >= 0 && stable >= 1) reportLog("system", `[BLM] 再び増えた（${current}）`);
      stable = 0;
      grewAt = Date.now();
    } else stable++;
    last = size;
    // 中身が出て（0 B では終えない）、2 秒（0.5 秒おきに 4 回）大きさが変わらず、BLM が登録を書き終えた（DB が最後の増加より後に更新された）か、
    // 登録の更新が見えない（品が BLM に登録済みの落とし直し）ときは、総量に届いて 3 秒、総量が分からなければ 12 秒変わらないとき、落とし終えたとみなす
    if (size > 0 && stable === 4) reportLog("system", `[BLM] ${current}: 増加が止まって 2 秒。DB の更新は最後の増加より ${dbMtime() > grewAt ? "後" : "前"}`);
    if (size > 0 && ((stable >= 4 && dbMtime() > grewAt) || (total > 0 && size >= total && stable >= 6) || stable >= 24)) {
      reportLog("system", `[BLM] ${current}: 完了（落とし始めから ${Math.round((Date.now() - startedAt) / 1000)} 秒、最後の増加から ${Math.round((Date.now() - grewAt) / 1000)} 秒）`);
      track.done();
      try {
        syncBlm();
      } catch {
        /* 同期できなくても、落ちたことは成功 */
      }
      return;
    }
  }
  track.fail();
}
