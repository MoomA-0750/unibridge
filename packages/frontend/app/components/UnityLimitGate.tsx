"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { fetchClosePreview, type ClosePreview } from "@/lib/api";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

/**
 * 作業画面を開くと Unity の数の上限を超えるとき、どの Unity を閉じることになるかを出して、
 * 「開く」と言われるまで Unity を起こさない（パネルを並べると、パネルの頼みで Unity が起きる）。
 * ★以前は黙って一番長く使われていない Unity を閉じていた（2026-11-18、本人の要望）。
 * 一覧で同じ知らせを見て押したとき（`?close=<閉じるもの>` が今の候補と同じ）は聞き直さない
 */
export function UnityLimitGate({ projectId, projectName, children }: { projectId: string; projectName: (id: string) => string; children: ReactNode }) {
  const t = useT();
  const [state, setState] = useState<"checking" | "open" | { ask: NonNullable<ClosePreview> }>("checking");

  useEffect(() => {
    let alive = true;
    const seen = new URLSearchParams(window.location.search).get("close");
    void fetchClosePreview(projectId)
      .then(({ preview }) => {
        if (!alive) return;
        setState(!preview || (preview.key !== null && preview.key === seen) ? "open" : { ask: preview });
      })
      .catch(() => alive && setState("open"));
    return () => {
      alive = false;
    };
  }, [projectId]);

  useEffect(() => {
    if (state !== "open") return;
    // 一覧から付けてきた印は、読み込み直したときに古い候補で聞き飛ばさないよう消す
    const url = new URL(window.location.href);
    if (url.searchParams.has("close")) {
      url.searchParams.delete("close");
      window.history.replaceState(window.history.state, "", url);
    }
  }, [state]);

  if (state === "open") return <>{children}</>;
  if (state === "checking") {
    return (
      <div className={styles.dockPanelBody}>
        <p className={styles.muted}>{t("common.loading")}</p>
      </div>
    );
  }
  const p = state.ask;
  return (
    <div className={styles.dockPanelBody}>
      <div className={styles.unityLimitGate} role="alertdialog" aria-labelledby="unity-limit-gate-title">
        <h2 id="unity-limit-gate-title" className={styles.unityLimitGateTitle}>{t("unity_limit.gate_title")}</h2>
        {p.key ? (
          <>
            <p>{t("unity_limit.gate_close", { max: p.max, name: projectName(p.key) })}</p>
            {p.viewers > 0 && <p className={styles.muted}>{t("unity_limit.gate_close_viewers", { name: projectName(p.key) })}</p>}
          </>
        ) : (
          <p>{t("unity_limit.gate_over", { max: p.max, count: p.running + 1 })}</p>
        )}
        <div className={styles.unityLimitGateActions}>
          <button type="button" className={styles.uploadButton} onClick={() => setState("open")}>
            {t("unity_limit.gate_open")}
          </button>
          <Link href="/" className={styles.button}>
            {t("unity_limit.gate_back")}
          </Link>
        </div>
      </div>
    </div>
  );
}
