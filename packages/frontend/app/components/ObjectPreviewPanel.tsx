"use client";

import { useEffect, useRef, useState } from "react";
import { fetchObjectPreview, openPreviewStream, updatePreviewStream, type ObjectPreview } from "@/lib/api";
import { onUnityContentChanged } from "@/lib/events";
import { streamStats } from "@/lib/stream-stats";
import { createVideoSink, VideoStallError, type VideoSink } from "@/lib/video-sink";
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
/** 動かしている間の配信の画素数の上限（Scene の配信と同じ考え方。滑らかさを取る） */
const STREAM_MAX_PIXELS = 1920 * 1080;
/** 初めの角度。アバターは +Z を向いているので、正面から少し斜めに見る */
const INITIAL_ANGLE = { yaw: 210, pitch: 10, distance: 1 };
/** 寄り（1 で形に合わせた距離。小さいほど寄る）の範囲 */
const MIN_DISTANCE = 0.1;
const MAX_DISTANCE = 5;
/** 止まってから、細かい1枚を頼むまで */
const SETTLE_MS = 180;

type Angle = typeof INITIAL_ANGLE;

const clampDistance = (d: number) => Math.min(MAX_DISTANCE, Math.max(MIN_DISTANCE, d));
const angleKey = (a: Angle) => `${a.yaw.toFixed(1)}|${a.pitch.toFixed(1)}|${a.distance.toFixed(3)}`;

/** 枠の大きさ（画素）。長い辺を limit まで、画素数を maxPixels まで */
function pixelSize(el: HTMLElement, maxSide: number, maxPixels = Infinity): { width: number; height: number } {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  let w = Math.max(1, el.clientWidth * dpr);
  let h = Math.max(1, el.clientHeight * dpr);
  const k = Math.min(1, maxSide / Math.max(w, h), Math.sqrt(maxPixels / (w * h)));
  w *= k;
  h *= k;
  const step = (v: number) => Math.max(SIZE_STEP, Math.round(v / SIZE_STEP) * SIZE_STEP);
  return { width: step(w), height: step(h) };
}

/**
 * 選んだ物のプレビュー（Unity の Inspector の下のプレビューを、別のタブにしたもの）。
 *
 * Inspector と同じく、南京錠を掛けていなければ最後に選んだもの（シーンの物かアセット）に追従する。
 * 絵は Unity が自分で描く（Inspector の欄を撮らない。縦長になる・絵が付かないことが無い）。
 * ドラッグで回し、ホイール・2本指で寄る。ダブルクリックで初めの向きに戻す。
 *
 * ★回す・寄る間は Scene と同じ配信（H.264 の動画、`/api/preview/stream?object=1`）で流し、止まったら
 *   細かい1枚（長い辺 2048px まで）を上に重ねる。以前は動かすたびに1枚を頼んで待っていて、検証用アバタープロジェクト で
 *   1枚 100〜200ms、6〜9 枚／秒しか出なかった（2026-11-19、本人の「もっさりしている」）。動画で流せない
 *   端末・backend では、動かしている間だけ小さめの1枚を頼む
 */
