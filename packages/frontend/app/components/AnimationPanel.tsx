"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { fetchAnimationClip, fetchAnimatorController } from "@/lib/api";
import { onOpenClip, type AnimClipDump, type AnimCurve, type AnimatorDump } from "@/lib/animation";
import { useHierarchyPick } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import { Icon } from "./Icon";
import { LockButton } from "./UnityInspectorPanel";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Animation パネル（Unity の Animation の窓の代わり。今は見るだけ）。
//
// 見るクリップは、(1) Animator パネルでステートのモーションを押したもの、(2) Project で選んだ
// .anim、(3) 選んだ物のコントローラーに入っているクリップから選んだもの。
// キーは Unity のドープシートと同じく、行（オブジェクトのパス × プロパティ）ごとに時間の上へ並べる。
// 行を押すと、その値の曲線を下に出す
// ---------------------------------------------------------------------------

const LABEL_W = 240;
const ROW_H = 22;
/** 0秒のキーが行の名前の陰に隠れないよう、時間の起点を少し右へずらす */
const PAD = 12;

/** プロパティの名前を Unity の表示に寄せる（m_IsActive → Is Active、blendShape.x → x） */
function propertyLabel(c: AnimCurve): string {
  let p = c.property;
  if (p.startsWith("blendShape.")) return p.slice("blendShape.".length);
  if (p.startsWith("m_")) p = p.slice(2);
  p = p.replace(/^material\./, "Material.");
  return p.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (ch) => ch.toUpperCase());
}

function formatTime(sec: number, fps: number): string {
  const whole = Math.floor(sec + 1e-6);
  const frame = Math.round((sec - whole) * fps);
  return `${whole}:${String(frame).padStart(2, "0")}`;
}

