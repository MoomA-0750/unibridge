// =============================================================================
// X（旧 Twitter）を読む（Claude が改変例・使われている品を探すため）
//
// X の検索と投稿は、ログインしないと x.com からは読めない。FxTwitter（api.fxtwitter.com）が
// ログイン無しで JSON を出しているので、それを借りる（2026-11-13 に試した）:
// - 検索: /2/search?q=<言葉>&feed=latest|top|media&count=&cursor=
//   q には X の検索の書き方がそのまま効く（min_faves:300・filter:images・from:<名前>・-filter:replies…）
// - 1件: /2/conversation/<id> … 投稿・同じ人が続けた投稿（thread）・返信（replies）。改変例は
//   「使用アセット」を自分への返信に書くことが多いので、同じ人の返信も拾う
//
// ここで投稿ごとに要るところだけの短い形にして返す。本文の中の BOOTH の品の番号は抜き出して並べる
// （booth_item でそのまま引ける）。絵は pbs.twimg.com から取って控え、画面のカードと Claude が見る。
//
// 書き込み（いいね・投稿）はしない。読むだけ
// =============================================================================

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { config } from "../config.js";

const API = "https://api.fxtwitter.com";
/** 名乗る名前（連絡先は書かない） */
const UA = "unibridge (VRChat avatar editor; reads public posts)";

export type XFeed = "latest" | "top" | "media";

export type XPost = {
  id: string;
  url: string;
  /** @ の後の名前 */
  author: string;
  authorName: string;
  text: string;
  /** ISO 8601 */
  createdAt: string;
  likes: number;
  reposts: number;
  replies: number;
  views: number | null;
  /** 絵（pbs.twimg.com、大きさの指定は外してある。画面と Claude は xImageUrl で小さくして見る） */
  photos: string[];
  /** 動画のサムネイル（動画そのものは出さない） */
  videoThumbs: string[];
  /** 本文に書かれた BOOTH の品の番号 */
  boothItems: number[];
  /** 返信のとき、誰への返信か */
  replyingTo?: string;
};

// ---------------------------------------------------------------------------
// 取りに行く（同じものを短い間に何度も引かない）
// ---------------------------------------------------------------------------

const cache = new Map<string, { at: number; body: unknown }>();
const CACHE_MS = 10 * 60_000;

async function getJson(url: string): Promise<Record<string, unknown>> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.body as Record<string, unknown>;
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(25_000) });
  const text = await res.text();
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`FxTwitter ${res.status}: ${text.slice(0, 200)}`);
  }
  // FxTwitter は失敗も JSON（code・message）で返す
  if (!res.ok || (typeof body.code === "number" && body.code !== 200)) {
    throw new Error(`FxTwitter ${body.code ?? res.status}: ${String(body.message ?? body.error ?? "").slice(0, 200)}`);
  }
  cache.set(url, { at: Date.now(), body });
  if (cache.size > 300) cache.delete(cache.keys().next().value!);
  return body;
}

// ---------------------------------------------------------------------------
// 短い形にする
// ---------------------------------------------------------------------------

type RawMedia = { type?: string; url?: string; thumbnail_url?: string };
type RawStatus = {
  id?: string;
  url?: string;
  text?: string;
  created_timestamp?: number;
  likes?: number;
  reposts?: number;
  replies?: number;
  views?: number | null;
  author?: { screen_name?: string; name?: string };
  media?: { all?: RawMedia[]; photos?: RawMedia[]; videos?: RawMedia[] } | null;
  replying_to?: { screen_name?: string } | string | null;
};

/** 本文の中の BOOTH の品の番号（https://<shop>.booth.pm/items/123・https://booth.pm/ja/items/123） */
export function boothItemIds(text: string): number[] {
  const ids = new Set<number>();
  for (const m of text.matchAll(/booth\.pm\/(?:[a-z]{2}(?:-[a-z]+)?\/)?items\/(\d+)/gi)) ids.add(Number(m[1]));
  return [...ids];
}

/** pbs.twimg.com の絵の大きさの指定（?name=orig・?format=jpg&name=…）を外す */
function bareImage(u: string): string {
  try {
    const url = new URL(u);
    url.searchParams.delete("name");
    return url.toString();
  } catch {
    return u;
  }
}

export function toPost(s: RawStatus): XPost {
  const all = s.media?.all ?? [...(s.media?.photos ?? []), ...(s.media?.videos ?? [])];
  const text = s.text ?? "";
  const replyingTo = typeof s.replying_to === "string" ? s.replying_to : s.replying_to?.screen_name;
  return {
    id: String(s.id ?? ""),
    url: s.url ?? `https://x.com/i/status/${s.id}`,
    author: s.author?.screen_name ?? "",
    authorName: s.author?.name ?? "",
    text,
    createdAt: s.created_timestamp ? new Date(s.created_timestamp * 1000).toISOString() : "",
    likes: s.likes ?? 0,
    reposts: s.reposts ?? 0,
    replies: s.replies ?? 0,
    views: s.views ?? null,
    photos: all.filter((m) => m.type === "photo" && m.url).map((m) => bareImage(m.url!)),
    videoThumbs: all.filter((m) => m.type !== "photo" && m.thumbnail_url).map((m) => bareImage(m.thumbnail_url!)),
    boothItems: boothItemIds(text),
    ...(replyingTo ? { replyingTo } : {}),
  };
}

