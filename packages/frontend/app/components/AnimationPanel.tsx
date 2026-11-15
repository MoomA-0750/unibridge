"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { fetchAnimationClip, fetchAnimatorController, setAnimationScrub, submitAnimEdit, type AnimEditOp } from "@/lib/api";
import { awaitJobDone } from "@/lib/jobs";
import { notifyUnityContentChanged, onUnityContentChanged } from "@/lib/events";
import { setAnimRecording } from "@/lib/animRecord";
import { useHistory } from "../context/HistoryContext";
import { onOpenClip, type AnimClipDump, type AnimCurve, type AnimatorDump } from "@/lib/animation";
import { useHierarchyPick } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import { Icon } from "./Icon";
import { LockButton } from "./UnityInspectorPanel";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Animation パネル（Unity の Animation の窓の代わり）。キーを打つ・値を変える・動かす・消す、
// 行を消す、ループを切り替える（.anim を書き換え、操作履歴に載る）。
//
// 見るクリップは、(1) Animator パネルでステートのモーションを押したもの、(2) Project で選んだ
// .anim、(3) 選んだ物のコントローラーに入っているクリップから選んだもの。
// キーは Unity のドープシートと同じく、行（オブジェクトのパス × プロパティ）ごとに時間の上へ並べる。
// 行を押すと、その値の曲線を下に出す
//
// 時間（Unity の Animation の窓の赤い線）: 目盛りを押す・なぞると時刻が動き、「プレビュー」が
// オンなら、選んだ物（Animator の付いたアバターの根）にその時刻の値を当てた姿を Scene に出す
// （描く間だけ当てるので、シーンは変わらない）。▶ で再生する。
// 録画（赤い丸）: オンの間は、Inspector・ギズモで変えた値をシーンに書かず、今の時刻のキーにする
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

