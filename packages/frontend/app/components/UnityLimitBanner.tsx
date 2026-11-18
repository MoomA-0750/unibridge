"use client";

import { useEffect, useState } from "react";
import { dismissUnityLimitNotice, keepUnityOpen } from "@/lib/api";
import { refreshUnityStatus, useUnityStatusFeed } from "@/lib/unity-status-feed";
import type { UnityStatusResponse } from "@/lib/types";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

/**
 * 立てておける Unity の数を超えたので、このプロジェクトの Unity を閉じる（閉じた）ときの帯。
 * ★以前は黙って閉じていた（2026-11-18、本人の要望）。閉じる前に、残り秒数と「閉じずに残す」を出す
 */
export function UnityLimitBanner() {
  const t = useT();
  const [notice, setNotice] = useState<UnityStatusResponse["limitNotice"]>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  useUnityStatusFeed((s) => setNotice(s?.limitNotice ?? null));

  const closing = notice?.state === "closing";
  useEffect(() => {
    if (!closing) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [closing]);

  if (!notice) return null;

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      setNotice(null);
      void refreshUnityStatus();
    } catch {
      // 届かなければ帯はそのまま（次の問い合わせで出し直す）
    } finally {
      setBusy(false);
    }
  };

  if (notice.state === "closing") {
    const sec = Math.max(0, Math.ceil((notice.at - now) / 1000));
    return (
      <div className={styles.staleBanner} role="alert">
        <span>{t("unity_limit.closing", { sec })}</span>
        <button type="button" className={styles.staleBannerButton} disabled={busy} onClick={() => void act(keepUnityOpen)}>
          {t("unity_limit.keep")}
        </button>
      </div>
    );
  }
  return (
    <div className={styles.staleBanner} role="status">
      <span>{t("unity_limit.closed")}</span>
      <button type="button" className={styles.staleBannerButton} disabled={busy} onClick={() => void act(dismissUnityLimitNotice)}>
        {t("unity_limit.ok")}
      </button>
    </div>
  );
}
