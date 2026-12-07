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
  // Unity の絵の欄に打つ口（UnityKeyCatcher）。押しただけで焦点が移るので、Ctrl+Z・Ctrl+S は効かせる
  if (el.hasAttribute("data-unity-keys")) return false;
  // ★チェックボックス・ボタン・スライダーは文字を打たない（Hierarchy の有効無効を押した直後に
  //   Ctrl+Z が効かなかった）
  if (el instanceof HTMLInputElement) {
    return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"].includes(el.type);
  }
  return el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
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

// ---------------------------------------------------------------------------
// Unity と同じショートカット（編集画面）。
//
// 何が起きるかは受け手（パネル）が決める。ここは「どのキーが何か」と「今どこを触っているか」だけ。
// 触っている場所（スコープ）は、最後に押した・フォーカスしたパネルの `data-shortcut-scope`。
// ★GameObject の操作（Delete・Ctrl+D など）は Hierarchy・Scene を触っているときだけ効かせる。
//   Project を触っているときの Delete で、Hierarchy の物が消えてはいけない
// ---------------------------------------------------------------------------

export type ShortcutScope = "hierarchy" | "scene" | "inspector" | "project" | "files" | "other";

export type ShortcutId =
  | "undo"
  | "redo"
  | "deselect-all"
  | "select-children"
  | "invert-selection"
  | "save-scene"
  | "play"
  | "pause"
  | "step"
  | "create-empty"
  | "create-empty-child"
  | "toggle-active"
  | "duplicate"
  | "delete"
  | "rename"
  | "copy"
  | "cut"
  | "paste"
  | "paste-child"
  | "select-all"
  | "frame"
  | "tool-view"
  | "tool-move"
  | "tool-rotate"
  | "tool-scale"
  | "tool-rect"
  | "toggle-pivot"
  | "toggle-space"
  | "maximize"
  | "panel-scene"
  | "panel-game"
  | "panel-inspector"
  | "panel-hierarchy"
  | "panel-project"
  | "panel-console"
  | "scene-walk"
  | "scene-fly";

type Where = "anywhere" | "objects" | "scene";

/** 一覧（ヘルプに出す順）。keys は表示用。where: anywhere どこでも / objects Hierarchy・Scene / scene Scene・Hierarchy の道具 */
export const SHORTCUTS: { id: ShortcutId; keys: string; where: Where }[] = [
  { id: "undo", keys: "Ctrl+Z", where: "anywhere" },
  { id: "redo", keys: "Ctrl+Y", where: "anywhere" },
  { id: "save-scene", keys: "Ctrl+S", where: "anywhere" },
  { id: "play", keys: "Ctrl+P", where: "anywhere" },
  { id: "pause", keys: "Ctrl+Shift+P", where: "anywhere" },
  { id: "step", keys: "Ctrl+Alt+P", where: "anywhere" },
  { id: "panel-scene", keys: "Ctrl+1", where: "anywhere" },
  { id: "panel-game", keys: "Ctrl+2", where: "anywhere" },
  { id: "panel-inspector", keys: "Ctrl+3", where: "anywhere" },
  { id: "panel-hierarchy", keys: "Ctrl+4", where: "anywhere" },
  { id: "panel-project", keys: "Ctrl+5", where: "anywhere" },
  { id: "panel-console", keys: "Ctrl+Shift+C", where: "anywhere" },
  { id: "maximize", keys: "Shift+Space", where: "anywhere" },
  { id: "create-empty", keys: "Ctrl+Shift+N", where: "objects" },
  { id: "create-empty-child", keys: "Alt+Shift+N", where: "objects" },
  { id: "toggle-active", keys: "Alt+Shift+A", where: "objects" },
  { id: "duplicate", keys: "Ctrl+D", where: "objects" },
  { id: "delete", keys: "Delete", where: "objects" },
  { id: "rename", keys: "F2", where: "objects" },
  { id: "copy", keys: "Ctrl+C", where: "objects" },
  { id: "cut", keys: "Ctrl+X", where: "objects" },
  { id: "paste", keys: "Ctrl+V", where: "objects" },
  { id: "paste-child", keys: "Ctrl+Shift+V", where: "objects" },
  { id: "select-all", keys: "Ctrl+A", where: "objects" },
  { id: "deselect-all", keys: "Shift+D", where: "objects" },
  { id: "select-children", keys: "Shift+C", where: "objects" },
  { id: "invert-selection", keys: "Ctrl+I", where: "objects" },
  { id: "frame", keys: "F", where: "objects" },
  { id: "tool-view", keys: "Q", where: "scene" },
  { id: "tool-move", keys: "W", where: "scene" },
  { id: "tool-rotate", keys: "E", where: "scene" },
  { id: "tool-scale", keys: "R", where: "scene" },
  { id: "tool-rect", keys: "T", where: "scene" },
  { id: "toggle-pivot", keys: "Z", where: "scene" },
  { id: "toggle-space", keys: "X", where: "scene" },
  // 一覧に出すだけ（Scene の枠が受ける。PreviewPanel の onKeyDown）
  { id: "scene-walk", keys: "↑ ↓ ← →", where: "scene" },
  { id: "scene-fly", keys: "RMB + W A S D Q E", where: "scene" },
];

