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

export const CONTROL_LABEL: Record<PreviewControlScheme, string> = {
  simple: "単純",
  unity: "本家Unity寄り",
};

export const CONTROL_HINT: Record<PreviewControlScheme, string> = {
  simple: "ドラッグで回転／ホイール・ピンチで拡縮／Shift・2本指で平行移動",
  unity: "Alt+ドラッグで回転／右ドラッグで見回し／中ドラッグで平行移動／WASDで移動",
};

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

