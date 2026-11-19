"use client";

import { useEffect } from "react";

// ---------------------------------------------------------------------------
// 切り替え（seg・segItem・segItemOn から作るもの: Preview の「本家／大きい絵」、ファイルの一覧／アイコン、
// Scene の道具など）と、パネルのタブ（dockview の dv-active-tab）で、選んだ印を前の位置から新しい位置へ
// 滑らせる（2026-11-19、本人の頼み「スライダーやタブバーに動きを」）。
//
// 部品ごとに書かず、画面全体で1つ置く。選んだ印のクラスが同じ親の中で付け替わったのを見て、前の位置に
// 同じ色・角丸の面を置き、新しい位置へ動かす（その間は選んだ側の面を消す）。面は親の後ろ（z-index -1、
// 親を isolation: isolate）に置くので、字の上には来ない。
//   - 滑っている途中で次を押したら、今いる面の位置から向きを変える（跳ばない。ui-motion の割り込み）
//   - 動きを減らす設定では滑らせない（色が切り替わるだけ）
//   - 位置が同じ（並び替えで同じ所）なら動かさない
// ---------------------------------------------------------------------------

const DURATION_MS = 180;
const EASING = "cubic-bezier(0.23, 1, 0.32, 1)";

type Kind = "seg" | "tab";

function kindOf(cls: string): Kind | null {
  if (/(^|\s)ui_segItemOn__/.test(cls) || /(^|\s)segItemOn(\s|$)/.test(cls)) return "seg";
  if (/(^|\s)dv-active-tab(\s|$)/.test(cls)) return "tab";
  return null;
}

/** 滑っている面（親ごとに1つ） */
const ghosts = new WeakMap<Element, { ghost: HTMLElement; target: HTMLElement; off: HTMLElement | null; anim: Animation }>();

/** 外れた側の位置と、そのときの面の見た目（付け替わった瞬間はまだ選んだときの色。新しい側は色の変化の途中で透明） */
type From = { rect: DOMRect; bg: string; radius: string; shadow: string; el: HTMLElement | null };

function glide(el: HTMLElement, src: From) {
  let from = src.rect;
  const parent = el.parentElement;
  if (!parent) return;
  // 途中の面があれば、その今の位置から始める
  const running = ghosts.get(parent);
  if (running) {
    from = running.ghost.getBoundingClientRect();
    running.anim.cancel();
    running.ghost.remove();
    delete running.target.dataset.gliding;
    if (running.off) delete running.off.dataset.glideOff;
    ghosts.delete(parent);
  }
  const to = el.getBoundingClientRect();
  if (to.width === 0 || (Math.abs(from.left - to.left) < 1 && Math.abs(from.top - to.top) < 1 && Math.abs(from.width - to.width) < 1)) return;
  const bg = src.bg;
  if (!bg || bg === "transparent" || bg === "rgba(0, 0, 0, 0)") return;

  const pcs = getComputedStyle(parent);
  if (pcs.position === "static") parent.style.position = "relative";
  parent.style.isolation = "isolate";
  const pr = parent.getBoundingClientRect();
  const ox = parent.scrollLeft - parent.clientLeft - pr.left;
  const oy = parent.scrollTop - parent.clientTop - pr.top;

  const ghost = document.createElement("div");
  ghost.setAttribute("aria-hidden", "true");
  Object.assign(ghost.style, {
    position: "absolute",
    left: "0px",
    top: "0px",
    width: `${to.width}px`,
    height: `${to.height}px`,
    background: bg,
    borderRadius: src.radius,
    boxShadow: src.shadow,
    pointerEvents: "none",
    zIndex: "-1",
  } satisfies Partial<CSSStyleDeclaration>);
  parent.appendChild(ghost);
  el.dataset.gliding = "";
  // 外れた側は、色をゆっくり抜かずにすぐ消す（滑る面と二重に見えないように）
  if (src.el) src.el.dataset.glideOff = "";

  const anim = ghost.animate(
    [
      { transform: `translate(${from.left + ox}px, ${from.top + oy}px)`, width: `${from.width}px`, height: `${from.height}px` },
      { transform: `translate(${to.left + ox}px, ${to.top + oy}px)`, width: `${to.width}px`, height: `${to.height}px` },
    ],
    { duration: DURATION_MS, easing: EASING },
  );
  ghosts.set(parent, { ghost, target: el, off: src.el, anim });
  const done = () => {
    if (ghosts.get(parent)?.ghost !== ghost) return;
    ghosts.delete(parent);
    ghost.remove();
    delete el.dataset.gliding;
    if (src.el) delete src.el.dataset.glideOff;
  };
  anim.onfinish = done;
  anim.oncancel = done;
}

