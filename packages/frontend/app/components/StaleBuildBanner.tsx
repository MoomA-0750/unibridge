"use client";

import { useStaleBuild } from "@/lib/build-check";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

/** 新しい版を出したあとも古い画面のまま開いているときの帯（押すと読み込み直す） */
export function StaleBuildBanner() {
  const stale = useStaleBuild();
  const t = useT();
  if (!stale) return null;
  return (
    <div className={styles.staleBanner} role="status">
      <span>{t("app.stale_build")}</span>
      <button type="button" className={styles.staleBannerButton} onClick={() => window.location.reload()}>
        {t("app.reload")}
      </button>
    </div>
  );
}