export function AnimationPanel() {
  const t = useT();
  const { selectedNode, selectedAssetPath, selectionKind } = useHierarchyPick(
    "selectedNode",
    "selectedAssetPath",
    "selectionKind",
  );
  const [locked, setLocked] = useState(false);
  /** 見ているクリップのパス */
  const [clipPath, setClipPath] = useState<string | null>(null);
  /** 選んだ物のコントローラー（クリップの一覧に使う） */
  const [controller, setController] = useState<AnimatorDump | null>(null);
  const [pick, setPick] = useState<string | undefined>(undefined);
  const [clip, setClip] = useState<AnimClipDump | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [row, setRow] = useState<number | null>(null);
  const [key, setKey] = useState<{ row: number; index: number } | null>(null);
  /** 1秒あたりの幅（px） */
  const [scale, setScale] = useState(200);

  // Animator パネルから「このクリップを開く」
  useEffect(() => onOpenClip((path) => setClipPath(path)), []);

  // Project で .anim を選んだら、それを開く
  const assetClip =
    selectionKind === "asset" && selectedAssetPath?.toLowerCase().endsWith(".anim") ? selectedAssetPath : null;
  const [seenAsset, setSeenAsset] = useState<string | null>(null);
  if (!locked && assetClip && assetClip !== seenAsset) {
    setSeenAsset(assetClip);
    setClipPath(assetClip);
  }

  // 選んだ物のコントローラーのクリップ（一覧から選べるように）
  const targetId = selectionKind === "node" ? (selectedNode?.id ?? null) : null;
  const [shownTarget, setShownTarget] = useState<string | null>(targetId);
  if (!locked && targetId && targetId !== shownTarget) setShownTarget(targetId);
  useEffect(() => {
    setPick(undefined);
  }, [shownTarget]);
  useEffect(() => {
    if (!shownTarget) return;
    let alive = true;
    fetchAnimatorController({ targetId: shownTarget }, pick).then(
      (d) => {
        if (alive) setController(d);
      },
      () => {
        if (alive) setController(null);
      },
    );
    return () => {
      alive = false;
    };
  }, [shownTarget, pick]);

  useEffect(() => {
    if (!clipPath) return;
    let alive = true;
    fetchAnimationClip(clipPath).then(
      (d) => {
        if (!alive) return;
        setClip(d);
        setError(null);
        setRow(null);
        setKey(null);
      },
      (e) => {
        if (alive) setError(e);
      },
    );
    return () => {
      alive = false;
    };
  }, [clipPath, reload]);

  const rows = useMemo(() => {
    if (!clip) return [];
    const sorted = [...clip.curves].sort((a, b) => a.path.localeCompare(b.path) || a.property.localeCompare(b.property));
    return sorted;
  }, [clip]);
  const length = Math.max(clip?.length ?? 1, ...rows.flatMap((r) => r.times.slice(-1)), 0.5);
  const fps = clip?.frameRate || 60;

  const clips = controller?.clips ?? [];

  const scrollRef = useRef<HTMLDivElement>(null);
  const onWheel = (e: React.WheelEvent) => {
    if (!e.ctrlKey && !e.altKey) return;
    e.preventDefault();
    setScale((s) => Math.min(4000, Math.max(20, s * Math.exp(-e.deltaY * 0.002))));
  };

  const selectedCurve = row !== null ? rows[row] : null;
  const selectedKey = key ? rows[key.row] : null;

  return (
    <div className={styles.animPanel}>
      <div className={styles.animToolbar}>
        {controller && controller.sources.length > 1 && (
          <select
            className={styles.field}
            aria-label={t("animator.controller")}
            value={controller.sources[controller.sourceIndex]?.assetPath ?? ""}
            onChange={(e) => setPick(e.target.value)}
          >
            {controller.sources.map((s) => (
              <option key={`${s.label}:${s.assetPath}`} value={s.assetPath}>
                {s.label === "Animator" || s.label === "Controller" ? s.name : `${s.label} — ${s.name}`}
              </option>
            ))}
          </select>
        )}
        <select
          className={styles.field}
          aria-label={t("animation.clip")}
          value={clipPath ?? ""}
          onChange={(e) => setClipPath(e.target.value || null)}
        >
          <option value="">{t("animation.pick_clip")}</option>
          {clipPath && !clips.some((c) => c.assetPath === clipPath) && (
            <option value={clipPath}>{clip?.name ?? clipPath.split("/").pop()}</option>
          )}
          {clips.map((c) => (
            <option key={c.assetPath + c.name} value={c.assetPath}>
              {c.name}
            </option>
          ))}
        </select>
        <span className={styles.animSpacer} />
        {clip && (
          <span className={styles.animMeta}>
            {t("animation.summary", {
              length: Number(clip.length.toFixed(2)),
              fps: Number(clip.frameRate.toFixed(2)),
              curves: clip.curves.length,
            })}
            {clip.loop ? ` · ${t("animation.loop")}` : ""}
          </span>
        )}
        <button
          type="button"
          className={styles.animIconButton}
          title={t("animation.zoom_out")}
          aria-label={t("animation.zoom_out")}
          onClick={() => setScale((s) => Math.max(20, s / 1.5))}
        >
          <Icon name="dash" size={14} />
        </button>
        <button
          type="button"
          className={styles.animIconButton}
          title={t("animation.zoom_in")}
          aria-label={t("animation.zoom_in")}
          onClick={() => setScale((s) => Math.min(4000, s * 1.5))}
        >
          <Icon name="plus" size={14} />
        </button>
        <button
          type="button"
          className={styles.animIconButton}
          title={t("animator.reload")}
          aria-label={t("animator.reload")}
          onClick={() => setReload((r) => r + 1)}
        >
          <Icon name="reload" size={14} />
        </button>
        <LockButton locked={locked} onToggle={() => setLocked((l) => !l)} />
      </div>
      {error ? (
        <div className={styles.dockPanelBody}>
          <ErrorNotice error={error} onRetry={() => setReload((r) => r + 1)} />
        </div>
      ) : !clipPath ? (
        <p className={styles.animEmpty}>{clips.length > 0 ? t("animation.pick_clip_hint") : t("animation.empty")}</p>
      ) : !clip ? (
        <p className={styles.animEmpty}>{t("common.loading")}</p>
      ) : (
        <div className={styles.animClipBody}>
          <div className={styles.animSheet} ref={scrollRef} onWheel={onWheel}>
            <div className={styles.animSheetInner} style={{ width: LABEL_W + length * scale + 40 }}>
              <div className={styles.animRuler} style={{ paddingLeft: LABEL_W }}>
                <Ruler length={length} scale={scale} fps={fps} />
              </div>
              {clip.events.length > 0 && (
                <div className={styles.animRow} style={{ height: ROW_H }}>
                  <span className={styles.animRowLabel} style={{ width: LABEL_W }}>
                    {t("animation.events")}
                  </span>
                  <span className={styles.animRowKeys}>
                    {clip.events.map((ev, i) => (
                      <span key={i} className={styles.animEvent} style={{ left: PAD + ev * scale }} title={formatTime(ev, fps)} />
                    ))}
                  </span>
                </div>
              )}
              {rows.map((c, i) => {
                const prev = rows[i - 1];
                const showPath = !prev || prev.path !== c.path;
                return (
                  <div key={`${c.path}|${c.type}|${c.property}`}>
                    {showPath && (
                      <div className={styles.animPathRow} style={{ width: LABEL_W }}>
                        {c.path || t("animation.root")}
                      </div>
                    )}
                    <div className={row === i ? styles.animRowActive : styles.animRow} style={{ height: ROW_H }}>
                      <button
                        type="button"
                        className={styles.animRowLabel}
                        style={{ width: LABEL_W }}
                        title={`${c.path ? `${c.path} : ` : ""}${c.type}.${c.property}`}
                        onClick={() => setRow(row === i ? null : i)}
                      >
                        <span className={styles.animRowType}>{c.type}</span> {propertyLabel(c)}
                      </button>
                      <span className={styles.animRowKeys}>
                        {c.times.map((time, k) => (
                          <button
                            type="button"
                            key={k}
                            className={
                              key?.row === i && key.index === k ? styles.animKeySelected : styles.animKey
                            }
                            style={{ left: PAD + time * scale }}
                            title={`${formatTime(time, fps)} = ${c.isObject ? c.objects[k] || "None" : Number(c.values[k].toFixed(4))}`}
                            aria-label={`${propertyLabel(c)} ${formatTime(time, fps)}`}
                            onClick={() => setKey({ row: i, index: k })}
                          />
                        ))}
                      </span>
                    </div>
                  </div>
                );
              })}
              {clip.truncated && <p className={styles.animEmptySmall}>{t("animation.truncated")}</p>}
            </div>
          </div>
          {selectedKey && key && (
            <div className={styles.animKeyInfo}>
              <strong>{propertyLabel(selectedKey)}</strong>{" "}
              <span className={styles.muted}>{selectedKey.path || t("animation.root")}</span> ·{" "}
              {formatTime(selectedKey.times[key.index], fps)} ({Number(selectedKey.times[key.index].toFixed(4))}s) ={" "}
              <strong>
                {selectedKey.isObject
                  ? selectedKey.objects[key.index] || "None"
                  : Number(selectedKey.values[key.index].toFixed(5))}
              </strong>
            </div>
          )}
          {selectedCurve && !selectedCurve.isObject && <CurveView curve={selectedCurve} length={length} fps={fps} />}
        </div>
      )}
    </div>
  );
}

