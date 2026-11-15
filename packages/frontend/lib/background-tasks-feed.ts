"use client";

import { useEffect, useRef } from "react";
import { fetchBackgroundTasks, type BackgroundTasks } from "./api";

// ---------------------------------------------------------------------------
// 裏の仕事の一覧（GET /api/tasks）を画面全体で1本だけ取りに行く
//
// ★以前は部品ごとに問い合わせていた（右上の帯 2秒・「Unity と裏の仕事」1.5秒・チャットの進み具合
//   1.5秒・ダウンロード 1.5秒/5秒・ベイク 2秒）。どれも同じものを見ているので、unity-status-feed と
//   同じく1本にまとめて配る（2026-11-15）。
// - 間隔は購読している部品のうち一番短いもの
// - 購読が無い・タブが見えていない間は止め、見えた瞬間に1回取りに行く
// - 中身が前と同じなら前と同じオブジェクトを配る（受け取った側の setState が描き直さない）
// ---------------------------------------------------------------------------

type Subscriber = {
  onData: (data: BackgroundTasks) => void;
  onError?: (error: unknown) => void;
  intervalMs: number;
};

const subscribers = new Set<Subscriber>();
let latest: BackgroundTasks | null = null;
let latestJson = "";
let fetchedAt = 0;
let inflight: Promise<BackgroundTasks> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let visibilityHooked = false;

function visible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

function shortestInterval(): number {
  let ms = Infinity;
  for (const s of subscribers) ms = Math.min(ms, s.intervalMs);
  return ms;
}

function schedule(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  if (subscribers.size === 0 || !visible() || inflight) return;
  const wait = Math.max(0, fetchedAt + shortestInterval() - Date.now());
  timer = setTimeout(() => void refreshBackgroundTasks().catch(() => {}), wait);
}

/**
 * 今すぐ取り直す（押した直後など）。飛んでいる問い合わせがあればそれに相乗りする。
 * 結果は購読している部品にも配る
 */
export function refreshBackgroundTasks(): Promise<BackgroundTasks> {
  if (inflight) return inflight;
  if (timer !== null) clearTimeout(timer);
  timer = null;
  const p = fetchBackgroundTasks().then(
    (d) => {
      const json = JSON.stringify(d);
      // 変わっていなければ前のオブジェクトのまま（受け取った側が描き直さない）
      if (!latest || json !== latestJson) {
        latest = d;
        latestJson = json;
      }
      fetchedAt = Date.now();
      const out = latest;
      for (const sub of subscribers) sub.onData(out);
      return out;
    },
    (e) => {
      fetchedAt = Date.now();
      for (const sub of subscribers) sub.onError?.(e);
      throw e;
    },
  );
  inflight = p;
  void p
    .catch(() => {})
    .finally(() => {
      if (inflight === p) inflight = null;
      schedule();
    });
  return p;
}

function hookVisibility(): void {
  if (visibilityHooked || typeof document === "undefined") return;
  visibilityHooked = true;
  document.addEventListener("visibilitychange", () => {
    if (visible() && subscribers.size > 0) void refreshBackgroundTasks().catch(() => {});
    else schedule();
  });
}

function subscribe(sub: Subscriber): () => void {
  hookVisibility();
  subscribers.add(sub);
  if (latest) sub.onData(latest);
  // 手元のものがこの購読者の間隔より古ければ、待たずに取りに行く
  if (!inflight && visible() && Date.now() - fetchedAt >= sub.intervalMs) void refreshBackgroundTasks().catch(() => {});
  else schedule();
  return () => {
    subscribers.delete(sub);
    schedule();
  };
}

/**
 * 一覧が届くたびに `onData` を呼ぶ（中身が変わっていなければ前と同じオブジェクト）。
 * `intervalMs` おきに取りに行く（購読者のうち一番短い間隔に揃う）。`enabled` が false の間は購読しない
 */
export function useBackgroundTasksFeed(
  onData: (data: BackgroundTasks) => void,
  options: { intervalMs: number; enabled?: boolean; onError?: (error: unknown) => void },
): void {
  const { intervalMs, enabled = true } = options;
  const dataRef = useRef(onData);
  const errorRef = useRef(options.onError);
  useEffect(() => {
    dataRef.current = onData;
    errorRef.current = options.onError;
  });
  useEffect(() => {
    if (!enabled) return;
    return subscribe({
      onData: (d) => dataRef.current(d),
      onError: (e) => errorRef.current?.(e),
      intervalMs,
    });
  }, [intervalMs, enabled]);
}
