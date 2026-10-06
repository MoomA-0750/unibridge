"use client";

import { useState } from "react";
import { submitUploadFix } from "@/lib/api";
import { awaitJobResult } from "@/lib/jobs";
import type { UploadResult } from "@/lib/types";
import { useT } from "../context/LocaleContext";
import { useHistory } from "../context/HistoryContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// SDKの検査で見つかった問題の一覧と「自動で直す」
//
// Control Panel の Validations 欄と同じ中身。SDKが Auto Fix を持っている問題は
// まとめて直せる。直したあと残った問題が無ければ、下調べからやり直す（onFixed）。
// ---------------------------------------------------------------------------

export function ValidationIssueList({
  result,
  onFixed,
}: {
  result: UploadResult;
  onFixed?: () => void;
}) {
  const t = useT();
  const { bumpHistory } = useHistory();
  const [issues, setIssues] = useState(result.validationIssues ?? []);
  const [fixing, setFixing] = useState(false);
  const [fixedCount, setFixedCount] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);

  const fixable = issues.filter((i) => i.fixable);

  const fix = async () => {
    setError(null);
    setFixing(true);
    try {
      const job = await submitUploadFix({
        scenePath: result.scenePath || undefined,
        targetId: result.targetId || undefined,
        issues: fixable.map((i) => i.text),
      });
      const fixed = await awaitJobResult<UploadResult>(job.id, "upload.fix.job_failed");
      const remaining = fixed?.validationIssues ?? [];
      setFixedCount(fixed?.fixedIssues?.length ?? 0);
      bumpHistory();
      setIssues(remaining);
      if (remaining.length === 0) onFixed?.();
    } catch (e) {
      setError(e);
    } finally {
      setFixing(false);
    }
  };

  return (
    <div className={styles.loginBox}>
      <span className={styles.uploadResultTitle}>{t("upload.fix.title")}</span>
      {issues.length > 0 ? (
        <ul className={styles.errorList}>
          {issues.map((issue) => (
            <li key={issue.text}>
              {issue.text}
              {issue.fixable && (
                <span className={styles.muted}> {t("upload.fix.fixable")}</span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <span className={styles.muted}>{t("upload.fix.none_left")}</span>
      )}

      {fixedCount !== null && (
        <span className={styles.muted}>{t("upload.fix.done", { count: fixedCount })}</span>
      )}

      {fixable.length > 0 && (
        <div className={styles.loginActions}>
          <button
            type="button"
            className={styles.retry}
            disabled={fixing}
            onClick={() => void fix()}
          >
            {t("upload.fix.button", { count: fixable.length })}
          </button>
          {fixing && <span className={styles.muted}>{t("upload.fix.running")}</span>}
        </div>
      )}
      {fixable.length > 0 && !fixing && (
        <span className={styles.muted}>{t("upload.fix.note")}</span>
      )}

      {error !== null && <ErrorNotice error={error} />}
    </div>
  );
}
