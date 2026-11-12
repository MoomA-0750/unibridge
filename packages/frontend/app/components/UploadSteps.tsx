"use client";

import { useEffect, useState } from "react";
import type { MessageKey } from "@/lib/i18n";
import type { UploadStep, UploadStepGroup } from "@/lib/upload-steps";
import { UPLOAD_BUILD_TARGET_LABEL } from "../context/UploadContext";
import { useT } from "../context/LocaleContext";
import { Icon } from "./Icon";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// 下調べ（Review the upload）・アップロードの段階の一覧。
//
// Unity が自分のダイアログで出している「いま何をしているか・どこまで進んだか」を、画面でも同じ粒度で出す。
// 終わった段階には結果（容量・版）を、進行中の段階には SDK の文面と送った割合を添える。
// ---------------------------------------------------------------------------

function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function UploadSteps({
  groups,
  phase,
  running,
  failed,
  startedAt,
  mirrored = false,
}: {
  groups: UploadStepGroup[];
  phase: "prepare" | "execute";
  /** まだ動いているか（経過時間を進める） */
  running: boolean;
  /** 失敗で終わったか（進行中だった段階に×を付ける） */
  failed: boolean;
  startedAt: number | null;
  /** 写しで上げている（揃えた後の変更は今回に入らないことを出す） */
  mirrored?: boolean;
}) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  return (
    <div className={styles.uploadSteps} role="status" aria-live="polite">
      <div className={styles.uploadStepsHead}>
        <span>{t(phase === "prepare" ? "upload.steps.title_prepare" : "upload.steps.title_execute")}</span>
        {running && startedAt !== null ? (
          <span className={styles.muted}>{t("upload.steps.elapsed", { time: formatElapsed(now - startedAt) })}</span>
        ) : null}
      </div>
      {mirrored && running ? <p className={styles.uploadStepsNote}>{t("upload.steps.mirror_note")}</p> : null}
      {groups.map((g) => (
        <div key={g.buildTarget ?? "prepare"}>
          {groups.length > 1 && g.buildTarget ? (
            <div className={styles.uploadStepsGroup}>{UPLOAD_BUILD_TARGET_LABEL[g.buildTarget]}</div>
          ) : null}
          <ol className={styles.uploadStepList}>
            {g.steps.map((step) => (
              <StepRow key={step.key} step={step} phase={phase} failed={failed} />
            ))}
          </ol>
        </div>
      ))}
    </div>
  );
}

function StepRow({ step, phase, failed }: { step: UploadStep; phase: "prepare" | "execute"; failed: boolean }) {
  const t = useT();
  // 失敗で終わったときは、進行中だった段階が止まった場所
  const state = failed && step.state === "active" ? "failed" : step.state;
  const label =
    step.key === "launch" && phase === "execute"
      ? t("upload.step.launch_gui")
      : t(`upload.step.${step.key}` as MessageKey);

  let detail: string | null = null;
  if (step.detail?.kind === "bytes") detail = formatBytes(step.detail.bytes);
  else if (step.detail?.kind === "version") detail = t("upload.step.version", { version: step.detail.version });
  else if (step.detail?.kind === "status" && state === "active") {
    detail = step.percent != null ? `${step.percent}% · ${step.detail.text}` : step.detail.text;
  }

  return (
    <li className={`${styles.uploadStep} ${styles[`uploadStep_${state}`] ?? ""}`}>
      <span className={styles.uploadStepMark} aria-hidden="true">
        {state === "done" ? (
          <Icon name="check" size={12} />
        ) : state === "failed" ? (
          <Icon name="close" size={12} />
        ) : state === "active" ? (
          <span className={styles.uploadStepSpinner} />
        ) : (
          <span className={styles.uploadStepDot} />
        )}
      </span>
      <span className={styles.uploadStepLabel}>
        {label}
        {state === "active" ? <span className={styles.visuallyHidden}>{t("upload.step.state_active")}</span> : null}
        {state === "done" ? <span className={styles.visuallyHidden}>{t("upload.step.state_done")}</span> : null}
        {state === "failed" ? <span className={styles.visuallyHidden}>{t("upload.step.state_failed")}</span> : null}
      </span>
      {detail ? <span className={styles.uploadStepDetail}>{detail}</span> : null}
      {state === "active" && step.key === "upload" && step.percent != null ? (
        <span className={styles.uploadStepBar} aria-hidden="true">
          <span style={{ width: `${step.percent}%` }} />
        </span>
      ) : null}
    </li>
  );
}
