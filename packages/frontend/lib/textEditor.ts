// ---------------------------------------------------------------------------
// テキストのパネルで開くファイル（Project の「テキストで開く」・ダブルクリック・Console のトレースから）。
// パネルがまだ無いときは開いてから聞き始めるので、控えておいて渡す（Animation パネルと同じ）
// ---------------------------------------------------------------------------

const OPEN_TEXT_EVENT = "unibridge:open-text";
let pending: string | null = null;

/** テキストとして開ける拡張子（Unity のプロジェクトでよく書くもの） */
const TEXT_EXT = /\.(cs|shader|cginc|hlsl|compute|uss|uxml|json|asmdef|asmref|txt|md|xml|yaml|yml|csv|ini|cfg|gitignore|gitattributes)$/i;

export function isTextFile(path: string): boolean {
  return TEXT_EXT.test(path);
}

export function requestOpenText(path: string): void {
  pending = path;
  window.dispatchEvent(new CustomEvent(OPEN_TEXT_EVENT, { detail: path }));
}

export function onOpenText(handler: (path: string) => void): () => void {
  if (pending) {
    const p = pending;
    pending = null;
    queueMicrotask(() => handler(p));
  }
  const fn = (e: Event) => {
    pending = null;
    handler((e as CustomEvent<string>).detail);
  };
  window.addEventListener(OPEN_TEXT_EVENT, fn);
  return () => window.removeEventListener(OPEN_TEXT_EVENT, fn);
}
