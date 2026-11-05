"use client";

import { useEffect, useState } from "react";
import { bakeControl, fetchBackgroundTasks, submitBakeJob, type BackgroundJob } from "@/lib/api";
import { awaitJobDone } from "@/lib/jobs";
import { notifyUnityContentChanged } from "@/lib/events";
import { useHierarchyPick } from "../context/HierarchyContext";
import { useHistory } from "../context/HistoryContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// ベイク（Unity の Lighting の窓の Generate Lighting と、Occlusion Culling の窓の Bake）。
// ベイクは数分〜数十分かかるので裏の仕事にし、進み具合（%）と経過時間を出す。やめる・結果を消すもできる。
// 設定（Lightmapper・解像度など）は「Lighting」「Occlusion Culling」のパネル（Unity の窓）で決める
// ---------------------------------------------------------------------------

type Kind = "lighting" | "occlusion";

export function BakePanel() {
  const t = useT();
  const { dumpedScenePath } = useHierarchyPick("dumpedScenePath");
  const { bumpHistory } = useHistory();
  const [running, setRunning] = useState<{ kind: Kind; jobId: string } | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<string | null>(null);

  // 走っている間は、裏の仕事の一覧から最後の行（進み具合）を読む
  useEffect(() => {
    if (!running) return;
    let alive = true;
    const timer = window.setInterval(() => {
      fetchBackgroundTasks()
        .then((r) => {
          if (!alive) return;
          const j: BackgroundJob | undefined = r.jobs.find((x) => String(x.id) === running.jobId);
          if (j?.lastLog) setLine(j.lastLog.replace(/^\[UnibridgeBake\] /, ""));
        })
        .catch(() => {
          // 読めなくても仕事は進む
        });
    }, 2000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [running]);

  const start = async (kind: Kind) => {
    if (!dumpedScenePath || running) return;
    setError(null);
    setDone(null);
    setLine(null);
    try {
      const job = await submitBakeJob(kind, dumpedScenePath, t(kind === "lighting" ? "bake.label.lighting" : "bake.label.occlusion"));
      setRunning({ kind, jobId: String(job.id) });
      await awaitJobDone(job.id, "bake.failed");
      bumpHistory();
      notifyUnityContentChanged();
      setDone(t("bake.done"));
    } catch (e) {
      setError(e);
    } finally {
      setRunning(null);
    }
  };

  const control = async (op: "cancel" | "clear", kind: Kind) => {
    setError(null);
    try {
      await bakeControl(op, kind, dumpedScenePath ?? undefined);
      if (op === "clear") {
        notifyUnityContentChanged();
        setDone(t("bake.cleared"));
      }
    } catch (e) {
      setError(e);
    }
  };

  if (!dumpedScenePath) return <p className={styles.animEmpty}>{t("bake.no_scene")}</p>;
  return (
    <div className={styles.bakePanel}>
      <p className={styles.muted}>{t("bake.scene", { scene: dumpedScenePath.split("/").pop() ?? dumpedScenePath })}</p>
      {(["lighting", "occlusion"] as const).map((kind) => (
        <div key={kind} className={styles.bakeRow}>
          <strong>{t(kind === "lighting" ? "bake.lighting" : "bake.occlusion")}</strong>
          <button
            type="button"
            className={styles.inspectorMinorButton}
            disabled={!!running}
            onClick={() => void start(kind)}
          >
            {t("bake.start")}
          </button>
          {running?.kind === kind && (
            <button type="button" className={styles.inspectorMinorButton} onClick={() => void control("cancel", kind)}>
              {t("bake.cancel")}
            </button>
          )}
          <button type="button" className={styles.inspectorMinorButton} disabled={!!running} onClick={() => void control("clear", kind)}>
            {t("bake.clear")}
          </button>
        </div>
      ))}
      {running && <p>{line ?? t("bake.starting")}</p>}
      {done && !running && <p className={styles.muted}>{done}</p>}
      {error ? <ErrorNotice error={error} /> : null}
      <p className={styles.animEmptySmall}>{t("bake.hint")}</p>
    </div>
  );
}
