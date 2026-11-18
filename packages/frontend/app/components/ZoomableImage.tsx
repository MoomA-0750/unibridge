"use client";

import { useRef, useState } from "react";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// 押すと同じ画面で大きく出す絵（Claude パネルの写真・添付した絵。2026-11-18、本人の頼み）。
// ★以前は押すと別のタブで開いていた。スマホではタブが増えて戻りにくい。
//
// - 大きく出すのは <dialog>（showModal。上の層・フォーカスの閉じ込め・Esc をブラウザに任せる）
// - 外側を押す・Esc・「閉じる」で閉じる
// - 絵を押すと、画面に収める ⇄ 元の大きさ（はみ出す分はスクロール）を切り替える
// - 動き（本人の頼み）: 開くときは押した絵の場所から広がり、閉じるときはその場所へ縮んで戻る（どこから来て
//   どこへ戻るかを見せる）。開く 260ms・閉じる 180ms。幕は CSS で薄く出し入れする。動きを減らす設定では
//   広がり・縮みをやめ、フェードだけにする
//   ★閉じる動きを見せるため、closedby="any" は使わない（ブラウザが即座に閉じる）。外側を押したのと Esc は
//   こちらで受けて、縮み終えてから close() する
// ---------------------------------------------------------------------------

const OPEN_MS = 260;
const CLOSE_MS = 180;
const EASE_OUT = "cubic-bezier(0.2, 0, 0, 1)";
const EASE_IN = "cubic-bezier(0.3, 0, 1, 1)";

function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 大きい絵を、小さい絵の場所・大きさに重ねる変形（大きい絵の真ん中を基準に） */
function fromRect(big: DOMRect, small: DOMRect): string {
  if (!big.width || !big.height || !small.width || !small.height) return "none";
  const dx = small.left + small.width / 2 - (big.left + big.width / 2);
  const dy = small.top + small.height / 2 - (big.top + big.height / 2);
  return `translate(${dx}px, ${dy}px) scale(${small.width / big.width}, ${small.height / big.height})`;
}

/**
 * 動いている途中なら、今の姿（変形と濃さ）を返して、その動きを止める。次の動きはここから始める。
 * ★開く途中で閉じると、止めた瞬間に絵がいったん大きい姿へ跳んでから縮んでいた（2026-11-18 の録画）
 */
function takeCurrent(el: HTMLElement, anim: Animation | null): Keyframe | null {
  if (!anim || anim.playState !== "running") {
    anim?.cancel();
    return null;
  }
  const cs = getComputedStyle(el);
  const now: Keyframe = { transform: cs.transform, opacity: cs.opacity };
  anim.cancel();
  return now;
}

export function ZoomableImage({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const t = useT();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const thumbRef = useRef<HTMLImageElement>(null);
  const bigRef = useRef<HTMLImageElement>(null);
  const anim = useRef<Animation | null>(null);
  const closing = useRef(false);
  const [actual, setActual] = useState(false);

  const open = () => {
    const d = dialogRef.current;
    if (!d) return;
    setActual(false);
    closing.current = false;
    d.removeAttribute("data-closing");
    // 閉じる途中で開き直したときは、まだ開いている（そのまま縮みかけの所から広げ直す）
    if (!d.open) d.showModal();
    const big = bigRef.current;
    const thumb = thumbRef.current;
    if (!big || !thumb) return;
    const from = takeCurrent(big, anim.current);
    const run = () => {
      const keyframes = reducedMotion()
        ? [from ?? { opacity: 0 }, { opacity: 1 }]
        : [from ?? { transform: fromRect(big.getBoundingClientRect(), thumb.getBoundingClientRect()), opacity: 0.6 }, { transform: "none", opacity: 1 }];
      anim.current = big.animate(keyframes, { duration: reducedMotion() ? 120 : OPEN_MS, easing: EASE_OUT });
    };
    // 大きい絵の大きさが決まってから（同じ絵なのでたいていは読み込み済み）
    if (big.complete && big.naturalWidth) run();
    else big.addEventListener("load", run, { once: true });
  };

  const close = () => {
    const d = dialogRef.current;
    if (!d?.open || closing.current) return;
    closing.current = true;
    d.setAttribute("data-closing", "");
    const big = bigRef.current;
    const thumb = thumbRef.current;
    const finish = () => {
      closing.current = false;
      // 先に閉じてから印を外す（逆だと、幕が一瞬濃く戻って見える）
      d.close();
      d.removeAttribute("data-closing");
    };
    if (!big || !thumb) return finish();
    // 開く途中なら、今の姿から縮める（元の大きさでスクロールしていても、今見えている位置から）
    const from = takeCurrent(big, anim.current);
    const to = fromRect(big.getBoundingClientRect(), thumb.getBoundingClientRect());
    const keyframes = reducedMotion()
      ? [from ?? { opacity: 1 }, { opacity: 0 }]
      : [from ?? { transform: "none", opacity: 1 }, { transform: to, opacity: 0.4 }];
    const a = big.animate(keyframes, { duration: reducedMotion() ? 100 : CLOSE_MS, easing: EASE_IN, fill: "forwards" });
    anim.current = a;
    a.onfinish = () => {
      finish();
      a.cancel();
    };
    a.oncancel = () => {
      if (closing.current) finish();
    };
  };

  return (
    <>
      <button
        type="button"
        className={styles.zoomTrigger}
        onClick={open}
        aria-label={t("image_zoom.open")}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- backend が控えた絵をそのまま出す */}
        <img ref={thumbRef} src={src} alt={alt} loading="lazy" className={className} />
      </button>
      <dialog
        ref={dialogRef}
        className={styles.zoomDialog}
        aria-label={alt || t("image_zoom.title")}
        onCancel={(e) => {
          // Esc: すぐ閉じずに、縮めてから閉じる
          e.preventDefault();
          close();
        }}
        onClick={(e) => {
          // 絵の外（dialog 自身）を押したら閉じる
          if (e.target === e.currentTarget) close();
        }}
      >
        <div className={styles.zoomBar}>
          <a href={src} target="_blank" rel="noreferrer noopener" className={styles.zoomBarButton}>
            {t("image_zoom.new_tab")}
          </a>
          <button type="button" className={styles.zoomBarButton} onClick={close}>
            {t("image_zoom.close")}
          </button>
        </div>
        <div
          className={actual ? styles.zoomStageActual : styles.zoomStage}
          onClick={(e) => {
            if (e.target === e.currentTarget) close();
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- 同じ絵を大きく出す */}
          <img
            ref={bigRef}
            src={src}
            alt={alt}
            className={actual ? styles.zoomImageActual : styles.zoomImage}
            title={t(actual ? "image_zoom.fit" : "image_zoom.actual")}
            onClick={() => setActual((v) => !v)}
          />
        </div>
      </dialog>
    </>
  );
}
