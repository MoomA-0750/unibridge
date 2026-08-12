"use client";

import { useEffect } from "react";
import { applyThemeChoice, readThemeChoice } from "@/lib/theme";

/**
 * 「端末に合わせる」を選んでいる間、OSのテーマ切り替えに追従する。
 *
 * `globals.css` から `@media (prefers-color-scheme)` を外した（色の組を
 * 2か所に持たないため）ので、**追従はここでやらないと止まる。**
 * 初回の適用は `<body>` 先頭のスクリプトが済ませているので、ここは変化だけを見る。
 *
 * 選択の正はlocalStorageなので、変化のたびに読み直せば設定パネルと状態を
 * 共有しなくても食い違わない。
 */
export function ThemeWatcher() {
  useEffect(() => {
    const mql = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = () => {
      if (readThemeChoice() === "system") applyThemeChoice("system");
    };
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  return null;
}
