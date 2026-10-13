/**
 * 配色の選択（テーマのライト／ダークとは別。どちらの明るさにも同じ名前の組がある）。
 *
 * 保存先はテーマと同じく端末ごと（localStorage）。`<html data-palette>` に当て、
 * 色の組そのものは `globals.css` の `[data-palette]` に置く。
 * 既定（linear）は属性を立てない（`:root` の組がそれ）
 */

export const PALETTES = [
  "linear",
  "geist",
  "shadcn",
  "github",
  "catppuccin",
  "nord",
  "rosepine",
  "unibridge",
] as const;
export type Palette = (typeof PALETTES)[number];

export const DEFAULT_PALETTE: Palette = "linear";
export const PALETTE_STORAGE_KEY = "unibridge-palette";

/** 設定に出す見本の色（ダーク・ライトそれぞれ: 背景・面・文字・差し色） */
export const PALETTE_SWATCHES: Record<Palette, { dark: string[]; light: string[] }> = {
  linear: { dark: ["#08090a", "#1a1b1e", "#f7f8f8", "#5e6ad2"], light: ["#f4f5f8", "#ffffff", "#282a30", "#5e6ad2"] },
  geist: { dark: ["#000000", "#1a1a1a", "#ededed", "#0070f3"], light: ["#fafafa", "#ffffff", "#171717", "#0070f3"] },
  shadcn: { dark: ["#09090b", "#18181b", "#fafafa", "#a1a1aa"], light: ["#f4f4f5", "#ffffff", "#09090b", "#71717a"] },
  github: { dark: ["#010409", "#161b22", "#e6edf3", "#2f81f7"], light: ["#f6f8fa", "#ffffff", "#1f2328", "#0969da"] },
  catppuccin: { dark: ["#11111b", "#313244", "#cdd6f4", "#89b4fa"], light: ["#dce0e8", "#eff1f5", "#4c4f69", "#1e66f5"] },
  nord: { dark: ["#242933", "#3b4252", "#eceff4", "#88c0d0"], light: ["#e5e9f0", "#eceff4", "#2e3440", "#5e81ac"] },
  rosepine: { dark: ["#191724", "#26233a", "#e0def4", "#c4a7e7"], light: ["#faf4ed", "#fffaf3", "#575279", "#907aa9"] },
  unibridge: { dark: ["#14161a", "#232730", "#e6e8ec", "#4a9eff"], light: ["#eceef2", "#ffffff", "#1b1f27", "#0b6bcb"] },
};

export function isPalette(v: unknown): v is Palette {
  return typeof v === "string" && (PALETTES as readonly string[]).includes(v);
}

/** 描画前に立てる（`THEME_INIT_SCRIPT` から呼ぶ。一瞬既定の色が出ないように） */
export const PALETTE_INIT_SNIPPET = `try{var p=localStorage.getItem(${JSON.stringify(
  PALETTE_STORAGE_KEY,
)});if(p&&${JSON.stringify(PALETTES)}.indexOf(p)>0)document.documentElement.setAttribute("data-palette",p)}catch(e){}`;

export function readPalette(): Palette {
  try {
    const v = localStorage.getItem(PALETTE_STORAGE_KEY);
    return isPalette(v) ? v : DEFAULT_PALETTE;
  } catch {
    return DEFAULT_PALETTE;
  }
}

/** 選択を保存し、`<html>` に当てる。既定は属性も保存も消す */
export function applyPalette(p: Palette): void {
  const el = document.documentElement;
  if (p === DEFAULT_PALETTE) el.removeAttribute("data-palette");
  else el.setAttribute("data-palette", p);
  try {
    if (p === DEFAULT_PALETTE) localStorage.removeItem(PALETTE_STORAGE_KEY);
    else localStorage.setItem(PALETTE_STORAGE_KEY, p);
  } catch {
    // 保存できなくても、今の表示は切り替わっている
  }
}

/**
 * 形（ボタン・タブ・パネルの形）。配色とは別に選ぶ。
 * islands（既定）はパネルを角丸の島にしてすき間で区切る（JetBrains の Islands）。
 * flat は線で区切る以前の形。ボタンや欄の形（shadcn / Radix）はどちらでも同じ
 * どちらも `<html data-shape>` に必ず立てる（CSS が属性で分かれる）
 */
export const SHAPES = ["islands", "flat"] as const;
export type Shape = (typeof SHAPES)[number];
export const DEFAULT_SHAPE: Shape = "islands";
export const SHAPE_STORAGE_KEY = "unibridge-shape";

export function isShape(v: unknown): v is Shape {
  return typeof v === "string" && (SHAPES as readonly string[]).includes(v);
}

export const SHAPE_INIT_SNIPPET = `var s=${JSON.stringify(DEFAULT_SHAPE)};try{var v=localStorage.getItem(${JSON.stringify(
  SHAPE_STORAGE_KEY,
)});if(v&&${JSON.stringify(SHAPES)}.indexOf(v)>=0)s=v}catch(e){}document.documentElement.setAttribute("data-shape",s);`;

export function readShape(): Shape {
  try {
    const v = localStorage.getItem(SHAPE_STORAGE_KEY);
    return isShape(v) ? v : DEFAULT_SHAPE;
  } catch {
    return DEFAULT_SHAPE;
  }
}

export function applyShape(s: Shape): void {
  document.documentElement.setAttribute("data-shape", s);
  try {
    if (s === DEFAULT_SHAPE) localStorage.removeItem(SHAPE_STORAGE_KEY);
    else localStorage.setItem(SHAPE_STORAGE_KEY, s);
  } catch {
    // 保存できなくても、今の表示は切り替わっている
  }
}
