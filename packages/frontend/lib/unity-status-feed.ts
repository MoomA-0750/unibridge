"use client";

import { useEffect, useRef, useState } from "react";
import { fetchUnityStatus } from "./api";
import type { UnityStatusResponse } from "./types";

// ---------------------------------------------------------------------------
// Unity の状態（GET /api/unity/status）を画面全体で1本だけ取りに行く
//
// **以前は部品ごとに問い合わせていた**（右上の状態・Play ボタン・Hierarchy・窓の一覧・
// Menus・エラー表示の6か所が、3〜5秒おきにそれぞれ）。どれも同じものを見ているので、
// ここで1本にまとめて配る。間隔は見ている部品のうち一番急ぐもの（Play の切り替え中・
// ダイアログが開いている間は 0.7秒、それ以外は3秒）に合わせる。
// タブが見えていない間は止め、見えた瞬間に1回取りに行く（古い状態を見せない）
// ---------------------------------------------------------------------------

const POLL_MS = 3000;
const FAST_POLL_MS = 700;

type Listener = (status: UnityStatusResponse | null) => void;
type Subscriber = { listener: Listener; fast: boolean };

const subscribers = new Set<Subscriber>();
let latest: UnityStatusResponse | null = null;
let inflight: Promise<UnityStatusResponse> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let visibilityHooked = false;

function visible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

function schedule(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  if (subscribers.size === 0 || !visible()) return;
  const fast = latest?.state === "starting" || [...subscribers].some((s) => s.fast);
  timer = setTimeout(() => void refreshUnityStatus().catch(() => {}), fast ? FAST_POLL_MS : POLL_MS);
}

/**
 * 今すぐ取り直す（押した直後など）。飛んでいる問い合わせがあればそれに相乗りする。
 * 結果は購読している部品にも配る。繋がらなければ購読者には null を配る
 */
export function refreshUnityStatus(): Promise<UnityStatusResponse> {
  if (inflight) return inflight;
  const p = fetchUnityStatus().then(
    (s) => {
      latest = s;
      for (const sub of subscribers) sub.listener(s);
      return s;
    },
    (e) => {
      for (const sub of subscribers) sub.listener(null);
      throw e;
    },
  );
  inflight = p;
  void p.catch(() => {}).finally(() => {
    if (inflight === p) inflight = null;
    schedule();
  });
  return p;
}

/** 直近の状態（まだ取れていなければ null） */
export function latestUnityStatus(): UnityStatusResponse | null {
  return latest;
}

function hookVisibility(): void {
  if (visibilityHooked || typeof document === "undefined") return;
  visibilityHooked = true;
  document.addEventListener("visibilitychange", () => {
    if (visible() && subscribers.size > 0) void refreshUnityStatus().catch(() => {});
    else schedule();
  });
}

function subscribe(sub: Subscriber): () => void {
  hookVisibility();
  subscribers.add(sub);
  if (latest) sub.listener(latest);
  // 最初の購読者か、急ぐ購読者が来たら、待たずに取りに行く
  if (!inflight && (subscribers.size === 1 || sub.fast) && visible()) void refreshUnityStatus().catch(() => {});
  else if (!inflight) schedule();
  return () => {
    subscribers.delete(sub);
    schedule();
  };
}

/**
 * 状態が届くたびに `onStatus` を呼ぶ（繋がらなかったときは null）。
 * `fast` の間は短い間隔で取りに行く。`enabled` が false の間は購読しない
 */
export function useUnityStatusFeed(
  onStatus: (status: UnityStatusResponse | null) => void,
  options: { fast?: boolean; enabled?: boolean } = {},
): void {
  const { fast = false, enabled = true } = options;
  const ref = useRef(onStatus);
  useEffect(() => {
    ref.current = onStatus;
  });
  useEffect(() => {
    if (!enabled) return;
    return subscribe({ listener: (s) => ref.current(s), fast });
  }, [fast, enabled]);
}

/**
 * このプロジェクトの Unity を、立てておける数の上限のため閉じているか（「もう一度開く」まで起こさない）。
 * この間は Unity を使うボタン（Play・送り先の切り替え・メニュー）を押せない見た目にする
 */
export function useUnityParked(): boolean {
  const [parked, setParked] = useState(false);
  useUnityStatusFeed((s) => setParked(s?.limitNotice?.state === "closed"));
  return parked;
}
