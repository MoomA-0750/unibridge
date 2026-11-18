"use client";

import { useEffect, type RefObject } from "react";

// ---------------------------------------------------------------------------
// タブの帯があふれているかを見て、帯に data-crowded を立てる（CSS が選んでいないタブを
// アイコンだけにし、選んでいるタブを縮められるようにする。globals.css・ui.module.css）。
//
// ★以前は「帯の幅が 320px まで」で決めていた。スマホの全幅（約 370px）にタブが 5 つ並ぶと
//   あふれるのに当てはまらず、しかも選んでいるタブを縮める決まりだけはいつも効いていたので、
//   選んでいるタブ（Claude・Hierarchy）が幅 16px まで潰れ、名前が消えてアイコンが隣に
//   はみ出した（2026-11-18、本人のスマホのスクショ）。
// アイコンだけにすると帯が空いて、あふれていないと判断して戻す…を繰り返さないよう、
// 名前を出したときに要った幅を覚えておき、帯がその幅に届いたときだけ戻す
// ---------------------------------------------------------------------------

const ATTR = "data-crowded";

function check(strip: HTMLElement, need: WeakMap<HTMLElement, number>): void {
  const crowded = strip.hasAttribute(ATTR);
  if (!crowded) {
    if (strip.scrollWidth > strip.clientWidth + 1) {
      need.set(strip, strip.scrollWidth);
      strip.setAttribute(ATTR, "");
    }
    return;
  }
  // 名前を出すのに要った幅に届いたら戻す（タブが減ったときのために、今の中身でも見積もり直す）
  if (strip.clientWidth >= (need.get(strip) ?? Infinity)) strip.removeAttribute(ATTR);
}

export function useCrowdedTabStrips(root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const need = new WeakMap<HTMLElement, number>();
    const watched = new Set<HTMLElement>();
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) check(e.target as HTMLElement, need);
    });
    const scan = () => {
      for (const strip of el.querySelectorAll<HTMLElement>(".dv-tabs-container")) {
        if (!watched.has(strip)) {
          watched.add(strip);
          ro.observe(strip);
        }
        // タブが増えた・減った・選び直した
        if (strip.hasAttribute(ATTR)) {
          // 戻したらあふれるかを測り直す（タブが減ったとき）
          strip.removeAttribute(ATTR);
          const over = strip.scrollWidth > strip.clientWidth + 1;
          need.set(strip, strip.scrollWidth);
          if (over) strip.setAttribute(ATTR, "");
        } else check(strip, need);
      }
    };
    let queued = 0;
    // タブの帯の中の変化（タブの足し引き・選び直し）だけを見る（ほかの部品のクラスの変化で毎回測らない）
    const inStrip = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest(".dv-tabs-container, .dv-groupview") != null;
    const mo = new MutationObserver((records) => {
      if (!records.some((r) => inStrip(r.target) && (r.type === "childList" || (r.target as Element).classList?.contains("dv-tab")))) return;
      if (queued) return;
      queued = requestAnimationFrame(() => {
        queued = 0;
        scan();
      });
    });
    mo.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    scan();
    return () => {
      mo.disconnect();
      ro.disconnect();
      if (queued) cancelAnimationFrame(queued);
    };
  }, [root]);
}