/** 返答のカードのために、読んだ投稿を控える（カードは id だけで出す） */
const known = new Map<string, XPost>();
function remember(p: XPost): XPost {
  if (!p.id) return p;
  known.delete(p.id);
  known.set(p.id, p);
  if (known.size > 1000) known.delete(known.keys().next().value!);
  return p;
}

// ---------------------------------------------------------------------------
// 検索・1件
// ---------------------------------------------------------------------------

export type XSearchResult = { query: string; feed: XFeed; posts: XPost[]; cursor: string | null };

export async function searchX(o: { query: string; feed?: XFeed; count?: number; cursor?: string }): Promise<XSearchResult> {
  const feed = o.feed ?? "top";
  const qs = new URLSearchParams({ q: o.query, feed });
  if (o.count) qs.set("count", String(Math.min(40, Math.max(1, Math.round(o.count)))));
  if (o.cursor) qs.set("cursor", o.cursor);
  const body = await getJson(`${API}/2/search?${qs}`);
  const posts = ((body.results as RawStatus[] | undefined) ?? []).map((s) => remember(toPost(s)));
  const cursor = (body.cursor as { bottom?: string } | undefined)?.bottom ?? null;
  return { query: o.query, feed, posts, cursor: posts.length ? cursor : null };
}

export type XConversation = {
  post: XPost;
  /** 同じ人が続けて書いた投稿（自分への返信の列。先頭は post） */
  thread: XPost[];
  /** 投稿した人自身の返信（「使用アセット」などが書かれやすい） */
  authorReplies: XPost[];
  /** ほかの人の返信 */
  replies: XPost[];
  /** 投稿・続き・本人の返信に書かれた BOOTH の品の番号 */
  boothItems: number[];
};

export async function getXConversation(id: string): Promise<XConversation> {
  if (!/^\d{1,25}$/.test(id)) throw new Error("bad post id");
  const body = await getJson(`${API}/2/conversation/${id}`);
  const post = remember(toPost(body.status as RawStatus));
  const thread = ((body.thread as RawStatus[] | null) ?? []).map((s) => remember(toPost(s)));
  const all = ((body.replies as RawStatus[] | null) ?? []).map((s) => remember(toPost(s)));
  const authorReplies = all.filter((p) => p.author === post.author);
  const replies = all.filter((p) => p.author !== post.author);
  const boothItems = [...new Set([post, ...thread, ...authorReplies].flatMap((p) => p.boothItems))];
  return { post, thread: thread.length ? thread : [post], authorReplies, replies, boothItems };
}

/** 返答のカード用（控えに無ければ1件ずつ引く） */
export async function xCards(ids: string[]): Promise<XPost[]> {
  const out: XPost[] = [];
  for (const id of ids) {
    const hit = known.get(id);
    if (hit) {
      out.push(hit);
      continue;
    }
    try {
      const body = await getJson(`${API}/2/status/${id}`);
      out.push(remember(toPost(body.status as RawStatus)));
    } catch {
      // 消された・鍵の付いた投稿は飛ばす
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 絵（画面に出す・Claude が見る。外の画像は直接読み込ませず、ここで取って控える）
// ---------------------------------------------------------------------------

export function isXImageUrl(u: string): boolean {
  try {
    const url = new URL(u);
    return url.protocol === "https:" && url.hostname === "pbs.twimg.com";
  } catch {
    return false;
  }
}

export type XImageSize = "small" | "medium" | "large";

export async function xImage(u: string, size: XImageSize = "small"): Promise<{ file: string; type: string }> {
  if (!isXImageUrl(u)) throw new Error("not an X image");
  const dir = path.join(config.configDir, "x-images");
  fs.mkdirSync(dir, { recursive: true });
  const url = new URL(u);
  url.searchParams.set("name", size);
  const src = url.toString();
  const ext = (url.searchParams.get("format") ?? /\.(png|webp|jpe?g)$/i.exec(url.pathname)?.[1] ?? "jpg").toLowerCase().replace("jpeg", "jpg");
  const file = path.join(dir, crypto.createHash("sha1").update(src).digest("hex") + "." + ext);
  const type = ext === "jpg" ? "image/jpeg" : `image/${ext}`;
  if (fs.existsSync(file)) return { file, type };
  const res = await fetch(src, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`image ${res.status}`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  // 控えは新しい 2000 枚まで
  const files = fs.readdirSync(dir);
  if (files.length > 2000) {
    const sorted = files.map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => a.t - b.t);
    for (const { f } of sorted.slice(0, files.length - 2000)) fs.rmSync(path.join(dir, f), { force: true });
  }
  return { file, type };
}
