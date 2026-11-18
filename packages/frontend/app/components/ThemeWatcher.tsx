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

  // ブラウザの帯の色（theme-color）を上のメニューバーの色に合わせる。Safari のアドレス欄の周り・Android の
  //   状態バーに効く（iPhone のホーム画面から開いたときは、メニューバー自身が状態バーの下まで伸びる）
  useEffect(() => {
    const sync = () => {
      let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]:not([media])');
      if (!meta) {
        meta = document.createElement("meta");
        meta.name = "theme-color";
        document.head.appendChild(meta);
      }
      // 上のメニューバー（AppHeader）の色。無い画面では背景の色
      const header = document.querySelector("header");
      const bg = getComputedStyle(header ?? document.body).backgroundColor;
      if (bg && meta.content !== bg) meta.content = bg;
    };
    sync();
    // メニューバーは画面が出来てから現れる
    const t = window.setTimeout(sync, 500);
    const mo = new MutationObserver(sync);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-palette", "data-shape"] });
    return () => {
      window.clearTimeout(t);
      mo.disconnect();
    };
  }, []);

  return null;
}
