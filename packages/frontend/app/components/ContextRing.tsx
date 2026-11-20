"use client";

import { useEffect, useRef, useState } from "react";
import { fetchAssistantUsage, type AssistantUsageLimit } from "@/lib/api";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// 会話の大きさの輪（Claude パネルの入力欄の下。claude.ai と同じ出し方。2026-11-18、本人の頼み）。
// 自動で整理し始める大きさ（compactAt）に対して、どこまで来たかを輪の埋まり方で出す。
// 整理している間は輪を回す。7 割を越えたら色を変える（もうすぐ整理する）。
// 押すと上に詳しい欄を開く（2026-11-19、本人の頼み。claude.ai の Plan usage limits と同じ形）:
//   - 会話の大きさ（読み直す量・整理し始める大きさ・整理した回数）
//   - 使用量の上限（5時間・週）。Claude Code が返答の中で知らせた最後のもの
// ---------------------------------------------------------------------------

const R = 6.5;
const C = 2 * Math.PI * R;

function Bar({ ratio }: { ratio: number }) {
  const r = Math.max(0, Math.min(1, ratio));
  return (
    <span className={styles.usageBar}>
      <span
        className={r >= 0.9 ? styles.usageBarFillDanger : r >= 0.7 ? styles.usageBarFillHigh : styles.usageBarFill}
        style={{ width: `${Math.round(r * 100)}%` }}
      />
    </span>
  );
}

export function ContextRing({
  tokens,
  compactAt,
  compactions,
  compacting,
  handingOff = false,
}: {
  tokens: number;
  compactAt: number;
  compactions: number;
  compacting: boolean;
  /** 整理の代わりに新しい会話へ引き継いでいる（輪は整理中と同じく回し、字だけ替える） */
  handingOff?: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [limits, setLimits] = useState<AssistantUsageLimit[] | null>(null);
  const rootRef = useRef<HTMLSpanElement>(null);
  const ratio = Math.max(0, Math.min(1, tokens / compactAt));
  const busyLabel = handingOff ? t("assistant.handing_off") : t("assistant.compacting");
  const label = compacting
    ? busyLabel
    : t("assistant.context_ring", {
        k: Math.round(tokens / 1000),
        max: Math.round(compactAt / 1000),
        percent: Math.round(ratio * 100),
        count: compactions,
      });

  // 開いたら使用量を読み直す。外を押す・Esc で閉じる
  useEffect(() => {
    if (!open) return;
    let alive = true;
    fetchAssistantUsage().then(
      (r) => alive && setLimits(r.limits),
      () => alive && setLimits([]),
    );
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      alive = false;
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const limitName = (type: string) =>
    type === "five_hour" ? t("assistant.usage_five_hour") : type === "seven_day" ? t("assistant.usage_weekly") : type;
  const resetText = (sec: number | null) => {
    if (!sec) return "";
    const d = new Date(sec * 1000);
    const sameDay = d.toDateString() === new Date().toDateString();
    const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return t("assistant.usage_resets", { at: sameDay ? time : `${d.toLocaleDateString([], { month: "numeric", day: "numeric" })} ${time}` });
  };

  return (
    <span className={styles.contextRingRoot} ref={rootRef}>
      <button
        type="button"
        className={styles.contextRing}
        aria-label={label}
        aria-expanded={open}
        title={label}
        data-compacting={compacting || undefined}
        onClick={() => setOpen((v) => !v)}
      >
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
      {open && (
        <div className={styles.usagePopover} role="dialog" aria-label={t("assistant.usage_title")}>
          <div className={styles.usageSection}>
            <div className={styles.usageHead}>{t("assistant.usage_context")}</div>
            <div className={styles.usageRow}>
              <span>{compacting ? busyLabel : t("assistant.usage_context_now", { k: Math.round(tokens / 1000) })}</span>
              <span className={styles.usageMeta}>
                {t("assistant.usage_context_limit", { max: Math.round(compactAt / 1000), percent: Math.round(ratio * 100) })}
              </span>
            </div>
            <Bar ratio={ratio} />
            <div className={styles.usageNote}>{t("assistant.usage_context_note", { count: compactions })}</div>
          </div>
          <div className={styles.usageSection}>
            <div className={styles.usageHead}>{t("assistant.usage_limits")}</div>
            {limits === null ? (
              <div className={styles.usageNote}>{t("common.loading")}</div>
            ) : limits.length === 0 ? (
              <div className={styles.usageNote}>{t("assistant.usage_unknown")}</div>
            ) : (
              limits.map((l) => (
                <div key={l.type} className={styles.usageLimit}>
                  <div className={styles.usageRow}>
                    <span>{limitName(l.type)}</span>
                    <span className={styles.usageMeta}>
                      {resetText(l.resetsAt)} {l.utilization !== null ? `${Math.round(l.utilization * 100)}%` : ""}
                    </span>
                  </div>
                  {l.utilization !== null && <Bar ratio={l.utilization} />}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </span>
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
