"use client";

import { useEffect, useRef, useState } from "react";
import { fetchObjectPreview, type ObjectPreview } from "@/lib/api";
import { onUnityContentChanged } from "@/lib/events";
import { useHierarchyPick } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import { LockButton } from "./UnityInspectorPanel";
import styles from "../ui.module.css";

/** 頼む絵の長い辺の上限（Unity 側と同じ） */
// 長い辺の上限（画面の画素密度込み）。★1024 では Retina の広いパネルで荒かった（2026-11-18）
const MAX_SIDE = 2048;
/** 大きさは 32px 刻みで頼む（パネルを少し動かすたびに描き直させない） */
const SIZE_STEP = 32;
/** 初めの角度。アバターは +Z を向いているので、正面から少し斜めに見る */
const INITIAL_ANGLE = { yaw: 210, pitch: 10 };

/**
 * 選んだ物のプレビュー（Unity の Inspector の下のプレビューを、別のタブにしたもの）。
 *
 * Inspector と同じく、南京錠を掛けていなければ最後に選んだもの（シーンの物かアセット）に追従する。
 * 絵は Unity が自分で描く（Inspector の欄を撮らない。縦長になる・絵が付かないことが無い）。
 * ドラッグで回す。頼むのは同時に1件で、途中で動いた分は最後の角度だけ頼む
 */
export function ObjectPreviewPanel() {
  const t = useT();
  const { selectedNode, selectedAssetPath, selectionKind } = useHierarchyPick("selectedNode", "selectedAssetPath", "selectionKind");
  const [locked, setLocked] = useState(false);
  const following =
    selectionKind === "asset" && selectedAssetPath
      ? { id: "", asset: selectedAssetPath }
      : { id: selectedNode?.id ?? "", asset: "" };
  const [shown, setShown] = useState(following);
  const [angle, setAngle] = useState(INITIAL_ANGLE);
  if (!locked && (shown.id !== following.id || shown.asset !== following.asset)) {
    setShown(following);
    setAngle(INITIAL_ANGLE);
  }

  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const update = () => {
      const dpr = window.devicePixelRatio || 1;
      const k = Math.min(1, MAX_SIDE / Math.max(1, el.clientWidth * dpr, el.clientHeight * dpr));
      const step = (v: number) => Math.max(SIZE_STEP, Math.round((v * dpr * k) / SIZE_STEP) * SIZE_STEP);
      const next = { width: step(el.clientWidth), height: step(el.clientHeight) };
      setSize((s) => (s && s.width === next.width && s.height === next.height ? s : next));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /** Unity で中身が変わった（Material の値を変えた等）ら描き直す */
  const [revision, setRevision] = useState(0);
  useEffect(() => onUnityContentChanged(() => setRevision((r) => r + 1)), []);

  const [preview, setPreview] = useState<ObjectPreview | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [retry, setRetry] = useState(0);
  /** 頼んでいる途中か・その間に来た次の頼み */
  const flight = useRef<{ busy: boolean; next: (() => Promise<void>) | null }>({ busy: false, next: null });

  const targetId = shown.id;
  const targetAsset = shown.asset;
  useEffect(() => {
    if (!size || (!targetId && !targetAsset)) return;
    let cancelled = false;
    const ask = async () => {
      try {
        const got = await fetchObjectPreview({ assetPath: targetAsset || undefined, targetId: targetId || undefined }, size, angle);
        if (cancelled) {
          if (got) URL.revokeObjectURL(got.url);
          return;
        }
        setError(null);
        setPreview((prev) => {
          if (prev) URL.revokeObjectURL(prev.url);
          return got;
        });
      } catch (e) {
        if (!cancelled) setError(e);
      }
    };
    const f = flight.current;
    const pump = async () => {
      while (f.next) {
        const run = f.next;
        f.next = null;
        f.busy = true;
        try {
          await run();
        } finally {
          f.busy = false;
        }
      }
    };
    f.next = ask;
    if (!f.busy) void pump();
    return () => {
      cancelled = true;
    };
  }, [targetId, targetAsset, size, angle, revision, retry]);

  // 対象が変わったら前の絵を捨てる（別の物の絵を出したままにしない）
  const [shownKey, setShownKey] = useState(`${targetId}|${targetAsset}`);
  if (shownKey !== `${targetId}|${targetAsset}`) {
    setShownKey(`${targetId}|${targetAsset}`);
    setPreview(undefined);
    setError(null);
  }
  useEffect(() => () => {
    setPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return undefined;
    });
  }, []);

  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);
  const nothingSelected = !targetId && !targetAsset;
  const rotatable = !!preview && preview.kind !== "texture" && preview.kind !== "static";

  return (
    <div className={styles.objectPreviewPanel}>
      <div className={styles.objectPreviewBar}>
        <span className={styles.objectPreviewHint}>{rotatable ? t("object_preview.hint") : ""}</span>
        <LockButton locked={locked} onToggle={() => setLocked((v) => !v)} />
      </div>
      {error ? <ErrorNotice error={error} onRetry={() => setRetry((r) => r + 1)} /> : null}
      <div
        ref={boxRef}
        className={preview?.kind === "texture" ? styles.objectPreviewBoxChecker : styles.objectPreviewBox}
        style={{ cursor: rotatable ? "grab" : "default", touchAction: rotatable ? "none" : "auto" }}
        onPointerDown={(e) => {
          if (!rotatable) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, ...angle };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          setAngle({
            yaw: d.yaw + (e.clientX - d.x) * 0.5,
            pitch: Math.max(-89, Math.min(89, d.pitch + (e.clientY - d.y) * 0.5)),
          });
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
      >
        {nothingSelected ? (
          <p className={styles.busyNotice}>{t("object_preview.no_selection")}</p>
        ) : preview === null ? (
          <p className={styles.busyNotice}>{t("object_preview.none")}</p>
        ) : preview ? (
          // backend が返す絵をそのまま出すだけなので next/image の最適化は不要
          // eslint-disable-next-line @next/next/no-img-element
          <img className={styles.objectPreviewImage} src={preview.url} alt={t("object_preview.alt")} draggable={false} />
        ) : null}
      </div>
    </div>
  );
}
