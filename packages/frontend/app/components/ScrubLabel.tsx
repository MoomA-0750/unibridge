"use client";

import { useRef } from "react";
import { formatScrubbed, scrubStep } from "@/lib/numeric-input";
import styles from "../ui.module.css";

/**
 * 数の欄のラベル。左右にドラッグして値を変える（Unity の数値欄と同じ）。
 * 動かしている間は `onScrub`（打ちかけとして見せる）、離したら `onCommit`（書く）。
 * 動かさずに離したときは何もしない
 */
export function ScrubLabel({
  value,
  integer = false,
  disabled = false,
  className,
  title,
  onScrub,
  onCommit,
  children,
}: {
  /** 今の値（動かし始めの基準） */
  value: number;
  integer?: boolean;
  disabled?: boolean;
  className?: string;
  title?: string;
  onScrub: (text: string) => void;
  onCommit: (value: number) => void;
  children: React.ReactNode;
}) {
  const drag = useRef<{ id: number; x: number; v: number; moved: boolean } | null>(null);
  const baseline = Number.isFinite(value) ? value : 0;
  return (
    <span
      className={`${className ?? ""} ${disabled ? "" : styles.scrubLabel}`}
      title={title}
      onPointerDown={(e) => {
        if (disabled || e.button !== 0) return;
        drag.current = { id: e.pointerId, x: e.clientX, v: baseline, moved: false };
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // 捕まえられなくても、枠の中では動かせる
        }
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        const dx = e.clientX - d.x;
        if (!d.moved && Math.abs(dx) < 3) return;
        d.moved = true;
        // 1 画素ごとの量は、動かし始めの値で決める（途中で変わると速さが揺れる）
        const next = d.v + dx * scrubStep(d.v, integer, e);
        onScrub(formatScrubbed(next, integer));
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        if (!d || d.id !== e.pointerId || !d.moved) return;
        const dx = e.clientX - d.x;
        onCommit(Number(formatScrubbed(d.v + dx * scrubStep(d.v, integer, e), integer)));
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
    >
      {children}
    </span>
  );
}
