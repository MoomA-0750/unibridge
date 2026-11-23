// 読むモードの画像・フォントの置き場。サーバーの Chromium が読み込んだものを、内容の印（sha1 の先頭 16 文字）で
// 持っておき、`GET /api/browser/res/:id` で配る。画面（クライアント）のブラウザは、読むモードのページの中で
// 近づいた画像だけをここから読む（ネイティブの遅延読み込み）。印は内容で決まるので、HTTP の長期キャッシュに載せられる。
// 合計の大きさに上限があり、古い順に手放す（手放した物をクライアントが持っていなければ、取り直せば戻る）

export type StoredResource = { type: string; body: Buffer };

const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const store = new Map<string, StoredResource>();
let total = 0;

/** 配ってよい種類だけ（画像・フォント）。スクリプトや HTML は置かない */
export function isServable(type: string): boolean {
  return /^image\/(png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon|svg\+xml)$/i.test(type) || /^(font\/|application\/(font|x-font|vnd\.ms-fontobject))/i.test(type);
}

export function putResource(id: string, r: StoredResource): void {
  if (!isServable(r.type) || !/^[0-9a-f]{16}$/.test(id)) return;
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
