"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchUnityStatus } from "@/lib/api";
import type { UnityStatusResponse } from "@/lib/types";
import { useT } from "../context/LocaleContext";
import type { MessageKey } from "@/lib/i18n";
import styles from "../ui.module.css";

/** ポーリング間隔。常駐の起動は20秒ほどかかるので、この粒度で十分追える */
const POLL_MS = 5000;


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
  const t = useT();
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
  // ★常駐とは別の Unity がアップロードなどをしている間は、その用事を出す（「常駐中」ではない）
  const activity = !unreachable ? status?.activity : null;
  const label =
    unreachable || !status
      ? t("unity.unknown")
      : activity
        ? t(`unity.activity.${activity}` as MessageKey)
        : t(`unity.${state}` as MessageKey);
  const dot = unreachable || !status ? styles.unityDotStopped : activity ? styles.unityDotBusy : DOT_CLASS[state];

  return (
    <span
      className={styles.unityStatus}
      title={
        status?.projectName
          ? t("unity.title_running", { name: status.projectName })
          : t("unity.title")
      }
    >
      <span className={`${styles.unityDot} ${dot}`} aria-hidden="true" />
      Unity: {label}
      {status?.state === "running" && status.projectName && (
        <span className={styles.unityStatusProject}>{status.projectName}</span>
      )}
      {/* ★**GUIであることを隠さない**（F28-8）。
          batchでは、Unityはこちらが頼んだことしかしない。GUIでは、入っている
          エディタ拡張が自分で動いてプロジェクトを書き換える。実測では、
          unibridgeが1バイトも書いていないのに設定ファイルが書き換わっていた。
          印を出さないと、ユーザーは今どちらに居るのかを知る手段が無い */}
      {status?.state === "running" && status.mode === "gui" && (
        <span className={styles.unityModeBadge} title={t("unity.gui_badge_title")}>
          GUI
        </span>
      )}
    </span>
  );
}
