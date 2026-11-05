// ---------------------------------------------------------------------------
// Game パネルのキー・マウスを、Unity の Input System のキーの名前に直す（UnibridgeGameInput.cs）。
// KeyboardEvent.code（配列の位置）で見るので、日本語の配列でも WASD は同じ場所になる
// ---------------------------------------------------------------------------

const NAMED: Record<string, string> = {
  Space: "Space",
  Enter: "Enter",
  NumpadEnter: "NumpadEnter",
  Escape: "Escape",
  Tab: "Tab",
  Backspace: "Backspace",
  ShiftLeft: "LeftShift",
  ShiftRight: "RightShift",
  ControlLeft: "LeftCtrl",
  ControlRight: "RightCtrl",
  AltLeft: "LeftAlt",
  AltRight: "RightAlt",
  MetaLeft: "LeftMeta",
  MetaRight: "RightMeta",
  ArrowUp: "UpArrow",
  ArrowDown: "DownArrow",
  ArrowLeft: "LeftArrow",
  ArrowRight: "RightArrow",
  Minus: "Minus",
  Equal: "Equals",
  BracketLeft: "LeftBracket",
  BracketRight: "RightBracket",
  Semicolon: "Semicolon",
  Quote: "Quote",
  Backquote: "Backquote",
  Backslash: "Backslash",
  Comma: "Comma",
  Period: "Period",
  Slash: "Slash",
  CapsLock: "CapsLock",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
};

/** KeyboardEvent.code → Input System の Key の名前（知らないものは null） */
export function unityKeyOf(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code;
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  if (/^Numpad[0-9]$/.test(code)) return code;
  return NAMED[code] ?? null;
}
