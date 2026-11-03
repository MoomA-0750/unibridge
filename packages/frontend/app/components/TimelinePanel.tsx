"use client";

import { useEffect, useState } from "react";
import { fetchTimeline } from "@/lib/api";
import type { TimelineDump } from "@/lib/animation";
import { useHierarchyPick } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import { Icon } from "./Icon";
import { LockButton } from "./UnityInspectorPanel";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Timeline パネル（Unity の Timeline の窓の代わり。今は見るだけ）。
// 選んだ物の Playable Director に入っている Timeline か、Project で選んだ .playable を出す。
// トラックごとに、クリップを時間の上の帯として並べる
// ---------------------------------------------------------------------------

const LABEL_W = 220;
const ROW_H = 30;
const PAD = 12;

export function TimelinePanel() {
  const t = useT();
  const { selectedNode, selectedAssetPath, selectionKind } = useHierarchyPick(
    "selectedNode",
    "selectedAssetPath",
    "selectionKind",
  );
  const [locked, setLocked] = useState(false);
  const following =
    selectionKind === "asset" && selectedAssetPath
      ? selectedAssetPath.toLowerCase().endsWith(".playable")
        ? { assetPath: selectedAssetPath }
        : null
      : selectedNode
        ? { targetId: selectedNode.id }
        : null;
  const followKey = following ? `${following.targetId ?? ""}|${following.assetPath ?? ""}` : "";
  const [target, setTarget] = useState(following);
  const targetKey = target ? `${target.targetId ?? ""}|${target.assetPath ?? ""}` : "";
  if (!locked && following && followKey !== targetKey) setTarget(following);

  const [dump, setDump] = useState<TimelineDump | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [scale, setScale] = useState(80);

  useEffect(() => {
    if (!target) return;
    let alive = true;
    fetchTimeline(target).then(
      (d) => {
        if (!alive) return;
        setDump(d);
        setError(null);
      },
      (e) => {
        if (alive) setError(e);
      },
    );
    return () => {
      alive = false;
    };
  }, [targetKey, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const length = Math.max(
    dump?.duration ?? 0,
    ...(dump?.tracks ?? []).flatMap((tr) => tr.clips.map((c) => c.start + c.duration)),
    1,
  );
  const step = [0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60].find((s) => s * scale >= 60) ?? 60;
  const marks: number[] = [];
  for (let x = 0; x <= length + 1e-6; x += step) marks.push(x);

  return (
    <div className={styles.animPanel}>
      <div className={styles.animToolbar}>
        <span className={styles.animTarget}>{dump?.assetName || dump?.targetName || ""}</span>
        <span className={styles.animSpacer} />
        {dump?.assetName && (
          <span className={styles.animMeta}>
            {t("timeline.summary", { length: Number(dump.duration.toFixed(2)), fps: Number(dump.frameRate.toFixed(2)) })}
          </span>
        )}
        <button
          type="button"
          className={styles.animIconButton}
          title={t("animation.zoom_out")}
          aria-label={t("animation.zoom_out")}
          onClick={() => setScale((s) => Math.max(5, s / 1.5))}
        >
          <Icon name="dash" size={14} />
        </button>
        <button
          type="button"
          className={styles.animIconButton}
          title={t("animation.zoom_in")}
          aria-label={t("animation.zoom_in")}
          onClick={() => setScale((s) => Math.min(2000, s * 1.5))}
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
      {!target ? (
        <p className={styles.animEmpty}>{t("timeline.select_object")}</p>
      ) : error ? (
        <div className={styles.dockPanelBody}>
          <ErrorNotice error={error} onRetry={() => setReload((r) => r + 1)} />
        </div>
      ) : !dump ? (
        <p className={styles.animEmpty}>{t("common.loading")}</p>
      ) : !dump.assetName ? (
        <p className={styles.animEmpty}>
          {dump.hasDirector ? t("timeline.no_asset") : t("timeline.no_director", { name: dump.targetName ?? "" })}
        </p>
      ) : (
        <div className={styles.animSheet}>
          <div className={styles.animSheetInner} style={{ width: LABEL_W + length * scale + 40 }}>
            <div className={styles.animRuler} style={{ paddingLeft: LABEL_W }}>
              <div className={styles.animRulerInner} style={{ width: length * scale + 40 }}>
                {marks.map((m) => (
                  <span key={m.toFixed(3)} className={styles.animTick} style={{ left: PAD + m * scale }}>
                    {Number(m.toFixed(2))}
                  </span>
                ))}
              </div>
            </div>
            {dump.tracks.length === 0 && <p className={styles.animEmptySmall}>{t("timeline.no_tracks")}</p>}
            {dump.tracks.map((tr, i) => (
              <div key={i} className={styles.animRow} style={{ height: ROW_H }}>
                <span
                  className={styles.animRowLabel}
                  style={{ width: LABEL_W, paddingLeft: 8 + tr.depth * 14 }}
                  title={`${tr.type}${tr.binding ? ` → ${tr.binding}` : ""}`}
                >
                  <span className={styles.animRowType}>{tr.type.replace(/Track$/, "")}</span> {tr.name}
                  {tr.binding && <span className={styles.muted}> → {tr.binding}</span>}
                  {tr.muted && <span className={styles.muted}> (Mute)</span>}
                </span>
                <span className={styles.animRowKeys}>
                  {tr.clips.map((c, k) => (
                    <span
                      key={k}
                      className={tr.muted ? styles.timelineClipMuted : styles.timelineClip}
                      style={{ left: PAD + c.start * scale, width: Math.max(4, c.duration * scale) }}
                      title={`${c.name} · ${Number(c.start.toFixed(3))}s – ${Number((c.start + c.duration).toFixed(3))}s`}
                    >
                      {c.name}
                    </span>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
