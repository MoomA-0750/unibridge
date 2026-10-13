/**
 * テーマ（配色）の選択。
 *
 * **保存先は端末ごと（localStorage）。** スマホとPCから同じbackendを見る
 * 使い方なので、片方をダークにしたらもう片方も変わるのは違う
 * （2026-08-12のQ5-b）。backendには持たせない。
 */

import { PALETTE_INIT_SNIPPET, SHAPE_INIT_SNIPPET } from "./palette";

export type ThemeChoice = "system" | "light" | "dark";
/** 実際に当たっている配色（"system" を解決したもの） */
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "unibridge-theme";

export function isThemeChoice(v: unknown): v is ThemeChoice {
  return v === "system" || v === "light" || v === "dark";
}

// 選択肢の名前は辞書（`lib/i18n`）に置く。ここに文字列で持つと、
// 言語を切り替えても**モジュールを読み込んだ時の言語のまま**残る

/**
 * 描画前に `<html data-theme>` を立てるスクリプト。
 *
 * **`<body>` の先頭に置いて同期実行させる。** Reactが動いてから当てると、
 * 一瞬もう片方のテーマが出てから切り替わる。
 * `globals.css` は `data-theme` だけを見ていて `@media (prefers-color-scheme)`
 * を持たないので、「端末に合わせる」の解決もここでやりきる。
 *
 * localStorageは環境によっては読むだけで例外になる（プライベートモード等）ので、
 * 落ちても既定のダークで表示が続くようにtry/catchで包む。
 */
export const THEME_INIT_SCRIPT = `(function(){try{var k=${JSON.stringify(
  THEME_STORAGE_KEY
)};var t=localStorage.getItem(k);if(t!=="light"&&t!=="dark"){t=window.matchMedia("(prefers-color-scheme: light)").matches?"light":"dark"}document.documentElement.setAttribute("data-theme",t)}catch(e){}${PALETTE_INIT_SNIPPET}${SHAPE_INIT_SNIPPET}})()`;

/** 端末の設定（"system" のときに当たる配色） */
export function systemTheme(): ResolvedTheme {
  return typeof window !== "undefined" &&
    window.matchMedia("(prefers-color-scheme: light)").matches
    ? "light"
    : "dark";
}

/** 保存されている選択を読む（未保存・壊れている場合は "system"） */
export function readThemeChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY);
    return isThemeChoice(v) ? v : "system";
  } catch {
    return "system";
  }
}

/**
 * 選択を保存し、`<html>` に当てる。
 *
 * "system" は**保存を消す**（値として残すと、後で既定の判定を変えたときに
 * 古い選択に縛られる）。
 */
export function applyThemeChoice(choice: ThemeChoice): ResolvedTheme {
  const resolved: ResolvedTheme = choice === "system" ? systemTheme() : choice;
  document.documentElement.setAttribute("data-theme", resolved);
  try {
    if (choice === "system") localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // 保存できなくても、今の表示は切り替わっている。黙って続ける
  }
  return resolved;
}
