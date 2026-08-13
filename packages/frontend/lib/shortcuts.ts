/**
 * キーボードショートカットの判定（p.11）。
 *
 * **押されたキーの判定だけをここに置く。** 何が起きるかは押された側の
 * コンポーネントが決める（同じキーでも、見ているパネルによって意味が変わる）。
 */

/**
 * いま文字を打っている場所か。
 *
 * **修飾キーの付かないショートカット（`/`）を横取りしてはいけない場所。**
 * 名前に `/` を含むGameObjectを検索欄に打てなくなる。
 */
export function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return (
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" ||
    el.isContentEditable
  );
}

/** 保存（Cmd+S / Ctrl+S） */
export function isSaveKey(e: KeyboardEvent): boolean {
  return (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "s";
}

/**
 * 検索欄へ飛ぶ（`/` または Cmd+F / Ctrl+F）。
 *
 * `/` は**打っている最中は効かせない**。Cmd+Fの方は、飛ばす先が
 * 実際にあった時だけ `preventDefault` すること（無いパネルでは
 * ブラウザの検索を奪わない）。
 */
export function isSearchKey(e: KeyboardEvent): boolean {
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "f") {
    return true;
  }
  return (
    e.key === "/" &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.altKey &&
    !isTypingTarget(e.target)
  );
}

/**
 * パネルの切り替え（Ctrl+1〜9）。0起点の番号を返す。
 *
 * **Cmd+数字は使えない。** macOSのブラウザではブラウザ自身のタブ切り替えに
 * 予約されていて `preventDefault` が効かない。Ctrlなら空いている
 * （Windows/LinuxのChromeではCtrl+数字がタブ切り替えなので、そちらでは競合する）。
 *
 * `key` ではなく `code` を見るのは、日本語入力やAltの絡みで
 * `key` が数字以外になることがあるため。
 */
export function panelIndexFromKey(e: KeyboardEvent): number | null {
  if (!e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return null;
  const m = /^Digit([1-9])$/.exec(e.code);
  return m ? Number(m[1]) - 1 : null;
}
