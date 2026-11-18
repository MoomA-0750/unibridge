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

  // ★iPhone でホーム画面から開いたとき、状態バー（時刻の帯）の色を画面の背景に合わせる（theme-color）。
  //   状態バーを透かす形（black-translucent）では画面が帯の下まで入り込み、iOS が上の道具の並びごと
  //   ぼかして見えた（2026-11-19、本人の指摘）。帯は不透明にし、色だけ今のテーマ・配色の背景にそろえる
  useEffect(() => {
    const sync = () => {
      let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]:not([media])');
      if (!meta) {
        meta = document.createElement("meta");
        meta.name = "theme-color";
        document.head.appendChild(meta);
      }
      const bg = getComputedStyle(document.body).backgroundColor;
      if (bg && meta.content !== bg) meta.content = bg;
    };
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-palette", "data-shape"] });
    return () => mo.disconnect();
  }, []);

  return null;
}
