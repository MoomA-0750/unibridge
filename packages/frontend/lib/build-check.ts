"use client";

import { useEffect, useState } from "react";

// ---------------------------------------------------------------------------
// この画面が古い版のまま開いていないか（next.config.ts の NEXT_PUBLIC_UB_BUILD と /ub-build を比べる）
//
// ★新しい版を出しても、前から開いたままのタブは古い作りで動き続け、アップロードの依頼を古い作りで
//   受け持っていた（2026-11-14）。古い画面には「読み込み直す」を出し、アップロードの依頼は受け持たせない
// ---------------------------------------------------------------------------

const MINE = process.env.NEXT_PUBLIC_UB_BUILD ?? "";
let served = "";
const listeners = new Set<() => void>();
let started = false;

async function check(): Promise<void> {
  try {
    const res = await fetch("/ub-build", { cache: "no-store" });
    if (!res.ok) return;
    const { build } = (await res.json()) as { build?: string };
    if (typeof build === "string" && build !== served) {
      served = build;
      for (const l of listeners) l();
    }
  } catch {
    // 繋がらないときは何も言わない（別の表示が受け持つ）
  }
}

function start(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  void check();
  window.setInterval(() => void check(), 60_000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void check();
  });
}

/** 配っている版と違う（古い画面のまま）か */
export function isStaleBuild(): boolean {
  start();
  return !!MINE && !!served && served !== MINE;
}

export function useStaleBuild(): boolean {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    start();
    const l = () => setStale(isStaleBuild());
    listeners.add(l);
    l();
    return () => {
      listeners.delete(l);
    };
  }, []);
  return stale;
}
