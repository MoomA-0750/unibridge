"use client";

import { useState } from "react";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// 会話の大きさの輪（Claude パネルの入力欄の下。claude.ai と同じ出し方。2026-11-18、本人の頼み）。
// 自動で整理し始める大きさ（compactAt）に対して、どこまで来たかを輪の埋まり方で出す。数は添え書きにだけ出す。
// 整理している間は輪を回す。7 割を越えたら色を変える（もうすぐ整理する）
// ★スマホでは指を乗せて添え書きを見られず、止まった読み込みの印に見えた（2026-11-19 の点検）。押すと横に割合と数を出す
// ---------------------------------------------------------------------------

const R = 6.5;
const C = 2 * Math.PI * R;

export function ContextRing({
  tokens,
  compactAt,
  compactions,
  compacting,
}: {
  tokens: number;
  compactAt: number;
  compactions: number;
  compacting: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ratio = Math.max(0, Math.min(1, tokens / compactAt));
  const label = compacting
    ? t("assistant.compacting")
    : t("assistant.context_ring", {
        k: Math.round(tokens / 1000),
        max: Math.round(compactAt / 1000),
        percent: Math.round(ratio * 100),
        count: compactions,
      });
  return (
    <button
      type="button"
      className={styles.contextRing}
      aria-label={label}
      aria-expanded={open}
      title={label}
      data-compacting={compacting || undefined}
      onClick={() => setOpen((v) => !v)}
    >
      {open && (
        <span className={styles.contextRingText}>
          {compacting
            ? t("assistant.compacting")
            : t("assistant.context_short", { percent: Math.round(ratio * 100), k: Math.round(tokens / 1000), max: Math.round(compactAt / 1000) })}
        </span>
      )}
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r={R} className={styles.contextRingTrack} />
        <circle
          cx="8"
          cy="8"
          r={R}
          className={ratio >= 0.7 ? styles.contextRingFillHigh : styles.contextRingFill}
          strokeDasharray={`${(compacting ? 0.3 : Math.max(ratio, 0.04)) * C} ${C}`}
          transform="rotate(-90 8 8)"
        />
      </svg>
    </button>
  );
}

/** モデルの名前を短くする（claude-opus-5-5[1m] → Opus 5.5） */
export function shortModelName(model: string | undefined): string | null {
  if (!model) return null;
  const m = /claude-([a-z]+)-(\d+)(?:-(\d+))?/i.exec(model.replace(/\[[^\]]*\]/g, ""));
  if (!m) return model;
  const family = m[1].charAt(0).toUpperCase() + m[1].slice(1);
  return `${family} ${m[2]}${m[3] && m[3].length <= 2 ? `.${m[3]}` : ""}`;
}