/** 押されたキーがどのショートカットか（Mac では ⌘ も Ctrl として扱う） */
export function matchShortcut(e: KeyboardEvent): ShortcutId | null {
  const ctrl = e.ctrlKey || e.metaKey;
  const { shiftKey: shift, altKey: alt } = e;
  const code = e.code;
  const letter = /^Key([A-Z])$/.exec(code)?.[1] ?? "";
  const digit = /^Digit([0-9])$/.exec(code)?.[1] ?? "";
  if (ctrl && !alt) {
    if (!shift) {
      if (letter === "Z") return "undo";
      if (letter === "Y") return "redo";
      if (letter === "I") return "invert-selection";
      if (letter === "S") return "save-scene";
      if (letter === "P") return "play";
      if (letter === "D") return "duplicate";
      if (letter === "C") return "copy";
      if (letter === "X") return "cut";
      if (letter === "V") return "paste";
      if (letter === "A") return "select-all";
      // ★Cmd+数字は Mac のブラウザが使うので Ctrl だけ（Unity も Mac は Cmd だが、ここでは取れない）
      if (e.ctrlKey && !e.metaKey) {
        if (digit === "1") return "panel-scene";
        if (digit === "2") return "panel-game";
        if (digit === "3") return "panel-inspector";
        if (digit === "4") return "panel-hierarchy";
        if (digit === "5") return "panel-project";
      }
    } else {
      if (letter === "Z") return "redo";
      if (letter === "P") return "pause";
      if (letter === "N") return "create-empty";
      if (letter === "V") return "paste-child";
      if (letter === "C") return "panel-console";
    }
    return null;
  }
  if (ctrl && alt && !shift && letter === "P") return "step";
  if (alt && shift && !ctrl) {
    if (letter === "N") return "create-empty-child";
    if (letter === "A") return "toggle-active";
    return null;
  }
  if (ctrl || alt) return null;
  if (shift) {
    if (code === "Space") return "maximize";
    if (letter === "D") return "deselect-all";
    if (letter === "C") return "select-children";
    return null;
  }
  if (code === "Delete" || (code === "Backspace" && e.metaKey)) return "delete";
  if (code === "F2") return "rename";
  if (letter === "F") return "frame";
  if (letter === "Q") return "tool-view";
  if (letter === "W") return "tool-move";
  if (letter === "E") return "tool-rotate";
  if (letter === "R") return "tool-scale";
  if (letter === "T") return "tool-rect";
  if (letter === "Z") return "toggle-pivot";
  if (letter === "X") return "toggle-space";
  return null;
}

/** 表示用のキー（メニューの右に出す） */
export function keysOf(id: ShortcutId): string | undefined {
  return SHORTCUTS.find((s) => s.id === id)?.keys;
}

export function whereOf(id: ShortcutId): Where {
  return SHORTCUTS.find((s) => s.id === id)?.where ?? "anywhere";
}

let lastScope: ShortcutScope = "other";
if (typeof document !== "undefined") {
  const track = (e: Event) => {
    const el = (e.target as Element | null)?.closest?.("[data-shortcut-scope]");
    lastScope = (el?.getAttribute("data-shortcut-scope") as ShortcutScope | null) ?? "other";
  };
  document.addEventListener("pointerdown", track, { capture: true });
  document.addEventListener("focusin", track, { capture: true });
}

/** 最後に触ったパネル */
export function currentShortcutScope(): ShortcutScope {
  return lastScope;
}

export const SHORTCUT_EVENT = "unibridge:shortcut";

/** 受け手（パネル）へ知らせる。受け手が処理したら true を返すように detail.handled を立てる */
export function emitShortcut(id: ShortcutId): boolean {
  const detail = { id, handled: false };
  window.dispatchEvent(new CustomEvent(SHORTCUT_EVENT, { detail }));
  return detail.handled;
}

/** ショートカットを受ける。handler が true を返したら処理済み（ブラウザの既定の動きを止める） */
export function onShortcut(handler: (id: ShortcutId) => boolean | void): () => void {
  const fn = (e: Event) => {
    const d = (e as CustomEvent<{ id: ShortcutId; handled: boolean }>).detail;
    if (handler(d.id)) d.handled = true;
  };
  window.addEventListener(SHORTCUT_EVENT, fn);
  return () => window.removeEventListener(SHORTCUT_EVENT, fn);
}
