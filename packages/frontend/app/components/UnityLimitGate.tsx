"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { dismissUnityLimitNotice, fetchClosePreview, type ClosePreview } from "@/lib/api";
import { refreshUnityStatus, useUnityStatusFeed } from "@/lib/unity-status-feed";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

/**
 * 作業画面を開くと Unity の数の上限を超えるとき、どの Unity を閉じることになるかを出して、
 * 「開く」と言われるまで Unity を起こさない（パネルを並べると、パネルの頼みで Unity が起きる）。
 * ★以前は黙って一番長く使われていない Unity を閉じていた（2026-11-18、本人の要望）。
 * 一覧で同じ知らせを見て押したとき（`?close=<閉じるもの>` が今の候補と同じ）は聞き直さない。
 *
 * 上限でこのプロジェクトの Unity が閉じられたら、パネルを外して「もう一度開く」を出す。
 * ★パネルを出したままだと、次の問い合わせで Unity が起き直し、上限をまた超えて別のタブの Unity を
 *   閉じる玉突きになった（backend も、もう一度開くと言われるまで起こさない。unity/limit-parked.ts）
 */
export function UnityLimitGate({ projectId, projectName, children }: { projectId: string; projectName: (id: string) => string; children: ReactNode }) {
  const t = useT();
  const [state, setState] = useState<"checking" | "open" | "closed" | { ask: NonNullable<ClosePreview> }>("checking");
  const [round, setRound] = useState(0);

  useEffect(() => {
    let alive = true;
    const seen = round === 0 ? new URLSearchParams(window.location.search).get("close") : null;
    void fetchClosePreview(projectId)
      .then(({ preview }) => {
        if (!alive) return;
        setState(!preview || (preview.key !== null && preview.key === seen) ? "open" : { ask: preview });
      })
      .catch(() => alive && setState("open"));
    return () => {
      alive = false;
    };
  }, [projectId, round]);

  // 開くと決めたら、上限で閉じた印を外す（印が残っていると backend は Unity を起こさない）。
  // 外して状態を取り直してから見張る（★取り直す前の古い状態の「閉じた」で、すぐ閉じた画面に戻らないように）
  const [watching, setWatching] = useState(false);
  useEffect(() => {
    if (state !== "open") return;
    let alive = true;
    void dismissUnityLimitNotice()
      .then(() => refreshUnityStatus())
      .catch(() => {})
      .finally(() => alive && setWatching(true));
    return () => {
      alive = false;
      setWatching(false);
    };
  }, [state]);

  // 開いている間に上限で閉じられたら、パネルを外す
  useUnityStatusFeed(
    (s) => {
      if (s?.limitNotice?.state === "closed") setState((cur) => (cur === "open" ? "closed" : cur));
    },
    { enabled: state === "open" && watching },
  );

  useEffect(() => {
    if (state !== "open") return;
    // 一覧から付けてきた印は、読み込み直したときに古い候補で聞き飛ばさないよう消す
    const url = new URL(window.location.href);
    if (url.searchParams.has("close")) {
      url.searchParams.delete("close");
      window.history.replaceState(window.history.state, "", url);
    }
  }, [state]);

  // 印を外し終えてからパネルを出す（先に出すと、パネルの頼みが「閉じている」で断られる）
  if (state === "open" && watching) return <>{children}</>;
  if (state === "closed") {
    return (
      <div className={styles.dockPanelBody}>
        <div className={styles.unityLimitGate} role="alertdialog" aria-labelledby="unity-limit-gate-title">
          <h2 id="unity-limit-gate-title" className={styles.unityLimitGateTitle}>{t("unity_limit.closed_title")}</h2>
          <p>{t("unity_limit.closed")}</p>
          <div className={styles.unityLimitGateActions}>
            <button
              type="button"
              className={styles.uploadButton}
              onClick={() => {
                setState("checking");
                setRound((r) => r + 1);
              }}
            >
              {t("unity_limit.reopen")}
            </button>
            <Link href="/" className={styles.button}>
              {t("unity_limit.gate_back")}
            </Link>
          </div>
        </div>
      </div>
    );
  }
  if (state === "checking" || state === "open") {
    return (
      <div className={styles.dockPanelBody}>
        <p className={`${styles.muted} ${styles.panelPlaceholder}`}>{t("common.loading")}</p>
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
