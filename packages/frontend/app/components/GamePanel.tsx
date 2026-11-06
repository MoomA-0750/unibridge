"use client";

import { useEffect, useRef, useState } from "react";
import { openPreviewStream, sendGameInput, updatePreviewStream } from "@/lib/api";
import { unityKeyOf } from "@/lib/gameInput";
import { createVideoSink, type VideoSink } from "@/lib/video-sink";
import { useHierarchyPick } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Game ビュー（Unity と同じ）。シーンのカメラ（Main Camera など）から見た絵を流す。
//
// Scene と同じストリームを「シーンのカメラで描く」指定で開く。視点は動かせない（カメラを動かすのは
// シーンの編集。Unity の Game ビューと同じ）。見えていない間は止める。
//
// Play 中は「入力を送る」で、この枠のキー・マウスを Unity の Input System に送る（ClientSim で歩く・
// 見回すなど）。押すとマウスを捕まえ（動かした量を送る）、Esc で放す。Input System を使っていない
// プロジェクトでは送れないので、そう出す。
// ---------------------------------------------------------------------------

/** 1枚の画素数の上限（Scene のストリームと同じ考え方。大きい枠でも滑らかさを取る） */
const MAX_PIXELS = 960 * 540;

/** 縦横比（Unity の Game ビューの上の選択と同じ。Free は枠に合わせる） */
const ASPECTS = [
  { id: "free", w: 0, h: 0 },
  { id: "16:9", w: 16, h: 9 },
  { id: "16:10", w: 16, h: 10 },
  { id: "4:3", w: 4, h: 3 },
  { id: "1:1", w: 1, h: 1 },
  { id: "9:16", w: 9, h: 16 },
] as const;
type AspectId = (typeof ASPECTS)[number]["id"];

/** 枠に収まる、その縦横比のいちばん大きい大きさ（Free は枠そのもの） */
function fitAspect(cw: number, ch: number, aspect: AspectId): { w: number; h: number } {
  const a = ASPECTS.find((x) => x.id === aspect);
  if (!a || a.w === 0) return { w: cw, h: ch };
  const r = a.w / a.h;
  return cw / ch > r ? { w: ch * r, h: ch } : { w: cw, h: cw / r };
}

function sizeOf(el: HTMLElement, aspect: AspectId): { width: number; height: number } {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const fit = fitAspect(el.clientWidth, el.clientHeight, aspect);
  let w = Math.max(64, fit.w * dpr);
  let h = Math.max(64, fit.h * dpr);
  const s = Math.min(1, Math.sqrt(MAX_PIXELS / (w * h)));
  w *= s;
  h *= s;
  const r = (v: number, max: number) => Math.min(max, Math.max(64, Math.round(v / 8) * 8));
  return { width: r(w, 1920), height: r(h, 1080) };
}

