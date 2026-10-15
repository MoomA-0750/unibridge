"use client";

import { useEffect, useRef, useState } from "react";
import { fetchUploadResult, findRunningJob, submitUploadCheck, submitUploadFix } from "@/lib/api";
import { awaitJobResult } from "@/lib/jobs";
import { notifyUnityContentChanged, onUnityContentChanged } from "@/lib/events";
import type { UploadCheckItem, UploadResult } from "@/lib/types";
import { useT } from "../context/LocaleContext";
import { useHistory } from "../context/HistoryContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";
import { Icon, type IconName } from "./Icon";

// ---------------------------------------------------------------------------
// VRChat SDK の Builder の Validations 欄と同じもの。
//
// SDK の検査（エラー・警告・情報・リンク）とパフォーマンスランクの内訳を出し、Auto Fix が
// 付いた項目はその場で直せる。検査は Unity を一時的に起動するので1分半ほどかかる。押したとき
// だけ走らせ、前回の結果（同じアバターのものだけ）を出しておく。シーンを変えたら「変えたあと
// まだ検査していない」と出す（古い結果を今の状態のように見せない）。
// ---------------------------------------------------------------------------

const LEVEL_MARK: Record<UploadCheckItem["level"], IconName> = {
  error: "close",
  warning: "alert",
  info: "info",
  link: "external",
};

const RATING_CLASS: Record<string, string> = {
  Excellent: styles.perfExcellent,
  Good: styles.perfGood,
  Medium: styles.perfMedium,
  Poor: styles.perfPoor,
  VeryPoor: styles.perfVeryPoor,
};

/** 悪い順（SDK の並びは崩さずに、既定の表示で悪いものから見せる） */
const RATING_ORDER = ["VeryPoor", "Poor", "Medium", "Good", "Excellent", "None"];

