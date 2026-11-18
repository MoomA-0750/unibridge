"use client";

import { useEffect } from "react";

// ---------------------------------------------------------------------------
// 作業画面が「このプロジェクトを開いている」と backend に名乗る（POST /api/projects/viewing）。
// 一覧の画面に「N つの画面で開いています」を出し、上限で Unity を閉じるときに、開いている画面が
// あれば先に知らせるために使う（backend の projects/viewers.ts）。
// 裏に回したタブも名乗り続ける（間引かれても 1 分に 1 回は届く。backend は 150 秒で消す）
// ---------------------------------------------------------------------------

const BEAT_MS = 30_000;

function newTabId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function useViewingHeartbeat(projectId: string): void {
  useEffect(() => {
    const tabId = newTabId();
    const beat = () =>
      void fetch("/api/projects/viewing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tabId, projectId }),
        keepalive: true,
      }).catch(() => {});
    beat();
    const timer = setInterval(beat, BEAT_MS);
    // 戻る・進むで凍結から戻ったときも名乗り直す
    const onShow = () => beat();
    const leave = () => {
      const body = new Blob([JSON.stringify({ tabId, leaving: true })], { type: "application/json" });
      if (!navigator.sendBeacon?.("/api/projects/viewing", body)) {
        void fetch("/api/projects/viewing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tabId, leaving: true }), keepalive: true }).catch(() => {});
      }
    };
    window.addEventListener("pageshow", onShow);
    window.addEventListener("pagehide", leave);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pageshow", onShow);
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [projectId]);
}
