"use client";

import { useEffect, useState, type RefObject } from "react";

/**
 * 要素が一度でも画面に入ったか（入ったら true のまま）。
 *
 * ★隠れている Claude タブ（dockview の裏のタブは display: none）でも、会話の中の値のカードが開いたとたんに値と写真を
 *   取りに行き、読み込みのたびに Unity の仕事を 28 件走らせていた。Scene の配信と Hierarchy がその後ろで約 1.5 秒
 *   待たされた（2026-11-20 の計測）。見えてから取りに行くために使う。display: none の中では交わらないので、
 *   タブを開くまで止まる。IntersectionObserver の無い環境では、すぐ true
 */
export function useSeen(ref: RefObject<Element | null>, rootMargin = "200px"): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true);
          io.disconnect();
        }
      },
      { rootMargin },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, rootMargin, seen]);
  return seen;
}