export function UploadChecks({
  targetId,
  scenePath,
  disabled,
}: {
  /** 検査するアバター（GlobalObjectId）。決まっていなければ null */
  targetId: string | null;
  scenePath: string;
  disabled: boolean;
}) {
  const t = useT();
  const { bumpHistory } = useHistory();
  const [result, setResult] = useState<UploadResult | null>(null);
  const [running, setRunning] = useState<"check" | "fix" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [stale, setStale] = useState(false);
  const [allStats, setAllStats] = useState(false);
  const [fixedCount, setFixedCount] = useState<number | null>(null);

  // 前回の検査の結果（このアバターのものだけ）
  useEffect(() => {
    let alive = true;
    void fetchUploadResult("check")
      .then((r) => {
        if (alive) setResult(r);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => onUnityContentChanged(() => setStale(true)), []);

  const forThisTarget =
    result && targetId && result.targetId === targetId && (!scenePath || result.scenePath === scenePath) ? result : null;
  const report = forThisTarget?.report?.ran ? forThisTarget.report : null;

  const runCheck = async () => {
    if (!targetId) return;
    setRunning("check");
    setError(null);
    setFixedCount(null);
    let jobId: string;
    try {
      jobId = (await submitUploadCheck({ targetId, scenePath: scenePath || undefined })).id;
    } catch (e) {
      setError(e);
      setRunning(null);
      return;
    }
    await followCheck(jobId);
  };

  /** 検査のジョブを最後まで追う（ページを更新したあとの追い直しにも使う） */
  const followCheck = async (jobId: string) => {
    setRunning("check");
    try {
      const r = await awaitJobResult<UploadResult>(jobId, "upload.checks.failed");
      if (r) setResult(r);
      setStale(false);
    } catch (e) {
      setError(e);
    } finally {
      setRunning(null);
    }
  };

  const fix = async (texts: string[]) => {
    if (!targetId) return;
    setRunning("fix");
    setError(null);
    let jobId: string;
    try {
      jobId = (await submitUploadFix({ targetId, scenePath: scenePath || undefined, issues: texts })).id;
    } catch (e) {
      setError(e);
      setRunning(null);
      return;
    }
    await followFix(jobId);
  };

  /** 自動修正のジョブを最後まで追う（ページを更新したあとの追い直しにも使う） */
  const followFix = async (jobId: string) => {
    setRunning("fix");
    try {
      const r = await awaitJobResult<UploadResult>(jobId, "upload.fix.job_failed");
      if (r) setResult(r);
      setFixedCount(r?.fixedIssues?.length ?? 0);
      // 他のパネルに変わったことを知らせる。返ってきた結果は直したあとに検査し直したものなので、
      // 自分の「まだ検査していない」は下ろす（同じ処理の中なのでまとめて反映される）
      notifyUnityContentChanged();
      setStale(false);
      bumpHistory();
    } catch (e) {
      setError(e);
    } finally {
      setRunning(null);
    }
  };

  // ★開いたとき、検査・自動修正が走っていれば、その続きを出す（ページを更新すると「実行中」を忘れて
  //   また押せた。backend も同じものは二重に積まない）
  const followRef = useRef({ followCheck, followFix });
  useEffect(() => {
    followRef.current = { followCheck, followFix };
  });
  useEffect(() => {
    let alive = true;
    void (async () => {
      const fixing = await findRunningJob("upload-fix");
      if (!alive) return;
      if (fixing) {
        void followRef.current.followFix(fixing.id);
        return;
      }
      const checking = await findRunningJob("upload-check");
      if (alive && checking) void followRef.current.followCheck(checking.id);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const busy = disabled || running !== null || !targetId;
  const errors = report?.items.filter((i) => i.level === "error") ?? [];
  const fixables = report?.items.filter((i) => i.fixable) ?? [];
  const stats = report
    ? [...report.stats].sort((a, b) => RATING_ORDER.indexOf(a.rating) - RATING_ORDER.indexOf(b.rating))
    : [];
  const shownStats = allStats
    ? stats
    : stats.filter((s) => s.category !== "Overall" && s.rating !== "Excellent" && s.rating !== "Good");

  return (
    <div className={styles.blueprintSection}>
      <div className={styles.blueprintHead}>
        <strong>{t("upload.checks.title")}</strong>
        {report && (
          <span className={`${styles.perfBadge} ${RATING_CLASS[report.overallRating] ?? ""}`}>
            {report.overallRating}
          </span>
        )}
        {report && (
          <span className={styles.muted}>
            {report.mobile ? t("upload.checks.basis_mobile") : t("upload.checks.basis_pc")}
          </span>
        )}
        <button type="button" className={styles.inspectorMinorButton} disabled={busy} onClick={() => void runCheck()}>
          {running === "check"
            ? t("upload.checks.running")
            : report
              ? t("upload.checks.rerun")
              : t("upload.checks.run")}
        </button>
      </div>

      {!targetId ? (
        <p className={styles.muted}>{t("upload.blueprint.no_target")}</p>
      ) : !report ? (
        <p className={styles.muted}>{t("upload.checks.not_yet")}</p>
      ) : (
        <>
          {stale && <p className={styles.muted}>{t("upload.checks.stale")}</p>}
          {errors.length > 0 && <p className={styles.menuResultBad}>{t("upload.checks.blocking", { count: errors.length })}</p>}
          {fixedCount !== null && <p className={styles.muted}>{t("upload.fix.done", { count: fixedCount })}</p>}

          {report.items.length === 0 ? (
            <p className={styles.muted}>{t("upload.checks.no_items")}</p>
          ) : (
            <ul className={styles.checkList}>
              {report.items.map((item) => (
                <li key={`${item.level}:${item.text}`} className={styles.checkItem} data-level={item.level}>
                  <span className={styles.checkMark} aria-label={t(`upload.checks.level.${item.level}`)}>
                    <Icon name={LEVEL_MARK[item.level]} size={12} />
                  </span>
                  <span className={styles.checkText}>
                    {item.level === "link" ? (
                      <a href={item.url} target="_blank" rel="noreferrer">
                        {item.text}
                      </a>
                    ) : (
                      item.text
                    )}
                  </span>
                  {item.fixable && (
                    <button
                      type="button"
                      className={styles.inspectorMinorButton}
                      disabled={busy}
                      onClick={() => void fix([item.text])}
                    >
                      {t("upload.checks.auto_fix")}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {fixables.length > 0 && (
            <p className={styles.muted}>
              {running === "fix" ? t("upload.fix.running") : t("upload.checks.fix_note")}
            </p>
          )}

          {stats.length > 0 && (
            <>
              <ul className={styles.checkList}>
                {shownStats.map((s) => (
                  <li key={s.category} className={styles.checkItem}>
                    <span className={`${styles.perfBadge} ${RATING_CLASS[s.rating] ?? ""}`}>{s.rating}</span>
                    <span className={styles.checkText}>{s.text}</span>
                  </li>
                ))}
              </ul>
              <button type="button" className={styles.fileDownloadLink} onClick={() => setAllStats((v) => !v)}>
                {allStats ? t("upload.checks.stats_less") : t("upload.checks.stats_all", { count: stats.length })}
              </button>
            </>
          )}
        </>
      )}
      {error ? <ErrorNotice error={error} /> : null}
    </div>
  );
}
