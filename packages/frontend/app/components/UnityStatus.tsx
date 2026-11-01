"use client";

import { useState } from "react";
import { useUnityStatusFeed } from "@/lib/unity-status-feed";
import type { UnityStatusResponse } from "@/lib/types";
import { useT } from "../context/LocaleContext";
import type { MessageKey } from "@/lib/i18n";
import styles from "../ui.module.css";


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
  // 問い合わせは画面全体で1本（`unity-status-feed.ts`）。タブが見えている間だけ取りに行く
  useUnityStatusFeed((res) => {
    if (res) {
      setStatus(res);
      setUnreachable(false);
    } else {
      setUnreachable(true);
    }
  });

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