/**
 * 外れた側を少しの間覚えておく。★dockview は「前のタブから外す」と「新しいタブに付ける」を別々の書き換えで行い、
 * 同じまとまりの中で組にできなかった（タブが滑らなかった）
 */
const recentOff = new WeakMap<Element, { from: From; at: number }>();
const RECENT_MS = 300;
/** 付いた側も少しの間覚えておく（外す方が後に来たとき） */
const recentOn = new WeakMap<Element, { el: HTMLElement; at: number }>();
/** 最後にタブを押した時刻（dockview がタブを作り直すのを見張る間） */
let lastTabDownAt = -Infinity;

export function SegmentGlide() {
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const mo = new MutationObserver((muts) => {
      if (reduce.matches) return;
      // 同じ書き換えの中で「外れた側」の位置と「付いた側」を集めて、同じ親どうしで組にする
      const off = new Map<Element, From>();
      const on: HTMLElement[] = [];
      for (const m of muts) {
        // 作り直されて現れたタブ（dockview）
        if (m.type === "childList") {
          // タブを押した直後だけ探す（画面の書き換えのたびに探すと重い）
          if (performance.now() - lastTabDownAt > RECENT_MS) continue;
          for (const n of m.addedNodes) {
            if (!(n instanceof HTMLElement)) continue;
            const found = n.classList.contains("dv-active-tab") ? [n] : [...n.querySelectorAll<HTMLElement>(".dv-active-tab")];
            for (const t of found) if (t.parentElement && recentOff.has(t.parentElement)) on.push(t);
          }
          continue;
        }
        const el = m.target;
        if (!(el instanceof HTMLElement)) continue;
        const now = kindOf(el.className);
        const was = kindOf(m.oldValue ?? "");
        if (was && !now && el.parentElement) {
          const cs = getComputedStyle(el);
          const from: From = { rect: el.getBoundingClientRect(), bg: cs.backgroundColor, radius: cs.borderRadius, shadow: cs.boxShadow, el };
          off.set(el.parentElement, from);
          recentOff.set(el.parentElement, { from, at: performance.now() });
          // 付く方が先に来ていたら、ここで組にする（その時の色は外れた側から読めている）
          const r = recentOn.get(el.parentElement);
          if (r && performance.now() - r.at < RECENT_MS && r.el !== el && kindOf(r.el.className)) {
            recentOn.delete(el.parentElement);
            recentOff.delete(el.parentElement);
            glide(r.el, from);
          }
        }
        else if (now && !was) on.push(el);
      }
      for (const el of on) {
        const parent = el.parentElement;
        if (!parent) continue;
        let from = off.get(parent) ?? null;
        if (!from) {
          const r = recentOff.get(parent);
          if (r && performance.now() - r.at < RECENT_MS && r.from.el !== el) from = r.from;
        }
        recentOff.delete(parent);
        // 外れた側が見つからない（先に外れていた）ときは、滑っている面から
        const running = ghosts.get(parent);
        if (!from && running) {
          const g = getComputedStyle(running.ghost);
          from = { rect: running.ghost.getBoundingClientRect(), bg: g.backgroundColor, radius: g.borderRadius, shadow: g.boxShadow, el: null };
        }
        if (from) glide(el, from);
        else recentOn.set(parent, { el, at: performance.now() });
      }
    });
    mo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class"], attributeOldValue: true, childList: true });

    // ★dockview はタブを押すとタブの要素ごと作り直し、クラスの付け替えが来なかった（外れた側はもう測れない）。
    //   押した瞬間に、その帯の今の選んだタブを覚え、作り直されて現れた新しい選んだタブと組にする
    const onDown = (e: PointerEvent) => {
      if (reduce.matches) return;
      const tab = (e.target as Element | null)?.closest?.(".dv-tab");
      const bar = tab?.parentElement;
      if (!tab || !bar || tab.classList.contains("dv-active-tab")) return;
      const active = bar.querySelector<HTMLElement>(":scope > .dv-active-tab");
      if (!active) return;
      const cs = getComputedStyle(active);
      lastTabDownAt = performance.now();
      recentOff.set(bar, {
        from: { rect: active.getBoundingClientRect(), bg: cs.backgroundColor, radius: cs.borderRadius, shadow: cs.boxShadow, el: null },
        at: performance.now(),
      });
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      mo.disconnect();
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, []);
  return null;
}
