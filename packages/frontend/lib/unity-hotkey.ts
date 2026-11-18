import type { MenuItemEntry } from "@unibridge/shared";
import { matchShortcut, type ShortcutId } from "./shortcuts";

// ---------------------------------------------------------------------------
// ツールのメニュー項目に付いた Unity のホットキー（`[MenuItem("Tools/Foo %#t")]` の `%#t`）。
// 一覧（UnibridgeMenus.cs）は実行に使うパスからホットキーを剥がし、生の文字列を rawPath に残している。
// %: Ctrl（Mac は Cmd）、#: Shift、&: Alt、_: 修飾なし。キーは英字・数字（剥がす規則と同じ）
// ---------------------------------------------------------------------------

export type UnityHotkey = { ctrl: boolean; shift: boolean; alt: boolean; key: string; display: string };

export function hotkeyOf(entry: Pick<MenuItemEntry, "path" | "rawPath">): UnityHotkey | null {
  const raw = entry.rawPath ?? "";
  if (!raw.startsWith(entry.path) || raw.length === entry.path.length) return null;
  const tail = raw.slice(entry.path.length).trim();
  const m = /^([%#&_^]+)([A-Za-z0-9])$/.exec(tail);
  if (!m) return null;
  const mods = m[1];
  const ctrl = mods.includes("%") || mods.includes("^");
  const shift = mods.includes("#");
  const alt = mods.includes("&");
  const key = m[2].toUpperCase();
  const display = [ctrl && "Ctrl", alt && "Alt", shift && "Shift", key].filter(Boolean).join("+");
  return { ctrl, shift, alt, key, display };
}

export function hotkeyMatches(h: UnityHotkey, e: KeyboardEvent): boolean {
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl !== h.ctrl || e.shiftKey !== h.shift || e.altKey !== h.alt) return false;
  const code = /^(?:Key|Digit)([A-Z0-9])$/.exec(e.code)?.[1];
  return code === h.key;
}

/** unibridge の同じキーのショートカット（そちらが先に効くので、ツールの項目には効かない） */
export function shadowingShortcut(h: UnityHotkey): ShortcutId | null {
  const code = /^[0-9]$/.test(h.key) ? `Digit${h.key}` : `Key${h.key}`;
  return matchShortcut({ ctrlKey: h.ctrl, metaKey: false, shiftKey: h.shift, altKey: h.alt, code } as KeyboardEvent);
}