export function ObjectPreviewPanel() {
  const t = useT();
  const { selectedNode, selectedAssetPath, selectionKind, dumpedScenePath } = useHierarchyPick(
    "selectedNode",
    "selectedAssetPath",
    "selectionKind",
    "dumpedScenePath",
  );
  const [locked, setLocked] = useState(false);
  const following =
    selectionKind === "asset" && selectedAssetPath
      ? { id: "", asset: selectedAssetPath }
      : { id: selectedNode?.id ?? "", asset: "" };
  const [shown, setShown] = useState(following);
  const [angle, setAngle] = useState<Angle>(INITIAL_ANGLE);
  if (!locked && (shown.id !== following.id || shown.asset !== following.asset)) {
    setShown(following);
    setAngle(INITIAL_ANGLE);
  }
  const angleRef = useRef(angle);

  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const update = () => {
      const next = pixelSize(el, MAX_SIDE);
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

  /** 細かい1枚。どの角度で描いたかを持つ（今の角度と同じときだけ重ねる） */
  const [preview, setPreview] = useState<(NonNullable<ObjectPreview> & { key: string }) | null | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [retry, setRetry] = useState(0);
  /** 頼んでいる途中か・その間に来た次の頼み */
  const flight = useRef<{ busy: boolean; next: (() => Promise<void>) | null }>({ busy: false, next: null });

  const targetId = shown.id;
  const targetAsset = shown.asset;
  const rev = `${revision}-${retry}`;

  // --- 配信（動かしている間の絵） --------------------------------------------------
  /** 配信が流れているか（流れていれば、動かしている間は細かい1枚を頼まない） */
  const [video, setVideo] = useState<VideoSink | null>(null);
  /** 配信で流せないと分かった（1枚ずつの頼みで動かす） */
  const [noStreamFor, setNoStreamFor] = useState<string | null>(null);
  const noStream = noStreamFor === `${shown.id}|${shown.asset}`;
  const setNoStream = (v: boolean) => setNoStreamFor(v ? `${shown.id}|${shown.asset}` : null);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const onVis = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);
  /** 描かれないまま止まった配信を開き直した回数（対象ごと。数回で諦めて1枚ずつにする） */
  const [reopen, setReopen] = useState(0);
  /** 配信へ視点を送る口（開いている間だけ） */
  const streamRef = useRef<{ sendPose: () => void } | null>(null);
  const rotatable = !!preview && preview.kind !== "texture" && preview.kind !== "static";
  // 形のある物と分かってから開く（テクスチャなどは回さない）。対象・中身の番号が変わったら開き直す
  const streamKind = preview?.kind;
  const canStream = !noStream && visible && !!size && (!!targetId || !!targetAsset) && (streamKind === "material" || streamKind === "mesh" || streamKind === "object");
  useEffect(() => {
    if (!canStream) return;
    const el = boxRef.current;
    const sink = createVideoSink();
    if (!el || !sink) {
      setNoStream(true);
      return;
    }
    const ctrl = new AbortController();
    const meter = streamStats("object-preview");
    sink.stats = meter;
    let sid = "";
    let n = 0;
    let lastSeq = 0;
    let sentKey = "";
    let sentSize = "";
    let inFlight = 0;
    let pending = false;
    const send = (extra: { ack?: number; delay?: number } = {}) => {
      if (!sid || ctrl.signal.aborted) return;
      if (inFlight >= 2 && extra.ack === undefined) {
        pending = true;
        return;
      }
      const a = angleRef.current;
      const s = pixelSize(el, MAX_SIDE, STREAM_MAX_PIXELS);
      const body: Parameters<typeof updatePreviewStream>[1] = { n: ++n, ...extra };
      if (angleKey(a) !== sentKey) {
        body.pose = { targetX: 0, targetY: 0, targetZ: 0, yaw: a.yaw, pitch: a.pitch, distance: a.distance, ortho: false };
        meter.onPoseSent(body.n);
        sentKey = angleKey(a);
      }
      if (`${s.width}x${s.height}` !== sentSize) {
        body.width = s.width;
        body.height = s.height;
        sentSize = `${s.width}x${s.height}`;
      }
      if (body.pose === undefined && body.width === undefined && extra.ack === undefined) return;
      inFlight += 1;
      updatePreviewStream(sid, body)
        .catch(() => {})
        .finally(() => {
          inFlight -= 1;
          if (pending) {
            pending = false;
            send();
          }
        });
    };
    streamRef.current = { sendPose: () => send() };
    const ro = new ResizeObserver(() => send());
    ro.observe(el);
    void (async () => {
      try {
        const a = angleRef.current;
        const s = pixelSize(el, MAX_SIDE, STREAM_MAX_PIXELS);
        sentKey = angleKey(a);
        sentSize = `${s.width}x${s.height}`;
        const stream = await openPreviewStream(
          {
            ...s,
            quality: 75,
            scenePath: dumpedScenePath ?? undefined,
            sink,
            object: { assetPath: targetAsset || undefined, targetId: targetId || undefined, rev, ...a },
          },
          ctrl.signal,
        );
        if (!stream.video) {
          // 動画にできない backend・端末。1枚ずつの頼みで動かす
          ctrl.abort();
          setNoStream(true);
          return;
        }
        sid = stream.sid;
        send();
        for (;;) {
          const frame = await stream.next();
          if (!frame) break;
          lastSeq = frame.seq;
          setVideo((cur) => (cur === sink ? cur : sink));
          send({ ack: sink.presentsFrames ? sink.ackSeq : lastSeq, ...(frame.delay !== null ? { delay: frame.delay } : {}) });
        }
      } catch (e) {
        if (ctrl.signal.aborted) return;
        // 描かれないまま止まっただけ（映し方は壊れていない）なら開き直す（Scene と同じ）
        if (sink.error instanceof VideoStallError && reopen < 3) {
          console.warn("[Preview] 絵が描かれなくなったので配信を開き直します");
          setReopen((r) => r + 1);
          return;
        }
        // 線で描けない（古い常駐・Unity が別の作業中など）。1枚ずつの頼みに戻す（理由は細かい1枚の方で出る）
        console.warn("[Preview] 配信で流せないので1枚ずつ頼みます", e);
        setNoStream(true);
      }
    })();
    return () => {
      ctrl.abort();
      ro.disconnect();
      streamRef.current = null;
      sink.dispose();
      setVideo(null);
    };
    // 角度は angleRef で送る（変わるたびに開き直さない）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canStream, targetId, targetAsset, rev, dumpedScenePath, reopen]);

  // 視点を変えたら配信へ送る
  useEffect(() => {
    angleRef.current = angle;
    streamRef.current?.sendPose();
  }, [angle]);

  // --- 細かい1枚 ---------------------------------------------------------------------
  /** 動かしている途中か（止まってから SETTLE_MS で false） */
  const [moving, setMoving] = useState(false);
  const settleTimer = useRef<number | undefined>(undefined);
  const touch = () => {
    setMoving(true);
    window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => setMoving(false), SETTLE_MS);
  };
  useEffect(() => () => window.clearTimeout(settleTimer.current), []);

  useEffect(() => {
    if (!size || (!targetId && !targetAsset)) return;
    // 配信で流れている間は、止まってから頼む
    if (moving && video) return;
    let cancelled = false;
    // 配信が無いときは、動かしている間は小さめの1枚で追いつかせる
    const ask = async () => {
      const el = boxRef.current;
      const want = moving && el ? pixelSize(el, 768) : size;
      const key = angleKey(angle);
      try {
        const got = await fetchObjectPreview(
          { assetPath: targetAsset || undefined, targetId: targetId || undefined, scenePath: dumpedScenePath ?? undefined },
          want,
          { ...angle, rev },
        );
        if (cancelled) {
          if (got) URL.revokeObjectURL(got.url);
          return;
        }
        setError(null);
        setPreview((prev) => {
          if (prev) URL.revokeObjectURL(prev.url);
          return got ? { ...got, key } : null;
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
  }, [targetId, targetAsset, size, angle, rev, moving, video, dumpedScenePath]);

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

  // --- 操作 -----------------------------------------------------------------------
  /** 押している指（2本で寄る） */
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);
  const pinch = useRef<{ d: number; distance: number } | null>(null);
  const nothingSelected = !targetId && !targetAsset;

  // ホイールで寄る（ページを送らないよう passive にしない）
  useEffect(() => {
    const el = boxRef.current;
    if (!el || !rotatable) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      setAngle((a) => ({ ...a, distance: clampDistance(a.distance * Math.exp(e.deltaY * unit * 0.0015)) }));
      touch();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [rotatable]);

  const pinchDistance = () => {
    const [p, q] = [...pointers.current.values()];
    return Math.hypot(p.x - q.x, p.y - q.y);
  };

  // 今の角度で描いた細かい1枚があれば重ねる（動かしている間は配信の動画だけ）
  const stillMatches = !!preview && (!video || preview.key === angleKey(angle));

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
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (pointers.current.size === 2) {
            drag.current = null;
            pinch.current = { d: pinchDistance(), distance: angle.distance };
          } else if (pointers.current.size === 1) {
            drag.current = { x: e.clientX, y: e.clientY, yaw: angle.yaw, pitch: angle.pitch };
          }
        }}
        onPointerMove={(e) => {
          if (!pointers.current.has(e.pointerId)) return;
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          const p = pinch.current;
          if (p && pointers.current.size >= 2) {
            const d = pinchDistance();
            if (d > 0) setAngle((a) => ({ ...a, distance: clampDistance((p.distance * p.d) / d) }));
            touch();
            return;
          }
          const d = drag.current;
          if (!d) return;
          setAngle((a) => ({
            ...a,
            yaw: d.yaw + (e.clientX - d.x) * 0.5,
            pitch: Math.max(-89, Math.min(89, d.pitch + (e.clientY - d.y) * 0.5)),
          }));
          touch();
        }}
        onPointerUp={(e) => {
          pointers.current.delete(e.pointerId);
          pinch.current = null;
          drag.current = null;
        }}
        onPointerCancel={(e) => {
          pointers.current.delete(e.pointerId);
          pinch.current = null;
          drag.current = null;
        }}
        onDoubleClick={() => {
          if (!rotatable) return;
          setAngle(INITIAL_ANGLE);
          touch();
        }}
      >
        {video && !nothingSelected && (
          // 動画は受け取り口にそのまま描かれる。ここはその置き場
          <div
            className={styles.objectPreviewLayer}
            ref={(host) => {
              if (host && video.element.parentElement !== host) host.replaceChildren(video.element);
            }}
          />
        )}
        {nothingSelected ? (
          <p className={styles.busyNotice}>{t("object_preview.no_selection")}</p>
        ) : preview === null ? (
          <p className={styles.busyNotice}>{t("object_preview.none")}</p>
        ) : preview && stillMatches ? (
          // backend が返す絵をそのまま出すだけなので next/image の最適化は不要
          // eslint-disable-next-line @next/next/no-img-element
          <img
            className={`${styles.objectPreviewImage}${video ? ` ${styles.objectPreviewLayer}` : ""}`}
            src={preview.url}
            alt={t("object_preview.alt")}
            draggable={false}
          />
        ) : null}
      </div>
    </div>
  );
}