function Ruler({ length, scale, fps }: { length: number; scale: number; fps: number }) {
  // 目盛りの間隔は、だいたい 60px ごとになるように 1フレーム〜10秒から選ぶ
  const steps = [1 / fps, 2 / fps, 5 / fps, 10 / fps, 0.25, 0.5, 1, 2, 5, 10];
  const step = steps.find((s) => s * scale >= 60) ?? 10;
  const marks: number[] = [];
  for (let x = 0; x <= length + 1e-6; x += step) marks.push(x);
  return (
    <div className={styles.animRulerInner} style={{ width: length * scale + 40 }}>
      {marks.map((m) => (
        <span key={m.toFixed(5)} className={styles.animTick} style={{ left: PAD + m * scale }}>
          {formatTime(m, fps)}
        </span>
      ))}
    </div>
  );
}

function CurveView({ curve, length, fps }: { curve: AnimCurve; length: number; fps: number }) {
  const w = 600;
  const h = 140;
  const min = Math.min(...curve.values);
  const max = Math.max(...curve.values);
  const span = max - min;
  // 値が変わらない曲線は真ん中に引く
  const yOf = (v: number) => (span === 0 ? h / 2 : h - 10 - ((v - min) / span) * (h - 20));
  const pts = curve.times.map((tm, i) => [8 + (tm / length) * (w - 16), yOf(curve.values[i])]);
  // キーが1つなら、その値で横に引く
  if (pts.length === 1) pts.push([w - 8, pts[0][1]]);
  // キーとキーの間は直線でつなぐ（接線は読んでいないので、形はおおよそ）
  const d = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
  return (
    <div className={styles.animCurve}>
      <div className={styles.animCurveHead}>
        <span>{curve.property}</span>
        <span className={styles.muted}>
          {Number(min.toFixed(4))} … {Number(max.toFixed(4))} · 0:00 – {formatTime(length, fps)}
        </span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className={styles.animCurveSvg}>
        <path d={d} className={styles.animCurveLine} vectorEffect="non-scaling-stroke" />
        {pts.map((p, i) => (
          <circle key={i} cx={p[0]} cy={p[1]} r={2.5} className={styles.animCurveKey} vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
    </div>
  );
}
