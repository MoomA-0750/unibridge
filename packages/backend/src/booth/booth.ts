// =============================================================================
// BOOTH を読む（Claude が品を探すため）
//
// Claude にページを丸ごと読ませると、1ページで本文と部品が数万字になり、何ページも見比べられない。
// ここで検索結果・1品・買った物を、品ごとに要るところだけの短い一覧にして返す。
//
// - 検索: https://booth.pm/ja/search/<言葉>（カテゴリがあれば /ja/browse/<カテゴリ>?q=<言葉>）の HTML の
//   品のカード（li.item-card）を読む。スキ数はカードに無い（ページの JS が後で取る）ので、
//   accounts.booth.pm/wish_lists.json でまとめて引く
// - 1品: https://booth.pm/ja/items/<id>.json（BOOTH がページのために出している JSON）
// - 買った物: accounts.booth.pm/library（ログインが要る）。画面のブラウザがログインした Cookie を借りて読む
//   （利用者のページは動かさない）
//
// 書き込み（スキ・カート・購入）はしない。読むだけ
// =============================================================================

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { browserSession } from "../browser/session.js";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

/** BOOTH の 3D 関連のカテゴリ（/ja/browse/<名前> に使う名前） */
export const BOOTH_CATEGORIES = [
  "3Dキャラクター",
  "3D衣装",
  "3D装飾品",
  "3D小道具",
  "3Dテクスチャ",
  "3Dツール・システム",
  "3Dモーション・アニメーション",
  "3D環境・ワールド",
  "3Dモデル（その他）",
] as const;

export type BoothSort = "popular" | "new" | "wish_lists" | "price_asc" | "price_desc";

export type BoothCard = {
  id: number;
  name: string;
  price: number;
  shop: string;
  shopUrl: string;
  category: string;
  url: string;
  thumbnail: string;
  /** 品の絵（一覧のカードにある分、最大 8 枚）。thumbnail は先頭と同じ */
  images: string[];
  wishes?: number;
};

export type BoothSearchResult = {
  url: string;
  total: number | null;
  page: number;
  items: BoothCard[];
};

// ---------------------------------------------------------------------------
// 文字の扱い
// ---------------------------------------------------------------------------

