"use client";

import { useEffect, useRef, useState } from "react";
import { openPreviewStream, updatePreviewStream } from "@/lib/api";
import { useHierarchy } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Game ビュー（Unity と同じ）。シーンのカメラ（Main Camera など）から見た絵を流す。
//
// Scene と同じストリームを「シーンのカメラで描く」指定で開く。視点は動かせない（カメラを動かすのは
// シーンの編集。Unity の Game ビューと同じ）。見えていない間は止める。
// ---------------------------------------------------------------------------

/** 1枚の画素数の上限（Scene のストリームと同じ考え方。大きい枠でも滑らかさを取る） */
const MAX_PIXELS = 960 * 540;

function sizeOf(el: HTMLElement): { width: number; height: number } {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let w = Math.max(64, el.clientWidth * dpr);
  let h = Math.max(64, el.clientHeight * dpr);
  const s = Math.min(1, Math.sqrt(MAX_PIXELS / (w * h)));
  w *= s;
  h *= s;
  const r = (v: number, max: number) => Math.min(max, Math.max(64, Math.round(v / 8) * 8));
  return { width: r(w, 1920), height: r(h, 1080) };
}

/** active: タブが見えているか。隠れている間は絵を流さない（接続を塞がない） */
export function GamePanel({ active = true }: { active?: boolean }) {
  const t = useT();
  const { dumpedScenePath } = useHierarchy();
  const viewRef = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const onVis = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  useEffect(() => {
    const el = viewRef.current;
    if (!el || !visible || !active) return;
    const controller = new AbortController();
    let n = 0;
    let shown: string | null = null;
    let ro: ResizeObserver | null = null;
    void (async () => {
      try {
        const size = sizeOf(el);
        const stream = await openPreviewStream(
          { ...size, quality: 75, scenePath: dumpedScenePath ?? undefined, game: true },
          controller.signal,
        );
        let sent = `${size.width}x${size.height}`;
        ro = new ResizeObserver(() => {
          const s = sizeOf(el);
          if (`${s.width}x${s.height}` === sent) return;
          sent = `${s.width}x${s.height}`;
          void updatePreviewStream(stream.sid, { n: ++n, ...s });
        });
        ro.observe(el);
        setError(null);
        for (;;) {
          const frame = await stream.next();
          if (!frame) break;
          if (shown) URL.revokeObjectURL(shown);
          shown = frame.url;
          setUrl(frame.url);
          void updatePreviewStream(stream.sid, { n: ++n, ack: frame.seq });
        }
      } catch (e) {
        if (!controller.signal.aborted) setError(e);
      }
    })();
    return () => {
      controller.abort();
      ro?.disconnect();
    };
  }, [visible, active, dumpedScenePath, attempt]);

  const noCamera = error instanceof Error && /no-game-camera|no enabled camera/i.test(error.message);

  return (
    <div className={styles.previewPanel}>
      <div className={styles.previewStage}>
        <div ref={viewRef} className={styles.gameViewport}>
          {url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={url} alt={t("game.alt")} draggable={false} />
          ) : (
            !error && <p className={styles.muted}>{t("preview.starting_stream")}</p>
          )}
        </div>
        {error ? (
          <div className={styles.previewOverlayNotes}>
            {noCamera ? (
              <p className={styles.muted}>{t("game.no_camera")}</p>
            ) : (
              <ErrorNotice error={error} onRetry={() => setAttempt((a) => a + 1)} />
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
