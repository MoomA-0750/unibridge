// ---------------------------------------------------------------------------
// サーバー（Next.js の中継・backend）との接続が一時的に切れたときの扱い。
//
// ★本人の指摘: ブラウザアプリから離れて戻ったとき・ページを読み込み直したあとに、API との通信エラーが
//   よく出て、何度か読み込み直さないと消えないこともあった。スマホ（tailscale serve）では、裏に回った
//   ページの通信をブラウザが切り、戻った直後は回線がつながり直す途中のことがある。backend の
//   起動し直し（反映・Unity の入れ替え）の間も、中継が 502 などを返す。
//   こうした一時的な失敗は、読むだけの頼みなら自分でやり直し、画面には赤いエラーとして出さない
// ---------------------------------------------------------------------------

/** 一時的な失敗か（つながらない・中継が相手に届かない・Unity の入れ替え中） */
export function isTransientError(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const status = (e as { status?: unknown }).status;
  const code = (e as { code?: unknown }).code;
  const message = String((e as { message?: unknown }).message ?? "");
  if (code === "unreachable") return true;
  if (status === 0 || status === 502 || status === 503 || status === 504) return true;
  if (e instanceof TypeError) return true;
  // 中継（Next.js の rewrites）は、backend に届かないと本文が「Internal Server Error」だけの 500 を返す。
  // backend 自身の 500 は JSON で理由を言うので、これとは分けられる
  if (status === 500 && /^\s*Internal Server Error\s*$/i.test(message)) return true;
  return TRANSIENT_MESSAGE.test(message);
}

/**
 * 中継やブラウザが出す、つながらないときの言葉。backend が Unity の入れ替え中に返すものも含む
 * （常駐との通信が切れた・待ち受けが無い）
 */
const TRANSIENT_MESSAGE =
  /Failed to fetch|NetworkError|Load failed|network connection was lost|ECONNREFUSED|ECONNRESET|socket hang up|fetch failed|Could not reach the backend|常駐との通信に失敗/i;

function visible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

/** ページが表に出るまで待つ（裏の間にやり直しても、ブラウザがまた切るだけなので） */
export function waitUntilVisible(): Promise<void> {
  if (visible()) return Promise.resolve();
  return new Promise((resolve) => {
    const on = () => {
      if (!visible()) return;
      document.removeEventListener("visibilitychange", on);
      resolve();
    };
    document.addEventListener("visibilitychange", on);
  });
}

/**
 * つながり直したかもしれない合図（表に戻った・回線が戻った・戻るボタンでページが戻った）。
 * 合図のたびに `handler` を呼ぶ。外すための関数を返す
 */
export function onReconnectSignal(handler: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const onVisible = () => {
    if (visible()) handler();
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", handler);
  window.addEventListener("pageshow", handler);
  return () => {
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("online", handler);
    window.removeEventListener("pageshow", handler);
  };
}

/** 読むだけの頼みをやり直す間隔（ms）。合わせて約4秒待つ */
export const RETRY_DELAYS_MS = [300, 1000, 2500];

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
