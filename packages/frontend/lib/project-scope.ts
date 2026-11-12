// ---------------------------------------------------------------------------
// このタブが開いているプロジェクトを、backend への要求で名乗る。
//
// ★backend は以前「今のプロジェクト」を1つだけ持ち、別のタブ・端末で別のプロジェクトを開くと
//   選び直しになって、前のタブの Unity が止まった。今は要求ごとにプロジェクトを名乗り
//   （ヘッダ X-Unibridge-Project）、backend はプロジェクトごとの Unity・仕事の列を使う。
//
// fetch は1か所で包んで、/api への要求に必ず付ける（呼ぶ所を全部直さずに済む）。
// ヘッダを付けられない要求（img の src・a の href・EventSource）は withProject() で URL に足す
// ---------------------------------------------------------------------------

export const PROJECT_HEADER = "X-Unibridge-Project";

let scopeId: string | null = null;

/** このタブのプロジェクトを決める（作業画面を開いたとき。一覧の画面では null） */
export function setProjectScope(id: string | null): void {
  scopeId = id;
}

export function projectScope(): string | null {
  return scopeId;
}

function isApiUrl(url: string): boolean {
  if (url.startsWith("/api/")) return true;
  try {
    const u = new URL(url, window.location.href);
    return u.origin === window.location.origin && u.pathname.startsWith("/api/");
  } catch {
    return false;
  }
}

/** URL に `project=` を足す（このタブがプロジェクトを開いているときだけ） */
export function withProject(url: string): string {
  if (!scopeId || !isApiUrl(url) || /[?&]project=/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}project=${encodeURIComponent(scopeId)}`;
}

/** fetch を包む（一度だけ） */
function install(): void {
  if (typeof window === "undefined") return;
  const w = window as unknown as { __unibridgeScopedFetch?: boolean };
  if (w.__unibridgeScopedFetch) return;
  w.__unibridgeScopedFetch = true;
  const original = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const id = scopeId;
    if (!id) return original(input, init);
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!isApiUrl(url)) return original(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has(PROJECT_HEADER)) headers.set(PROJECT_HEADER, id);
    return original(input, { ...init, headers });
  };
}

install();
