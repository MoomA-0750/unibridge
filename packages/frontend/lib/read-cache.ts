// =============================================================================
// 読むモードの画面側のキャッシュ（パネル＝タブごと）。
//   - 最近読んだページの HTML（取り直す前のコピー）と、読んでいた位置を覚える。「戻る・進む」・映像との切り替え・
//     パネルの付け直しで、サーバーの返事を待たずに先に出し、裏で取り直して差分で直す
//   - HTML は大きい（0.5〜3MB）のでモジュールのメモリだけに置く。位置は sessionStorage にも置き、画面を読み込み
//     直しても（F5）同じページなら戻す
// React の state に置かないのは、読む／映像の切り替えで BrowserReadView が作り直されても残すため
// =============================================================================

export type CachedPage = { url: string; title: string; html: string; hash: string | null; y: number; at: number };

const PER_TAB = 6;
const MAX_BYTES = 40 * 1024 * 1024;
const tabs = new Map<string, Map<string, CachedPage>>();
const lastUrl = new Map<string, string>();
let bytes = 0;

const posKey = (tab: string, url: string) => `ub.read.pos.${tab}.${url.slice(0, 500)}`;

function evict() {
  while (bytes > MAX_BYTES) {
    // いちばん古いもの（全タブで）を手放す
    let oldest: { tab: string; url: string; at: number } | null = null;
    for (const [tab, m] of tabs) for (const [url, p] of m) if (!oldest || p.at < oldest.at) oldest = { tab, url, at: p.at };
    if (!oldest) return;
    const m = tabs.get(oldest.tab)!;
    bytes -= m.get(oldest.url)!.html.length;
    m.delete(oldest.url);
  }
}

/** 取ったページを覚える（位置は前の値を引き継ぐ） */
export function rememberPage(tab: string, page: { url: string; title: string; html: string; hash?: string | null }): void {
  if (!page.url || !page.html) return;
  let m = tabs.get(tab);
  if (!m) tabs.set(tab, (m = new Map()));
  const old = m.get(page.url);
  if (old) {
    bytes -= old.html.length;
    m.delete(page.url);
  }
  m.set(page.url, { url: page.url, title: page.title, html: page.html, hash: page.hash ?? null, y: old?.y ?? readPos(tab, page.url), at: Date.now() });
  bytes += page.html.length;
  lastUrl.set(tab, page.url);
  while (m.size > PER_TAB) {
    const k = m.keys().next().value as string;
    bytes -= m.get(k)!.html.length;
    m.delete(k);
  }
  evict();
}

export function cachedPage(tab: string, url: string): CachedPage | null {
  return tabs.get(tab)?.get(url) ?? null;
}

/** このタブで最後に出したページ（作り直されたとき、先に出す） */
export function lastPage(tab: string): CachedPage | null {
  const u = lastUrl.get(tab);
  return u ? cachedPage(tab, u) : null;
}

function readPos(tab: string, url: string): number {
  try {
    const v = Number(window.sessionStorage.getItem(posKey(tab, url)));
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}

/** 読んでいた位置（覚えていなければ 0） */
export function savedPos(tab: string, url: string): number {
  return cachedPage(tab, url)?.y ?? readPos(tab, url);
}

export function savePos(tab: string, url: string, y: number): void {
  const p = cachedPage(tab, url);
  if (p) p.y = y;
  try {
    if (y > 0) window.sessionStorage.setItem(posKey(tab, url), String(Math.round(y)));
    else window.sessionStorage.removeItem(posKey(tab, url));
  } catch {
    /* 覚えられなくてもよい */
  }
}

// 「戻る・進む」を押した直後は、移った先のページを読んでいた位置に戻す（普通にリンクで移ったときは一番上から）
const historyNavAt = new Map<string, number>();
export function markHistoryNav(tab: string): void {
  historyNavAt.set(tab, Date.now());
}
/** 「戻る・進む」を押してから 15 秒以内か（1 回使ったら消える） */
export function takeHistoryNav(tab: string): boolean {
  const at = historyNavAt.get(tab) ?? 0;
  historyNavAt.delete(tab);
  return Date.now() - at < 15_000;
}
