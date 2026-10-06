/**
 * プレビューの視点操作の操作系。
 *
 * **保存先は端末ごと（localStorage）。** テーマ（`theme.ts`）と同じ扱いで、
 * スマホとPCから同じbackendを見る使い方をするため。**スマホでは修飾キーも
 * WASDも押せない**ので、片方に揃えると必ずどちらかが使えなくなる。
 * （2026-08-13のQ27。ユーザーの回答は「選べると嬉しい」）
 */

export type PreviewControlScheme = "simple" | "unity";

export const CONTROL_STORAGE_KEY = "unibridge.preview.controls";

// 操作系の名前と説明は辞書（`lib/i18n`）に置く。ここに文字列で持つと、
// 言語を切り替えても**モジュールを読み込んだ時の言語のまま**残る

export function isControlScheme(v: unknown): v is PreviewControlScheme {
  return v === "simple" || v === "unity";
}

/** 保存されている選択を読む（未保存・壊れている場合は "simple"） */
export function readControlScheme(): PreviewControlScheme {
  try {
    const v = localStorage.getItem(CONTROL_STORAGE_KEY);
    return isControlScheme(v) ? v : "simple";
  } catch {
    return "simple";
  }
}

/**
 * 選択を保存する。"simple" は**保存を消す**
 * （既定値として残すと、後で既定を変えたときに古い選択に縛られる。
 * `theme.ts` の "system" と同じ考え方）。
 */
export function writeControlScheme(scheme: PreviewControlScheme): void {
  try {
    if (scheme === "simple") localStorage.removeItem(CONTROL_STORAGE_KEY);
    else localStorage.setItem(CONTROL_STORAGE_KEY, scheme);
  } catch {
    // 保存できなくても今の画面は切り替わっている。黙って続ける
  }
}


/**
 * Scene の映し方。"stream" は動き続ける映像（既定）、"snapshot" は編集のたびに1枚ずつ撮る。
 * 端末ごと（localStorage）。回線の細いスマホでは 1 枚ずつの方が軽いので選べるようにする
 */
export type PreviewMode = "stream" | "snapshot";

export const MODE_STORAGE_KEY = "unibridge.preview.mode";

export function readPreviewMode(): PreviewMode {
  try {
    return localStorage.getItem(MODE_STORAGE_KEY) === "snapshot" ? "snapshot" : "stream";
  } catch {
    return "stream";
  }
}

/** 既定（stream）は保存を消す（操作系と同じ考え方） */
export function writePreviewMode(mode: PreviewMode): void {
  try {
    if (mode === "stream") localStorage.removeItem(MODE_STORAGE_KEY);
    else localStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch {
    // 保存できなくても今の画面は切り替わっている
  }
}
