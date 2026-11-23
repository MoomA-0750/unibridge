// =============================================================================
// ライブラリ 段階3a: 本人が URL／ID を渡した品の、BOOTH の公開の商品情報（名前・カテゴリ・タグ）
//
// 公開版の決まり（docs/plans/booth-library.md「段階3 の設計」・Vault の公開前の確認メモ）:
//   - **Cookie もログインも使わない**（公開の `items/<id>.json` だけ。ブラウザのプロファイルにも触れない）
//   - 取るのは本人が渡した ID だけ。購入履歴・一覧を巡回して ID を集めない。自動の更新もしない
//   - 直列（同時に 1 件）・間隔 2 秒以上（揺らぎ付き）・1 回 20 件まで・30 日は取り直さない
//   - 429・403・5xx が 2 回続いたらその回は止める。404 は gone にして前の情報は残す
//   - 控えはサーバーの中の JSON だけ。外へは送らない。説明文・価格は持たない
// =============================================================================

import { reportLog } from "../logs/bus.js";
import { finishTask, startTask, type LocalTask } from "../tasks/registry.js";
import type { BoothMeta, LibraryStore } from "./library-store.js";
import { libraryStore } from "./library.js";

export const META_INTERVAL_MS = 2000;
export const META_JITTER_MS = 1000;
/** 1 回に取る件数の上限（これを超えた分は無視して知らせる） */
export const META_MAX_PER_RUN = 20;
/** 取れた情報を取り直さない期間 */
export const META_FRESH_MS = 30 * 24 * 60 * 60 * 1000;
const STOP_AFTER_FAILURES = 2;
const UA = "unibridge-library (personal use; low frequency)";

/** 「https://booth.pm/ja/items/123」「https://shop.booth.pm/items/123」「123」「b123」から品 id を取り出す */
export function parseItemId(input: string): number | null {
  const s = input.trim();
  let m = /^b?(\d{1,12})$/i.exec(s);
  if (!m) m = /^https?:\/\/(?:[a-z0-9-]+\.)?booth\.pm\/(?:[a-z]{2}(?:-[a-z]+)?\/)?items\/(\d{1,12})(?:[/?#].*)?$/i.exec(s);
  const id = m ? Number(m[1]) : NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

type Fields = Pick<BoothMeta, "name" | "shop" | "thumbnail" | "category" | "tags" | "adult">;

/** 公開 JSON から、持つ項目だけを取り出す（形が違えば null） */
export function parseItemMeta(json: unknown): Fields | null {
  if (!json || typeof json !== "object") return null;
  const j = json as Record<string, unknown>;
  if (typeof j.name !== "string" || !j.name) return null;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const shop = j.shop && typeof j.shop === "object" ? (j.shop as Record<string, unknown>) : null;
  const cat = j.category && typeof j.category === "object" ? (j.category as Record<string, unknown>) : null;
  const parent = cat?.parent && typeof cat.parent === "object" ? str((cat.parent as Record<string, unknown>).name) : "";
  const images = Array.isArray(j.images) ? (j.images as Record<string, unknown>[]) : [];
  const tags = Array.isArray(j.tags) ? (j.tags as Record<string, unknown>[]).map((t) => str(t?.name).trim()).filter(Boolean) : [];
  return {
    name: j.name.slice(0, 300),
    shop: shop && str(shop.name) ? { name: str(shop.name).slice(0, 200), url: str(shop.url) } : null,
    thumbnail: str(images[0]?.resized) || str(images[0]?.original),
    category: cat && str(cat.name) ? { id: typeof cat.id === "number" ? cat.id : null, name: str(cat.name), parent: parent || null } : null,
    tags: [...new Set(tags)].slice(0, 100),
    adult: j.is_adult === true,
  };
}

export type MetaDeps = {
  fetch: (url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; json: () => Promise<unknown> }>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  random: () => number;
};

const realDeps: MetaDeps = {
  fetch: (url, init) => fetch(url, init),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
  random: Math.random,
};

export type MetaRunResult = { ok: number; gone: number; failed: number; skipped: number; stopped?: string };

/**
 * ids を直列に取って store に書く。force でなければ、30 日以内に取れたものは取らない。
 * リクエストに Cookie を付けない（headers に載せるのは Accept・Accept-Language・User-Agent だけ）
 */
export async function runMetaFetch(store: LibraryStore, ids: number[], opts: { force?: boolean; onProgress?: (done: number, total: number) => void } = {}, deps: MetaDeps = realDeps): Promise<MetaRunResult> {
  const res: MetaRunResult = { ok: 0, gone: 0, failed: 0, skipped: 0 };
  const meta = store.meta();
  const todo = [...new Set(ids)].slice(0, META_MAX_PER_RUN).filter((id) => {
    const m = meta[String(id)];
    const fresh = m?.status === "ok" && deps.now() - m.at < META_FRESH_MS;
    if (fresh && !opts.force) {
      res.skipped++;
      return false;
    }
    return true;
  });
  let failures = 0;
  let first = true;
  for (let i = 0; i < todo.length; i++) {
    const id = todo[i];
    if (!first) await deps.sleep(META_INTERVAL_MS + Math.floor(deps.random() * META_JITTER_MS));
    first = false;
    opts.onProgress?.(i, todo.length);
    const prev = store.meta()[String(id)];
    let status = 0;
    let body: unknown = null;
    try {
      const r = await deps.fetch(`https://booth.pm/ja/items/${id}.json`, {
        headers: { Accept: "application/json", "Accept-Language": "ja", "User-Agent": UA },
      });
      status = r.status;
      if (status === 200) body = await r.json();
    } catch {
      status = 0;
    }
    if (status === 200) {
      const f = parseItemMeta(body);
      if (f) {
        store.setMeta(id, { ...prev, at: deps.now(), status: "ok", ...f });
        res.ok++;
        failures = 0;
        continue;
      }
      // 200 なのに形が違う（作りが変わった）。止める
      res.failed++;
      if (++failures >= STOP_AFTER_FAILURES) {
        res.stopped = "unexpected response";
        break;
      }
      continue;
    }
    if (status === 404 || status === 410) {
      store.setMeta(id, { ...prev, at: deps.now(), status: "gone" });
      res.gone++;
      failures = 0;
      continue;
    }
    // 429・403・5xx・通信の失敗
    res.failed++;
    if (++failures >= STOP_AFTER_FAILURES) {
      res.stopped = status ? `HTTP ${status}` : "network";
      break;
    }
  }
  return res;
}

// ---------------------------------------------------------------------------
// 裏の仕事（全体で同時に 1 つ）
// ---------------------------------------------------------------------------

let chain: Promise<unknown> = Promise.resolve();

/** 本人が渡した ID の情報を取る裏の仕事を始める。終わりは task で分かる */
export function startMetaFetch(ids: number[], force = false): { task: LocalTask; done: Promise<MetaRunResult> } {
  const task = startTask("boothMeta", `${Math.min(ids.length, META_MAX_PER_RUN)}`);
  const run = chain.then(async () => {
    try {
      const r = await runMetaFetch(libraryStore(), ids, {
        force,
        onProgress: (done, total) => {
          task.done = done;
          task.total = total;
          task.progress = total ? done / total : 1;
        },
      });
      if (r.stopped) {
        reportLog("system", `[Library] item info fetch stopped (${r.stopped}); try again later`, "error");
        finishTask(task, { error: new Error(`stopped: ${r.stopped}`) });
      } else finishTask(task, { result: `${r.ok}` });
      return r;
    } catch (e) {
      finishTask(task, { error: e });
      throw e;
    }
  });
  chain = run.catch(() => undefined);
  return { task, done: run };
}
