// 読むモードの画像・フォントの置き場。サーバーの Chromium が読み込んだものを、内容の印（sha1 の先頭 16 文字）で
// 持っておき、`GET /api/browser/res/:id` で配る。画面（クライアント）のブラウザは、読むモードのページの中で
// 近づいた画像だけをここから読む（ネイティブの遅延読み込み）。印は内容で決まるので、HTTP の長期キャッシュに載せられる。
// 合計の大きさに上限があり、古い順に手放す（手放した物をクライアントが持っていなければ、取り直せば戻る）

import crypto from "node:crypto";

export type StoredResource = { type: string; body: Buffer };

const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const store = new Map<string, StoredResource>();
let total = 0;

/** 配ってよい種類だけ（画像・フォント）。スクリプトや HTML は置かない */
export function isServable(type: string): boolean {
  return /^image\/(png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon|svg\+xml)$/i.test(type) || /^(font\/|application\/(font|x-font|vnd\.ms-fontobject))/i.test(type);
}

export function putResource(id: string, r: StoredResource): void {
  if (!isServable(r.type) || !isResourceId(id)) return;
  const old = store.get(id);
  if (old) {
    // 使われたものを新しい側へ
    store.delete(id);
    store.set(id, old);
    return;
  }
  store.set(id, r);
  total += r.body.length;
  while (total > MAX_TOTAL_BYTES && store.size > 1) {
    const oldest = store.keys().next().value as string;
    total -= store.get(oldest)!.body.length;
    store.delete(oldest);
  }
}

export function getResource(id: string): StoredResource | null {
  const r = store.get(id);
  if (!r) return null;
  store.delete(id);
  store.set(id, r);
  return r;
}

/** 試験用 */
export function resourceStoreSize(): { count: number; bytes: number } {
  return { count: store.size, bytes: total };
}

/** 印の形: 内容の印（16 桁）か、URL の印（`u` ＋ 15 桁） */
export function isResourceId(id: string): boolean {
  return /^[0-9a-f]{16}$/.test(id) || /^u[0-9a-f]{15}$/.test(id);
}

// ---------------------------------------------------------------------------
// URL の印: 撮った時点でサーバーのページがまだ読んでいなかった画像（遅延読み込みの、画面の外のもの）は、
// 中身の代わりに URL の印（`u…`）を付けておき、画面が近づいて読みに来たときに、サーバーのブラウザで取る
// （routes/browser.ts の GET /res/:id）。印は起動ごとに変わる塩・タブ・URL から作るので、外から URL を
// 当てて頼むことはできない（撮ったページに出た URL だけが引ける）
// ---------------------------------------------------------------------------
const SALT = crypto.randomBytes(16).toString("hex");
const MAX_URL_REFS = 50_000;
export type UrlRef = { tab: string; url: string; referer: string };
const urlRefs = new Map<string, UrlRef>();

export function registerUrl(tab: string, url: string, referer: string): string {
  const id = "u" + crypto.createHash("sha1").update(SALT).update("\0").update(tab).update("\0").update(url).digest("hex").slice(0, 15);
  urlRefs.delete(id);
  urlRefs.set(id, { tab, url, referer });
  while (urlRefs.size > MAX_URL_REFS) urlRefs.delete(urlRefs.keys().next().value as string);
  return id;
}

export function urlRef(id: string): UrlRef | null {
  return urlRefs.get(id) ?? null;
}
