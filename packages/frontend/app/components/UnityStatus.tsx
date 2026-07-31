"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchUnityStatus } from "@/lib/api";
import type { UnityStatusResponse } from "@/lib/types";
import styles from "../ui.module.css";

/** ポーリング間隔。常駐の起動は20秒ほどかかるので、この粒度で十分追える */
const POLL_MS = 5000;

const LABELS: Record<UnityStatusResponse["state"], string> = {
  stopped: "停止中",
  starting: "起動中…",
  stopping: "終了中…",
  running: "常駐中",
};

const DOT_CLASS: Record<UnityStatusResponse["state"], string> = {
  stopped: styles.unityDotStopped,
  starting: styles.unityDotBusy,
  stopping: styles.unityDotBusy,
  running: styles.unityDotRunning,
};

/**
 * 常駐Unityの状態表示。
 *
 * 常駐が落ちていると次の操作に20秒ほどかかるため、「今なぜ遅いのか」が
 * 分かるようにするのが目的。ユーザーの要望:
 *
 * > 画面上部のバーなどの部分に、今Unityは常駐しているかのステータスの表示などがあると、
 * > 使っている側としても状況判断がしやすく、プレビュー表示などのレスポンスが
 * > 遅いときも納得がいきます
 */
export function UnityStatus() {
  const [status, setStatus] = useState<UnityStatusResponse | null>(null);
  /** backendに繋がらない場合。エラー表示までは出さず、状態を「不明」に落とす */
  const [unreachable, setUnreachable] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const poll = useCallback(async () => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const res = await fetchUnityStatus(ac.signal);
      setStatus(res);
      setUnreachable(false);
    } catch {
      if (!ac.signal.aborted) setUnreachable(true);
    }
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;

    const start = () => {
      if (timer !== null) return;
      // モバイルの通信量とバッテリーのため、タブが見えている間だけ問い合わせる。
      // 表示に戻った瞬間は古い状態を見せたくないので即座に1回取りに行く
      void poll();
      timer = setInterval(() => void poll(), POLL_MS);
    };
    const stop = () => {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
      abortRef.current?.abort();
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") start();
      else stop();
    };

    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
    };
  }, [poll]);

  const state = status?.state ?? "stopped";
  const label = unreachable || !status ? "不明" : LABELS[state];
  const dot = unreachable || !status ? styles.unityDotStopped : DOT_CLASS[state];

  return (
    <span
      className={styles.unityStatus}
      title={
        status?.projectName
          ? `${status.projectName} の常駐Unityが動いています`
          : "常駐Unityの状態"
      }
    >
      <span className={`${styles.unityDot} ${dot}`} aria-hidden="true" />
      Unity: {label}
      {status?.state === "running" && status.projectName && (
        <span className={styles.unityStatusProject}>{status.projectName}</span>
      )}
    </span>
  );
}