function decode(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function textOf(html: string): string {
  return decode(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

/**
 * BOOTH の絵を 620px 四方の版にする。一覧の絵は 300px（/c/300x300_a2_g5/）、品の JSON の resized は
 * 72px（/c/72x72_a2_g5/）で、カードに出すと荒かった（2026-11-12）。BOOTH が出している大きさは決まっていて、
 * 620x620 は出る（620x620_a2_g5・480x480_a2_g5 は 403）。元の大きさの URL（/c/ が無い）にも付けられる
 */
export function bigImage(u: string): string {
  const m = /^(https:\/\/booth\.pximg\.net\/)(?:c\/[^/]+\/)?(.*)$/.exec(u);
  return m ? `${m[1]}c/620x620/${m[2]}` : u;
}

function attr(html: string, name: string): string | undefined {
  const m = new RegExp(`${name}="([^"]*)"`).exec(html);
  return m ? decode(m[1]) : undefined;
}

// ---------------------------------------------------------------------------
// 取りに行く（同じものを短い間に何度も引かない）
// ---------------------------------------------------------------------------

const cache = new Map<string, { at: number; body: string }>();
const CACHE_MS = 10 * 60_000;

async function get(url: string, headers: Record<string, string> = {}, useCache = true): Promise<string> {
  const hit = useCache ? cache.get(url) : undefined;
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.body;
  const res = await fetch(url, {
    headers: { "User-Agent": UA, "Accept-Language": "ja", ...headers },
    redirect: "follow",
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`BOOTH ${res.status}: ${url}`);
  const body = await res.text();
  if (useCache) {
    cache.set(url, { at: Date.now(), body });
    if (cache.size > 200) cache.delete(cache.keys().next().value!);
  }
  return body;
}

// ---------------------------------------------------------------------------
// 検索
// ---------------------------------------------------------------------------

export function searchUrl(o: {
  query?: string;
  category?: string;
  tags?: string[];
  minPrice?: number;
  maxPrice?: number;
  sort?: BoothSort;
  page?: number;
}): string {
  const q = (o.query ?? "").trim();
  let base: string;
  const params = new URLSearchParams();
  if (o.category) {
    base = `https://booth.pm/ja/browse/${encodeURIComponent(o.category)}`;
    if (q) params.set("q", q);
  } else if (q) {
    base = `https://booth.pm/ja/search/${encodeURIComponent(q)}`;
  } else {
    base = "https://booth.pm/ja/items";
  }
  for (const t of o.tags ?? []) if (t.trim()) params.append("tags[]", t.trim());
  if (o.minPrice != null) params.set("min_price", String(o.minPrice));
  if (o.maxPrice != null) params.set("max_price", String(o.maxPrice));
  if (o.sort && o.sort !== "popular") params.set("sort", o.sort);
  if (o.page && o.page > 1) params.set("page", String(o.page));
  const s = params.toString();
  return s ? `${base}?${s}` : base;
}

/** 検索結果の HTML から品のカードを読む */
export function parseSearch(html: string): { total: number | null; items: BoothCard[] } {
  const items: BoothCard[] = [];
  const re = /<li class="item-card[^"]*"[^>]*data-product-id="(\d+)"[^>]*>/g;
  const starts: { id: number; at: number; head: string }[] = [];
  for (let m; (m = re.exec(html)); ) starts.push({ id: Number(m[1]), at: m.index, head: m[0] });
  for (let i = 0; i < starts.length; i++) {
    const { id, at, head } = starts[i];
    const block = html.slice(at, starts[i + 1]?.at ?? at + 8000);
    const title = /item-card__title-anchor[^>]*>([\s\S]*?)<\/a>/.exec(block);
    const shop = /item-card__shop-name">([\s\S]*?)<\/div>/.exec(block);
    const shopUrl = /item-card__shop-name-anchor[^>]*href="([^"]*)"/.exec(block);
    const cat = /item-card__category-anchor[^>]*>([\s\S]*?)<\/a>/.exec(block);
    items.push({
      id,
      name: title ? textOf(title[1]) : attr(head, "data-product-name") ?? "",
      price: Number(attr(head, "data-product-price") ?? 0),
      shop: shop ? textOf(shop[1]) : attr(head, "data-product-brand") ?? "",
      shopUrl: shopUrl ? decode(shopUrl[1]) : "",
      category: cat ? textOf(cat[1]) : "",
      url: `https://booth.pm/ja/items/${id}`,
      thumbnail: "",
      images: [...block.matchAll(/data-original="([^"]*)"/g)].map((x) => bigImage(decode(x[1]))).slice(0, 8),
    });
  }
  const total = /([\d,]+)\s*件/.exec(html);
  return { total: total ? Number(total[1].replace(/,/g, "")) : null, items };
}

/** スキの数（まとめて引く。引けなければ付けない） */
async function addWishes(items: { id: number; wishes?: number }[]): Promise<void> {
  if (items.length === 0) return;
  try {
    const qs = items.map((i) => `item_ids%5B%5D=${i.id}`).join("&");
    const body = JSON.parse(await get(`https://accounts.booth.pm/wish_lists.json?${qs}`));
    const counts: Record<string, number> = body?.wishlists_counts ?? {};
    for (const it of items) if (counts[it.id] != null) it.wishes = counts[it.id];
  } catch {
    /* スキ数は無くても探せる */
  }
}

export async function searchBooth(o: Parameters<typeof searchUrl>[0]): Promise<BoothSearchResult> {
  const url = searchUrl(o);
  const { total, items } = parseSearch(await get(url));
  await addWishes(items);
  for (const it of items) {
    it.thumbnail = it.images[0] ?? "";
    remember(it);
  }
  return { url, total, page: o.page ?? 1, items };
}

// ---------------------------------------------------------------------------
// 返答の商品カード（Claude は品の id だけを書き、画面がここから名前・値段・絵を引く）
// ---------------------------------------------------------------------------

const cards = new Map<number, BoothCard & { owned?: boolean }>();

function remember(c: BoothCard & { owned?: boolean }) {
  const prev = cards.get(c.id);
  // 絵は多い方を残す（一覧のカードは 4 枚まで、品の JSON は全部ある）
  const images = prev && prev.images.length > c.images.length ? prev.images : c.images;
  cards.set(c.id, { ...prev, ...c, images, thumbnail: images[0] ?? c.thumbnail, wishes: c.wishes ?? prev?.wishes, owned: c.owned ?? prev?.owned });
  if (cards.size > 3000) cards.delete(cards.keys().next().value!);
}

export async function boothCards(ids: number[]): Promise<(BoothCard & { owned?: boolean })[]> {
  const out: (BoothCard & { owned?: boolean })[] = [];
  for (const id of ids) {
    let c = cards.get(id);
    if (!c) {
      // 検索で見ていない品（Claude が id を知っていた・前の会話）は1品の JSON から作る
      try {
        await getBoothItem(id);
      } catch {
        continue;
      }
      c = cards.get(id);
      if (!c) continue;
    }
    out.push(c);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1品
// ---------------------------------------------------------------------------

export type BoothItem = {
  id: number;
  name: string;
  url: string;
  price: string;
  shop: string;
  shopUrl: string;
  category: string;
  tags: string[];
  wishes: number | null;
  adult: boolean;
  publishedAt: string;
  description: string;
  images: string[];
  variations: { name: string; price: number; type: string; status: string }[];
  soldOut: boolean;
  endOfSale: boolean;
};

export async function getBoothItem(id: number): Promise<BoothItem> {
  const d = JSON.parse(await get(`https://booth.pm/ja/items/${id}.json`));
  const priceNum = Number(String(d.price ?? "").replace(/[^\d]/g, "")) || (d.variations?.[0]?.price ?? 0);
  remember({
    id: d.id,
    name: d.name ?? "",
    price: priceNum,
    shop: d.shop?.name ?? "",
    shopUrl: d.shop?.url ?? "",
    category: d.category?.name ?? "",
    url: `https://booth.pm/ja/items/${d.id}`,
    thumbnail: bigImage(d.images?.[0]?.original ?? ""),
    images: (d.images ?? []).slice(0, 8).map((im: { original?: string }) => bigImage(im.original ?? "")).filter(Boolean),
    wishes: d.wish_lists_count ?? undefined,
  });
  return {
    id: d.id,
    name: d.name ?? "",
    url: `https://booth.pm/ja/items/${d.id}`,
    price: d.price ?? "",
    shop: d.shop?.name ?? "",
    shopUrl: d.shop?.url ?? (d.shop?.subdomain ? `https://${d.shop.subdomain}.booth.pm/` : ""),
    category: d.category?.name ?? "",
    tags: (d.tags ?? []).map((t: { name: string }) => t.name),
    wishes: d.wish_lists_count ?? null,
    adult: !!d.is_adult,
    publishedAt: d.published_at ?? "",
    // 説明は長いことがある（対応アバターの一覧・規約）。頭の方に要るものが多い
    description: String(d.description ?? "").slice(0, 4000),
    images: (d.images ?? []).map((im: { original?: string }) => bigImage(im.original ?? "")).filter(Boolean).slice(0, 6),
    variations: (d.variations ?? []).map((v: { name?: string; price?: number; type?: string; status?: string }) => ({
      name: v.name ?? "",
      price: v.price ?? 0,
      type: v.type ?? "",
      status: v.status ?? "",
    })),
    soldOut: !!d.is_sold_out,
    endOfSale: !!d.is_end_of_sale,
  };
}

// ---------------------------------------------------------------------------
// 買った物（ログインが要る）
// ---------------------------------------------------------------------------

export class BoothLoginRequired extends Error {
  constructor() {
    super("booth_login_required");
  }
}

export type BoothOwned = {
  id: number | null;
  name: string;
  shop: string;
  url: string;
  thumbnail: string;
  files: { name: string; url: string }[];
};

/** 画面のブラウザが持っている BOOTH の Cookie（無ければ空） */
async function boothCookies(): Promise<string> {
  await browserSession.start();
  const cookies = await browserSession.cookiesFor(["https://accounts.booth.pm/", "https://booth.pm/"]);
  return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
}

/**
 * 買った物の一覧の HTML から品を読む。品ごとに、絵と名前のリンク（https://booth.pm/<言語>/items/<id>）、
 * ショップのリンク、ファイルごとの「ファイル名の div」と「落とすボタン（data-href=…/downloadables/<id>）」が並ぶ
 * （2026-11-12 の作り。品のリンクを区切りに読む）
 */
export function parseLibrary(html: string): BoothOwned[] {
  const out: BoothOwned[] = [];
  const itemRe = /href="(https:\/\/(?:[a-z0-9-]+\.)?booth\.pm\/(?:[a-z]{2}\/)?items\/(\d+))"/g;
  const marks: { id: number; at: number }[] = [];
  for (let m; (m = itemRe.exec(html)); ) {
    const id = Number(m[2]);
    if (marks.length && marks[marks.length - 1].id === id) continue;
    marks.push({ id, at: m.index });
  }
  for (let i = 0; i < marks.length; i++) {
    const { id, at } = marks[i];
    const block = html.slice(at, marks[i + 1]?.at ?? html.length);
    // 名前は品のリンクの中の文字（絵のリンクは文字が無い）
    let name = "";
    const linkRe = new RegExp(`items\\/${id}"[^>]*>([\\s\\S]*?)<\\/a>`, "g");
    for (let m; (m = linkRe.exec(block)); ) {
      const t = textOf(m[1]);
      if (t) {
        name = t;
        break;
      }
    }
    const shopM = /href="https:\/\/[a-z0-9-]+\.booth\.pm\/?"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    const img = /<img[^>]*src="(https:\/\/booth\.pximg\.net\/[^"]*\/i\/[^"]*)"/.exec(block);
    const files: { name: string; url: string }[] = [];
    const fileRe = /data-href="(https:\/\/booth\.pm\/downloadables\/\d+)"/g;
    let last = 0;
    for (let f; (f = fileRe.exec(block)); ) {
      // ファイル名は落とすボタンの手前にある、最後の文字だけの div
      const before = block.slice(last, f.index);
      const texts = [...before.matchAll(/>([^<>]+)</g)].map((x) => decode(x[1]).trim()).filter(Boolean);
      files.push({ url: decode(f[1]), name: texts[texts.length - 1] ?? "" });
      last = f.index;
    }
    const prev = out.find((o) => o.id === id);
    if (prev) {
      prev.files.push(...files);
      continue;
    }
    out.push({ id, name, shop: shopM ? textOf(shopM[1]) : "", url: `https://booth.pm/ja/items/${id}`, thumbnail: img ? decode(img[1]) : "", files });
  }
  return out.filter((o) => o.name || o.files.length);
}

export async function boothLibrary(o: { page?: number; gifts?: boolean }): Promise<{ url: string; items: BoothOwned[]; hasNext: boolean }> {
  const cookie = await boothCookies();
  if (!cookie) throw new BoothLoginRequired();
  const page = o.page ?? 1;
  const url = `https://accounts.booth.pm/library${o.gifts ? "/gifts" : ""}${page > 1 ? `?page=${page}` : ""}`;
  const res = await fetch(url, {
    headers: { "User-Agent": UA, "Accept-Language": "ja", Cookie: cookie },
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  // ログインしていなければログインの画面へ送られる
  if (res.status >= 300 && res.status < 400) throw new BoothLoginRequired();
  if (!res.ok) throw new Error(`BOOTH ${res.status}: ${url}`);
  const html = await res.text();
  if (/sign_in|ログインしてください/.test(html) && !/downloadables/.test(html)) throw new BoothLoginRequired();
  const items = parseLibrary(html);
  for (const it of items) {
    if (it.id != null) {
      const prev = cards.get(it.id);
      remember({
        id: it.id,
        name: it.name || prev?.name || "",
        price: prev?.price ?? 0,
        shop: it.shop || prev?.shop || "",
        shopUrl: prev?.shopUrl ?? "",
        category: prev?.category ?? "",
        url: `https://booth.pm/ja/items/${it.id}`,
        thumbnail: prev?.thumbnail || bigImage(it.thumbnail),
        images: prev?.images?.length ? prev.images : it.thumbnail ? [bigImage(it.thumbnail)] : [],
        owned: true,
      });
    }
  }
  // 読めなかったときは、作りを確かめられるように最後のページを控える（Cookie は含まない）
  if (items.length === 0) {
    try {
      fs.writeFileSync(path.join(config.configDir, "booth-library-last.html"), html);
    } catch {
      /* 控えられなくてもよい */
    }
  }
  const hasNext = new RegExp(`page=${page + 1}\\b`).test(html);
  return { url, items, hasNext };
}

/**
 * 買った物を全部（全ページ）。ページを順に読んで 10 分控える。Claude が言葉を変えて何度も探しても、
 * BOOTH には1回しか取りに行かない（1ページずつ読ませると、答えが大きくなってファイルに逃がされ、
 * Claude がそれを grep で読み直していた。2026-11-12）
 */
const allLibrary = new Map<string, { at: number; items: BoothOwned[] }>();

export async function boothLibraryAll(o: { gifts?: boolean; refresh?: boolean }): Promise<BoothOwned[]> {
  const key = o.gifts ? "gifts" : "library";
  const hit = allLibrary.get(key);
  if (!o.refresh && hit && Date.now() - hit.at < CACHE_MS) return hit.items;
  const items: BoothOwned[] = [];
  for (let page = 1; page <= 100; page++) {
    const r = await boothLibrary({ page, gifts: o.gifts });
    items.push(...r.items);
    if (!r.hasNext || r.items.length === 0) break;
  }
  allLibrary.set(key, { at: Date.now(), items });
  return items;
}

// ---------------------------------------------------------------------------
// サムネイル（画面に出す。外の画像は直接読み込ませず、ここで取って控える）
// ---------------------------------------------------------------------------

export function boothImageDir(): string {
  return path.join(config.configDir, "booth-images");
}

export function isBoothImageUrl(u: string): boolean {
  try {
    const url = new URL(u);
    return url.protocol === "https:" && (url.hostname === "booth.pximg.net" || url.hostname === "asset.booth.pm");
  } catch {
    return false;
  }
}

export async function boothImage(u: string): Promise<{ file: string; type: string }> {
  if (!isBoothImageUrl(u)) throw new Error("not a BOOTH image");
  const dir = boothImageDir();
  fs.mkdirSync(dir, { recursive: true });
  const ext = /\.(png|gif|webp)(?:$|\?)/i.exec(u)?.[1]?.toLowerCase() ?? "jpg";
  const file = path.join(dir, crypto.createHash("sha1").update(u).digest("hex") + "." + ext);
  const type = ext === "jpg" ? "image/jpeg" : `image/${ext}`;
  if (fs.existsSync(file)) return { file, type };
  // booth.pximg.net は Referer が BOOTH でないと断る
  const res = await fetch(u, { headers: { "User-Agent": UA, Referer: "https://booth.pm/" }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`image ${res.status}`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  // 控えは新しい 2000 枚まで
  const files = fs.readdirSync(dir);
  if (files.length > 2000) {
    const sorted = files
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => a.t - b.t);
    for (const { f } of sorted.slice(0, files.length - 2000)) fs.rmSync(path.join(dir, f), { force: true });
  }
  return { file, type };
}
