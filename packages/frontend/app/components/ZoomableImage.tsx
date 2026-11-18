"use client";

import { useRef, useState } from "react";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// 押すと同じ画面で大きく出す絵（Claude パネルの写真・添付した絵。2026-11-18、本人の頼み）。
// ★以前は押すと別のタブで開いていた。スマホではタブが増えて戻りにくい。
//
// - 大きく出すのは <dialog>（showModal。上の層・フォーカスの閉じ込め・Esc で閉じるをブラウザに任せる）
// - 外側を押すと閉じる（closedby="any"。Safari は未対応なので、押した先が dialog 自身なら閉じる）
// - 絵を押すと、画面に収める ⇄ 元の大きさ（はみ出す分はスクロール）を切り替える
// - 閉じるボタンと、別のタブで開くリンクも置く
// ---------------------------------------------------------------------------

export function ZoomableImage({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const t = useT();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [actual, setActual] = useState(false);
  const open = () => {
    setActual(false);
    dialogRef.current?.showModal();
  };
  return (
    <>
      <button type="button" className={styles.zoomTrigger} onClick={open} aria-label={t("image_zoom.open")}>
        {/* eslint-disable-next-line @next/next/no-img-element -- backend が控えた絵をそのまま出す */}
        <img src={src} alt={alt} loading="lazy" className={className} />
      </button>
      <dialog
        ref={dialogRef}
        className={styles.zoomDialog}
        aria-label={alt || t("image_zoom.title")}
        // closedby は React の型にまだ無い（Chrome 134・Firefox 141 から）。広げて渡す
        {...{ closedby: "any" }}
        onClick={(e) => {
          // closedby の無いブラウザ（Safari）: 絵の外（dialog 自身）を押したら閉じる
          if (e.target === e.currentTarget) e.currentTarget.close();
        }}
      >
        <div className={styles.zoomBar}>
          <a href={src} target="_blank" rel="noreferrer noopener" className={styles.zoomBarButton}>
            {t("image_zoom.new_tab")}
          </a>
          <button type="button" className={styles.zoomBarButton} onClick={() => dialogRef.current?.close()}>
            {t("image_zoom.close")}
          </button>
        </div>
        <div
          className={actual ? styles.zoomStageActual : styles.zoomStage}
          onClick={(e) => {
            if (e.target === e.currentTarget) dialogRef.current?.close();
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- 同じ絵を大きく出す */}
          <img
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