/** 時刻 t での値（キーの間は直線。編集でキーを足すときの初めの値） */
function valueAt(c: AnimCurve, t: number): number {
  if (c.times.length === 0) return 0;
  if (t <= c.times[0]) return c.values[0];
  for (let i = 1; i < c.times.length; i++) {
    if (t <= c.times[i]) {
      const a = c.times[i - 1];
      const b = c.times[i];
      const k = b - a > 0 ? (t - a) / (b - a) : 0;
      return c.values[i - 1] + (c.values[i] - c.values[i - 1]) * k;
    }
  }
  return c.values[c.values.length - 1];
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
  const { bumpHistory } = useHistory();
  const [busy, setBusy] = useState(false);
  /** 引いているキー（横にずらした量 px） */
  const [dragKey, setDragKey] = useState<{ row: number; index: number; dx: number } | null>(null);
  /** 時間の赤い線（秒） */
  const [time, setTime] = useState(0);
  /** Scene にその時刻の姿を出す（Unity の Preview） */
  const [previewOn, setPreviewOn] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [recording, setRecording] = useState(false);

  /** .anim を書き換えて読み直す（選んでいたキーは、同じ行・時刻のものを選び直す） */
  const edit = async (ops: AnimEditOp[], label: string, reselect?: { row: string; time: number }) => {
    if (!clipPath || busy) return;
    setBusy(true);
    setError(null);
    try {
      const job = await submitAnimEdit({ clipPath, ops, label });
      await awaitJobDone(job.id, "animation.save_failed");
      bumpHistory();
      notifyUnityContentChanged();
      const fresh = await fetchAnimationClip(clipPath);
      setClip(fresh);
      if (reselect) {
        const sorted = [...fresh.curves].sort((a, b) => a.path.localeCompare(b.path) || a.property.localeCompare(b.property));
        const r = sorted.findIndex((c) => `${c.path}|${c.type}|${c.property}` === reselect.row);
        const k = r >= 0 ? sorted[r].times.findIndex((x) => Math.abs(x - reselect.time) < 1e-4) : -1;
        setKey(r >= 0 && k >= 0 ? { row: r, index: k } : null);
      } else setKey(null);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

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
  // 対象が変わったら選んでいたコントローラーを戻す（描く途中で。effect では古い pick で一度読んでいた）
  const [pickFor, setPickFor] = useState(shownTarget);
  if (pickFor !== shownTarget) {
    setPickFor(shownTarget);
    setPick(undefined);
  }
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

  // ---- 時間のプレビュー・再生・録画 ---------------------------------------------

  /** 値を当てる先（選んだ物。Animator の付いたアバターの根を選ぶ） */
  const rootId = shownTarget;
  const canPreview = !!clipPath && !!rootId && !!clip;
  const previewActive = canPreview && (previewOn || recording);

  // 時刻を Unity に送る（送っている間に動いた分は、終わってから最後の時刻だけ送る）
  const scrubSending = useRef(false);
  const scrubWanted = useRef<{ clipPath: string; rootId: string; time: number } | null>(null);
  const sendScrub = (v: { clipPath: string; rootId: string; time: number } | null) => {
    scrubWanted.current = v;
    if (scrubSending.current) return;
    scrubSending.current = true;
    void (async () => {
      try {
        let sent: string | undefined;
        while (JSON.stringify(scrubWanted.current) !== sent) {
          const next = scrubWanted.current;
          sent = JSON.stringify(next);
          try {
            await setAnimationScrub(next);
          } catch (e) {
            setError(e);
            break;
          }
        }
      } finally {
        scrubSending.current = false;
      }
    })();
  };
  useEffect(() => {
    if (!previewActive || !clipPath || !rootId) return;
    sendScrub({ clipPath, rootId, time });
  }, [previewActive, clipPath, rootId, time]);
  // プレビューをやめた・パネルを閉じたら、当てるのをやめる
  useEffect(() => {
    if (!previewActive) return;
    return () => sendScrub(null);
  }, [previewActive, clipPath, rootId]);

  // 録画の間は、値の書き込みをこのクリップの今の時刻のキーにする
  useEffect(() => {
    if (!recording || !clipPath || !rootId) {
      setAnimRecording(null);
      return;
    }
    setAnimRecording({ clipPath, rootId, time });
    return () => setAnimRecording(null);
  }, [recording, clipPath, rootId, time]);
  // 録画で打ったキーを出す（書き込みのあとに読み直す）
  useEffect(() => {
    if (!recording) return;
    return onUnityContentChanged(() => setReload((r) => r + 1));
  }, [recording]);

  // 再生（ループのクリップは繰り返し、そうでなければ終わりで止まる）
  useEffect(() => {
    if (!playing || !clip) return;
    let raf = 0;
    let last = performance.now();
    const len = Math.max(clip.length, 1 / fps);
    const step = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      let stop = false;
      setTime((cur) => {
        let next = cur + dt;
        if (next > len) {
          if (clip.loop) next = next % len;
          else {
            next = len;
            stop = true;
          }
        }
        return next;
      });
      if (stop) setPlaying(false);
      else raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, clip, fps]);

  /** 目盛りの上の x（px）から時刻（フレームに乗せる） */
  const timeAtX = (clientX: number, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return Math.min(length, Math.max(0, Math.round(((clientX - r.left - PAD) / scale) * fps) / fps));
  };
  const onRulerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    e.preventDefault();
    setPlaying(false);
    setTime(timeAtX(e.clientX, el));
    const move = (ev: PointerEvent) => setTime(timeAtX(ev.clientX, el));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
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
        {clip && (
          <>
            <button
              type="button"
              className={previewActive ? styles.animIconButtonOn : styles.animIconButton}
              title={canPreview ? t("animation.preview") : t("animation.preview_needs_target")}
              aria-label={t("animation.preview")}
              aria-pressed={previewActive}
              disabled={!canPreview}
              onClick={() => setPreviewOn((v) => !v)}
            >
              <Icon name="eye" size={14} />
            </button>
            <button
              type="button"
              className={recording ? styles.animRecordOn : styles.animIconButton}
              title={canPreview ? t("animation.record") : t("animation.preview_needs_target")}
              aria-label={t("animation.record")}
              aria-pressed={recording}
              disabled={!canPreview}
              onClick={() => setRecording((v) => !v)}
            >
              <span className={styles.animRecordDot} />
            </button>
            <button
              type="button"
              className={styles.animIconButton}
              title={playing ? t("animation.pause") : t("animation.play")}
              aria-label={playing ? t("animation.pause") : t("animation.play")}
              onClick={() => {
                if (!playing && time >= length - 1e-4) setTime(0);
                if (!playing && canPreview) setPreviewOn(true);
                setPlaying((p) => !p);
              }}
            >
              {playing ? "❚❚" : "▶"}
            </button>
            <span className={styles.animMeta}>{formatTime(time, fps)}</span>
          </>
        )}
        <span className={styles.animSpacer} />
        {clip && (
          <span className={styles.animMeta}>
            {t("animation.summary", {
              length: Number(clip.length.toFixed(2)),
              fps: Number(clip.frameRate.toFixed(2)),
              curves: clip.curves.length,
            })}
          </span>
        )}
        {clip && (
          <label className={styles.settingsChoice}>
            <input
              type="checkbox"
              checked={clip.loop}
              disabled={busy}
              onChange={(e) => void edit([{ op: "set-loop", loop: e.target.checked }], t("animation.label.loop"))}
            />
            {t("animation.loop_toggle")}
          </label>
        )}
        {/* 狭い帯で折り返すと、ズームの − と ＋ が別の行に分かれた。道具はひとまとまりで折り返す */}
        <span className={styles.animToolGroup}>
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
        </span>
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
          <div
            className={styles.animSheet}
            ref={scrollRef}
            onWheel={onWheel}
            tabIndex={0}
            onKeyDown={(e) => {
              if ((e.key === "Delete" || e.key === "Backspace") && key && !busy) {
                const c = rows[key.row];
                if (!c || c.isObject) return;
                e.preventDefault();
                void edit(
                  [{ op: "delete-key", path: c.path, type: c.type, property: c.property, time: c.times[key.index] }],
                  t("animation.label.delete_key", { name: propertyLabel(c) }),
                );
              }
            }}
          >
            <div className={styles.animSheetInner} style={{ width: LABEL_W + length * scale + 40 }}>
              <div className={styles.animRuler} style={{ paddingLeft: LABEL_W }}>
                <div onPointerDown={onRulerDown} className={styles.animRulerTrack}>
                  <Ruler length={length} scale={scale} fps={fps} />
                </div>
              </div>
              {/* 時間の赤い線（録画の間は赤く太く） */}
              <div
                className={recording ? styles.animPlayheadRecording : styles.animPlayhead}
                style={{ left: LABEL_W + PAD + time * scale }}
                aria-hidden
              />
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
                      {row === i && (
                        <button
                          type="button"
                          className={styles.animRowDelete}
                          disabled={busy}
                          title={t("animation.delete_curve")}
                          aria-label={t("animation.delete_curve")}
                          onClick={() =>
                            void edit(
                              [{ op: "delete-curve", path: c.path, type: c.type, property: c.property }],
                              t("animation.label.delete_curve", { name: propertyLabel(c) }),
                            )
                          }
                        >
                          <Icon name="close" size={11} />
                        </button>
                      )}
                      <span
                        className={styles.animRowKeys}
                        // 空いた所をダブルクリックすると、その時刻（フレーム）にキーを足す（Unity と同じ）
                        onDoubleClick={(e) => {
                          if (c.isObject || busy || e.target !== e.currentTarget) return;
                          const r = e.currentTarget.getBoundingClientRect();
                          const time = Math.max(0, Math.round(((e.clientX - r.left - PAD) / scale) * fps) / fps);
                          void edit(
                            [{ op: "set-key", path: c.path, type: c.type, property: c.property, time, value: valueAt(c, time) }],
                            t("animation.label.add_key", { name: propertyLabel(c) }),
                            { row: `${c.path}|${c.type}|${c.property}`, time },
                          );
                        }}
                      >
                        {c.times.map((time, k) => {
                          const dragging = dragKey?.row === i && dragKey.index === k;
                          return (
                            <button
                              type="button"
                              key={k}
                              className={
                                key?.row === i && key.index === k ? styles.animKeySelected : styles.animKey
                              }
                              style={{ left: PAD + time * scale + (dragging ? dragKey.dx : 0) }}
                              title={`${formatTime(time, fps)} = ${c.isObject ? c.objects[k] || "None" : Number(c.values[k].toFixed(4))}`}
                              aria-label={`${propertyLabel(c)} ${formatTime(time, fps)}`}
                              onClick={() => setKey({ row: i, index: k })}
                              // 横に引くと動かす（離した所のフレームへ。Unity のドープシートと同じ）
                              onPointerDown={(e) => {
                                if (c.isObject || busy || e.button !== 0) return;
                                const startX = e.clientX;
                                // ★動き・離すは window で受ける（キーの要素で捕まえると、引き始めてすぐ捕まえが
                                //   外れて動かなかった）
                                e.preventDefault();
                                setKey({ row: i, index: k });
                                const move = (ev: PointerEvent) => setDragKey({ row: i, index: k, dx: ev.clientX - startX });
                                const up = (ev: PointerEvent) => {
                                  window.removeEventListener("pointermove", move);
                                  window.removeEventListener("pointerup", up);
                                  window.removeEventListener("pointercancel", up);
                                  setDragKey(null);
                                  if (ev.type === "pointercancel") return;
                                  const to = Math.max(0, Math.round((time + (ev.clientX - startX) / scale) * fps) / fps);
                                  if (Math.abs(to - time) < 0.5 / fps) return;
                                  void edit(
                                    [{ op: "move-key", path: c.path, type: c.type, property: c.property, time, newTime: to }],
                                    t("animation.label.move_key", { name: propertyLabel(c) }),
                                    { row: `${c.path}|${c.type}|${c.property}`, time: to },
                                  );
                                };
                                window.addEventListener("pointermove", move);
                                window.addEventListener("pointerup", up);
                                window.addEventListener("pointercancel", up);
                              }}
                            />
                          );
                        })}
                      </span>
                    </div>
                  </div>
                );
              })}
              {clip.truncated && <p className={styles.animEmptySmall}>{t("animation.truncated")}</p>}
            </div>
          </div>
          {selectedKey && key && selectedKey.times[key.index] !== undefined && (
            <div className={styles.animKeyInfo}>
              <strong>{propertyLabel(selectedKey)}</strong>{" "}
              <span className={styles.muted}>{selectedKey.path || t("animation.root")}</span> ·{" "}
              {selectedKey.isObject ? (
                <>
                  {formatTime(selectedKey.times[key.index], fps)} = <strong>{selectedKey.objects[key.index] || "None"}</strong>
                </>
              ) : (
                <KeyEditor
                  key={`${key.row}:${key.index}:${selectedKey.times[key.index]}:${selectedKey.values[key.index]}`}
                  time={selectedKey.times[key.index]}
                  value={selectedKey.values[key.index]}
                  fps={fps}
                  busy={busy}
                  onValue={(v) =>
                    void edit(
                      [{ op: "set-key", path: selectedKey.path, type: selectedKey.type, property: selectedKey.property, time: selectedKey.times[key.index], value: v }],
                      t("animation.label.set_key", { name: propertyLabel(selectedKey), value: Number(v.toFixed(4)) }),
                      { row: `${selectedKey.path}|${selectedKey.type}|${selectedKey.property}`, time: selectedKey.times[key.index] },
                    )
                  }
                  onFrame={(f) => {
                    const time = selectedKey.times[key.index];
                    const to = Math.max(0, f / fps);
                    void edit(
                      [{ op: "move-key", path: selectedKey.path, type: selectedKey.type, property: selectedKey.property, time, newTime: to }],
                      t("animation.label.move_key", { name: propertyLabel(selectedKey) }),
                      { row: `${selectedKey.path}|${selectedKey.type}|${selectedKey.property}`, time: to },
                    );
                  }}
                  onDelete={() =>
                    void edit(
                      [{ op: "delete-key", path: selectedKey.path, type: selectedKey.type, property: selectedKey.property, time: selectedKey.times[key.index] }],
                      t("animation.label.delete_key", { name: propertyLabel(selectedKey) }),
                    )
                  }
                />
              )}
            </div>
          )}
          <p className={styles.animEmptySmall}>{t("animation.edit_hint")}</p>
          {selectedCurve && !selectedCurve.isObject && <CurveView curve={selectedCurve} length={length} fps={fps} />}
        </div>
      )}
    </div>
  );
}