/** active: タブが見えているか。隠れている間は絵を流さない（接続を塞がない） */
export function GamePanel({ active = true }: { active?: boolean }) {
  const t = useT();
  const { dumpedScenePath } = useHierarchyPick("dumpedScenePath");
  const viewRef = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  /** 動画（H.264）で映している受け取り口。絵は canvas か video に直接描かれる */
  const [video, setVideo] = useState<VideoSink | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [visible, setVisible] = useState(true);
  // 縦横比（端末ごとに覚える）
  const [aspect, setAspectState] = useState<AspectId>("free");
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const v = window.localStorage.getItem("unibridge.game.aspect");
        if (ASPECTS.some((a) => a.id === v)) setAspectState(v as AspectId);
      } catch {
        // 読めなくても Free で動く
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  const setAspect = (v: AspectId) => {
    setAspectState(v);
    try {
      window.localStorage.setItem("unibridge.game.aspect", v);
    } catch {
      // 覚えられなくても、この画面の間は効く
    }
  };
  // ---- Play 中の入力 -------------------------------------------------------------
  const [inputOn, setInputOn] = useState(false);
  const [inputNote, setInputNote] = useState<string | null>(null);
  const input = useRef({ keys: new Set<string>(), dx: 0, dy: 0, x: 0, y: 0, vw: 0, vh: 0, left: false, right: false, middle: false, scroll: 0, dirty: false });
  useEffect(() => {
    if (!inputOn) return;
    let alive = true;
    let sending = false;
    const timer = window.setInterval(() => {
      const st = input.current;
      if (sending || !st.dirty) return;
      sending = true;
      const body = { keys: [...st.keys], dx: st.dx, dy: st.dy, x: st.x, y: st.y, vw: st.vw, vh: st.vh, left: st.left, right: st.right, middle: st.middle, scroll: st.scroll };
      st.dx = 0;
      st.dy = 0;
      st.scroll = 0;
      // 動いた量は送ったら0に戻す。押しているキーは押している間、送り続ける（離したら1回送る）
      st.dirty = st.keys.size > 0 || st.left || st.right || st.middle;
      sendGameInput(body)
        .then((r) => {
          if (!alive) return;
          setInputNote(r.ok ? null : r.reason === "not_playing" ? t("game.input_not_playing") : r.reason === "no_input_system" ? t("game.input_no_input_system") : (r.reason ?? null));
        })
        .catch((e) => {
          if (alive) setInputNote(e instanceof Error ? e.message : String(e));
        })
        .finally(() => {
          sending = false;
        });
    }, 50);
    return () => {
      alive = false;
      window.clearInterval(timer);
      // やめたら、押していたキーとボタンを離したことにする
      const st = input.current;
      st.keys.clear();
      st.left = st.right = st.middle = false;
      void sendGameInput({ keys: [], dx: 0, dy: 0, x: st.x, y: st.y, left: false, right: false, middle: false, scroll: 0 }).catch(() => {});
      if (document.pointerLockElement) document.exitPointerLock();
    };
  }, [inputOn, t]);
  const inputHandlers = inputOn
    ? {
        tabIndex: 0,
        onKeyDown: (e: React.KeyboardEvent) => {
          const k = unityKeyOf(e.code);
          // ほかのパネルのショートカット・ブラウザの動き（Space でのスクロールなど）に渡さない
          e.preventDefault();
          e.stopPropagation();
          if (k && !input.current.keys.has(k)) {
            input.current.keys.add(k);
            input.current.dirty = true;
          }
        },
        onKeyUp: (e: React.KeyboardEvent) => {
          const k = unityKeyOf(e.code);
          e.preventDefault();
          e.stopPropagation();
          if (k) {
            input.current.keys.delete(k);
            input.current.dirty = true;
          }
        },
        onBlur: () => {
          input.current.keys.clear();
          input.current.dirty = true;
        },
        onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
          e.currentTarget.focus();
          if (!document.pointerLockElement) void e.currentTarget.requestPointerLock?.();
          const st = input.current;
          // 押した場所（UI のボタンを押すため。動かさずに押したときも）
          if (!document.pointerLockElement) {
            const r = e.currentTarget.getBoundingClientRect();
            st.x = e.clientX - r.left;
            st.y = r.height - (e.clientY - r.top);
            st.vw = r.width;
            st.vh = r.height;
          }
          if (e.button === 0) st.left = true;
          if (e.button === 1) st.middle = true;
          if (e.button === 2) st.right = true;
          st.dirty = true;
        },
        onPointerUp: (e: React.PointerEvent) => {
          const st = input.current;
          if (e.button === 0) st.left = false;
          if (e.button === 1) st.middle = false;
          if (e.button === 2) st.right = false;
          st.dirty = true;
        },
        onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
          const st = input.current;
          const r = e.currentTarget.getBoundingClientRect();
          st.dx += e.movementX;
          // Unity の画面の座標は下が 0（上へ動かすと正）
          st.dy -= e.movementY;
          st.x = e.clientX - r.left;
          st.y = r.height - (e.clientY - r.top);
          st.vw = r.width;
          st.vh = r.height;
          st.dirty = true;
        },
        onWheel: (e: React.WheelEvent) => {
          input.current.scroll += -e.deltaY;
          input.current.dirty = true;
        },
        onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
      }
    : {};

  /** 今の解像度と fps（Unity の Game ビューの Stats の代わり。下に出す） */
  const [stats, setStats] = useState<{ width: number; height: number; fps: number } | null>(null);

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
    // 動画で映せるなら動画で頼む（backend が動画にできなければ JPEG が来る）
    const sink = createVideoSink();
    void (async () => {
      try {
        const size = sizeOf(el, aspect);
        const stream = await openPreviewStream(
          { ...size, quality: 75, scenePath: dumpedScenePath ?? undefined, game: true, sink },
          controller.signal,
        );
        let sent = `${size.width}x${size.height}`;
        ro = new ResizeObserver(() => {
          const s = sizeOf(el, aspect);
          if (`${s.width}x${s.height}` === sent) return;
          sent = `${s.width}x${s.height}`;
          void updatePreviewStream(stream.sid, { n: ++n, ...s });
        });
        ro.observe(el);
        setError(null);
        let frames = 0;
        let windowStart = performance.now();
        for (;;) {
          const frame = await stream.next();
          if (!frame) break;
          frames += 1;
          const elapsed = performance.now() - windowStart;
          if (elapsed >= 1000) {
            const [w, h] = sent.split("x").map(Number);
            setStats({ width: w, height: h, fps: Math.round((frames * 1000) / elapsed) });
            frames = 0;
            windowStart = performance.now();
          }
          if (shown) URL.revokeObjectURL(shown);
          shown = frame.url;
          setUrl(frame.url);
          setVideo(frame.url === null ? sink : null);
          void updatePreviewStream(stream.sid, { n: ++n, ack: frame.seq, ...(frame.delay !== null ? { delay: frame.delay } : {}) });
        }
      } catch (e) {
        if (!controller.signal.aborted) setError(e);
      }
    })();
    return () => {
      controller.abort();
      ro?.disconnect();
      sink?.dispose();
      setVideo(null);
    };
  }, [visible, active, dumpedScenePath, attempt, aspect]);

  const noCamera = error instanceof Error && /no-game-camera|no enabled camera/i.test(error.message);

  return (
    <div className={styles.previewPanel}>
      <div className={styles.gameToolbar}>
        <select
          className={styles.field}
          aria-label={t("game.aspect")}
          title={t("game.aspect")}
          value={aspect}
          onChange={(e) => setAspect(e.target.value as AspectId)}
        >
          {ASPECTS.map((a) => (
            <option key={a.id} value={a.id}>
              {a.id === "free" ? t("game.aspect_free") : a.id}
            </option>
          ))}
        </select>
        <label className={styles.toggleLabel} title={t("game.input_hint")}>
          <input type="checkbox" checked={inputOn} onChange={(e) => setInputOn(e.target.checked)} />
          {t("game.input")}
        </label>
        {inputOn && inputNote && <span className={styles.muted}>{inputNote}</span>}
        {stats && (
          <span className={styles.muted}>
            {t("game.stats", { width: stats.width, height: stats.height, fps: stats.fps })}
          </span>
        )}
      </div>
      <div className={styles.previewStage}>
        <div ref={viewRef} className={`${styles.gameViewport}${inputOn ? ` ${styles.gameInputOn}` : ""}`} {...inputHandlers}>
          {video ? (
            // 動画は受け取り口にそのまま描かれる。ここはその置き場
            <div
              className={styles.previewVideoHost}
              ref={(host) => {
                if (host && video.element.parentElement !== host) host.replaceChildren(video.element);
              }}
            />
          ) : url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={url} alt={t("game.alt")} draggable={false} />
          ) : (
            !error && !video && <p className={styles.muted}>{t("preview.starting_stream")}</p>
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
