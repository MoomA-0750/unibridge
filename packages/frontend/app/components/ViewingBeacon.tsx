"use client";

import { useEffect } from "react";
import { notePushViewing } from "@/lib/api";

/** 最後の操作からこの間は「見ている」とみなす（開いたまま離れた PC で、ほかの端末への通知を止めない） */
const IDLE_MS = 2 * 60_000;
/** 見ている間に知らせる間隔（backend は 45 秒知らせが無ければ見ていないとみなす） */
const BEAT_MS = 20_000;

/**
 * 画面を見ていることを backend に知らせる（POST /api/push/presence）。どこかの端末で見ているあいだは、
 * 「見ているあいだは送らない」を選んだ端末へプッシュ通知を送らない（本人の頼み、2026-11-20）。
 * 見ている = 画面が前に出ていて（visibilityState が visible）、直近 2 分以内に操作があった
 */
export function ViewingBeacon() {
  useEffect(() => {
    let lastInput = Date.now();
    let lastSent = 0;
    const viewing = () => document.visibilityState === "visible" && Date.now() - lastInput < IDLE_MS;
    const send = () => {
      if (!viewing()) return;
      lastSent = Date.now();
      void notePushViewing().catch(() => undefined);
    };
    const onInput = () => {
      lastInput = Date.now();
      // 離れていた後の最初の操作はすぐ知らせる（次の間隔まで待たない）
      if (Date.now() - lastSent > BEAT_MS) send();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") onInput();
    };
    const events = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"] as const;
    for (const e of events) window.addEventListener(e, onInput, { passive: true, capture: true });
    document.addEventListener("visibilitychange", onVisible);
    send();
    const timer = window.setInterval(send, BEAT_MS);
    return () => {
      for (const e of events) window.removeEventListener(e, onInput, { capture: true });
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, []);
  return null;
}