/** 選んだキーの値とフレームを直す（Enter か欄の外で決める） */
function KeyEditor({
  time,
  value,
  fps,
  busy,
  onValue,
  onFrame,
  onDelete,
}: {
  time: number;
  value: number;
  fps: number;
  busy: boolean;
  onValue: (v: number) => void;
  onFrame: (f: number) => void;
  onDelete: () => void;
}) {
  const t = useT();
  const frame = Math.round(time * fps);
  const commit = (raw: string, current: number, apply: (n: number) => void) => {
    const n = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(n) || n === current) return;
    apply(n);
  };
  return (
    <span className={styles.animKeyEdit}>
      <label>
        {t("animation.frame")}
        <input
          type="number"
          className={styles.field}
          defaultValue={frame}
          min={0}
          step={1}
          disabled={busy}
          onBlur={(e) => commit(e.target.value, frame, (n) => onFrame(Math.round(n)))}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur();
            e.stopPropagation();
          }}
        />
      </label>
      <label>
        {t("animation.value")}
        <input
          type="number"
          className={styles.field}
          defaultValue={Number(value.toFixed(5))}
          step="any"
          disabled={busy}
          onBlur={(e) => commit(e.target.value, Number(value.toFixed(5)), onValue)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur();
            e.stopPropagation();
          }}
        />
      </label>
      <button type="button" className={styles.inspectorMinorButton} disabled={busy} onClick={onDelete}>
        {t("animation.delete_key")}
      </button>
    </span>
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
