"use client";

import { useCallback, useState } from "react";
import {
  cancelAssistant,
  cancelBrowserDownload,
  cancelWaitingJob,
  downloadDisplayName,
  escapeUnityModal,
  openProjectInUnity,
  stopUnity,
  type BackgroundJob,
  type BackgroundTasks,
  type BackgroundUnity,
} from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { bakeProgressText, knownFailureKey } from "@/lib/jobs";
import type { UploadBuildTarget } from "@/lib/types";
import { UPLOAD_BUILD_TARGET_LABEL } from "../context/UploadContext";
import { assistantNow, uploadView } from "./taskProgress";
import { switchUnityModeSaving } from "@/lib/unity-mode";
import { refreshUnityStatus } from "@/lib/unity-status-feed";
import { refreshBackgroundTasks, useBackgroundTasksFeed } from "@/lib/background-tasks-feed";
import type { UnityStatusResponse } from "@/lib/types";
import { hasKey, type MessageKey } from "@/lib/i18n";
import { useLocale, useT } from "../context/LocaleContext";
import { usePanelHost } from "../context/PanelHostContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Unity と裏の仕事（右上の Unity の状態を押すと開く）。
//
// ★取り込み・展開・ダウンロード・アップロードは、ダイアログやパネルを閉じても裏で進む。
//   閉じると様子を見る場所が無くなっていたので、ここに集める。Unity 自身の様子
//   （モード・Play・未保存のシーン）と、起動・終了・モードの切り替えもここでできる
// ---------------------------------------------------------------------------

/** 開いている間の読み直しの間隔 */
const POLL_MS = 1500;

/** 裏の仕事（backend の中で進む短い仕事）の種類ごとの名前 */
const TASK_KIND_LABEL = { extract: "tasks.extract", libraryScan: "tasks.libraryScan", boothMeta: "tasks.boothMeta" } as const;

function elapsed(from: number, now: number): string {
  const s = Math.max(0, Math.round((now - from) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
}

/**
 * 進み具合のバー。★割合が分からないときは出さない（以前は動かないバーを出していて、
 * 進んでいるのか分からないと言われた。2026-11-12）。代わりに文で今の段階を出す
 */
function Progress({ value }: { value: number | null }) {
  if (value === null) return null;
  return (
    <span className={styles.browserDownloadProgress}>
      <span style={{ width: `${Math.floor(Math.min(1, Math.max(0, value)) * 100)}%` }} />
    </span>
  );
}

export function TaskCenter({ status }: { status: UnityStatusResponse | null }) {
  const { t, tReason } = useLocale();
  const panelHost = usePanelHost();
  const [data, setData] = useState<BackgroundTasks | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      await refreshBackgroundTasks();
    } catch {
      // 失敗は購読の onError で受ける
    }
  }, []);
  // 一覧は画面全体で1本（lib/background-tasks-feed）。経過時間を進めるため、届くたびに now も進める
  useBackgroundTasksFeed(
    (d) => {
      setData(d);
      setNow(Date.now());
    },
    { intervalMs: POLL_MS, onError: setError },
  );

  /** 押した操作を1つずつ（押している間はほかのボタンを止める） */
  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      await Promise.all([load(), refreshUnityStatus().catch(() => null)]);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const jobLabel = (j: BackgroundJob) => {
    const key = `tasks.job.${j.name}`;
    return hasKey(key) ? t(key as MessageKey) : j.name;
  };

  // --- Unity -----------------------------------------------------------------
  const state = status?.state ?? "stopped";
  const running = state === "running";
  const mode = status?.mode ?? status?.wantedMode ?? "batch";
  const playKey = status?.playState && status.playState !== "edit" && status.playState !== "unknown" ? `tasks.play.${status.playState}` : null;

  // --- 裏の仕事 ---------------------------------------------------------------
  const visibleJobs = (data?.jobs ?? []).filter((j) => !j.quiet);
  const quietJobs = (data?.jobs ?? []).filter((j) => j.quiet);
  const downloads = (data?.downloads ?? []).filter((d) => d.state === "inProgress");
  const runningTasks = (data?.tasks ?? []).filter((x) => x.state === "running");
  const runningOps = (data?.operations ?? []).filter((o) => o.finishedAt === null);
  const nothing =
    data !== null &&
    visibleJobs.length === 0 &&
    quietJobs.length === 0 &&
    downloads.length === 0 &&
    runningTasks.length === 0 &&
    runningOps.length === 0 &&
    !data.assistant;

  // 終わったもの（新しい順）
  type Done = { key: string; label: string; detail: string | null; ok: boolean; at: number; error: string | null };
  const done: Done[] = [
    ...(data?.recentJobs ?? []).map((j) => ({
      key: `job-${j.id}`,
      label: jobLabel(j),
      detail: j.detail ? tReason(j.detail) : j.detail,
      ok: j.state === "completed",
      at: j.finishedAt ?? 0,
      error: knownFailureKey(j.error) ? t(knownFailureKey(j.error)!) : j.error ? tReason(j.error) : j.error,
    })),
    ...(data?.operations ?? [])
      .filter((o) => o.finishedAt !== null)
      .map((o) => ({ key: o.id, label: t(`tasks.op.${o.kind}` as MessageKey), detail: o.label, ok: o.ok === true, at: o.finishedAt ?? 0, error: o.error ? tReason(o.error) : o.error })),
    ...(data?.tasks ?? [])
      .filter((x) => x.state !== "running")
      .map((x) => ({ key: x.id, label: t(TASK_KIND_LABEL[x.kind]), detail: x.label ? tReason(x.label) : x.label, ok: x.state === "completed", at: x.finishedAt ?? 0, error: x.error ? tReason(x.error) : null })),
    ...(data?.downloads ?? [])
      .filter((d) => d.state === "canceled")
      .map((d) => ({ key: `dl-${d.id ?? d.name}`, label: t("tasks.download"), detail: downloadDisplayName(d, t), ok: false, at: d.startedAt ?? 0, error: t("browser.download_failed") })),
  ].sort((a, b) => b.at - a.at);

  return (
    <div className={styles.taskCenter}>
      {/* --- Unity ------------------------------------------------------------ */}
      <section className={styles.taskSection}>
        <h3 className={styles.taskHeading}>Unity</h3>
        <dl className={styles.taskFacts}>
          <dt>{t("tasks.unity.state")}</dt>
          <dd>
            {t(`unity.${state}` as MessageKey)}
            {status?.activity ? ` · ${t(`unity.activity.${status.activity}` as MessageKey)}` : ""}
          </dd>
          {status?.projectName && (
            <>
              <dt>{t("tasks.unity.project")}</dt>
              <dd>{status.projectName}</dd>
            </>
          )}
          <dt>{t("tasks.unity.mode")}</dt>
          <dd>
            {t(mode === "gui" ? "tasks.unity.mode_gui" : "tasks.unity.mode_batch")}
            {status?.wantedMode && running && status.mode && status.wantedMode !== status.mode
              ? ` → ${t(status.wantedMode === "gui" ? "tasks.unity.mode_gui" : "tasks.unity.mode_batch")}`
              : ""}
          </dd>
          {playKey && (
            <>
              <dt>Play</dt>
              <dd>
                {t(playKey as MessageKey)}
                {status?.paused ? ` · ${t("tasks.play.paused")}` : ""}
              </dd>
            </>
          )}
          {status?.dirtyScenes && (
            <>
              <dt>{t("tasks.unity.unsaved")}</dt>
              <dd>{status.dirtyScenes}</dd>
            </>
          )}
        </dl>
        {status?.inModal && <p className={styles.taskWarn}>{t("tasks.unity.in_modal")}</p>}
        <div className={styles.taskActions}>
          {state === "stopped" && (
            <button type="button" className={`${styles.button} ${styles.buttonSm} ${styles.buttonPrimary}`} disabled={busy !== null} onClick={() => void act("start", openProjectInUnity)}>
              {t("tasks.unity.start")}
            </button>
          )}
          {running && (
            <button
              type="button"
              className={`${styles.button} ${styles.buttonSm}`}
              disabled={busy !== null}
              title={status?.dirtyScenes ? t("tasks.unity.stop_saves") : undefined}
              onClick={() => void act("stop", stopUnity)}
            >
              {t("tasks.unity.stop")}
            </button>
          )}
          <button
            type="button"
            className={`${styles.button} ${styles.buttonSm}`}
            disabled={busy !== null || state === "starting" || state === "stopping"}
            onClick={() =>
              void act("mode", () =>
                switchUnityModeSaving((status?.wantedMode ?? mode) === "gui" ? "batch" : "gui", (scenePath) =>
                  t("editor_windows.mode_save_label", { name: scenePath.replace(/^.*\//, "").replace(/\.unity$/, "") }),
                ),
              )
            }
          >
            {t((status?.wantedMode ?? mode) === "gui" ? "tasks.unity.to_batch" : "tasks.unity.to_gui")}
          </button>
          {status?.inModal && (
            <button type="button" className={`${styles.button} ${styles.buttonSm}`} disabled={busy !== null} onClick={() => void act("escape", escapeUnityModal)}>
              {t("tasks.unity.escape")}
            </button>
          )}
        </div>
      </section>

      {/* --- 起動している Unity（プロジェクトごと・写し） ------------------------------- */}
      {(data?.unities?.length ?? 0) > 0 && (
        <section className={styles.taskSection}>
          <h3 className={styles.taskHeading}>{t("tasks.unities", { count: data!.unities!.length })}</h3>
          <ul className={styles.taskList}>
            {data!.unities!.map((u) => (
              <UnityInstanceRow key={u.key} u={u} now={now} jobLabel={jobLabel} />
            ))}
          </ul>
        </section>
      )}

      {/* --- 動いているもの -------------------------------------------------------- */}
      <section className={styles.taskSection}>
        <h3 className={styles.taskHeading}>{t("tasks.running")}</h3>
        {data === null && !error && <p className={styles.muted}>{t("common.loading")}</p>}
        {nothing && <p className={styles.muted}>{t("tasks.none")}</p>}
        <ul className={styles.taskList}>
          <RunningTaskItems data={data} now={now} busy={busy} act={act} />
          {data?.assistant && (
            <li className={styles.taskRow}>
              <div className={styles.taskRowHead}>
                <span className={styles.taskKind}>Claude</span>
                <span className={styles.taskName}>{data.assistant.title ? tReason(data.assistant.title) : t("tasks.assistant")}</span>
                {panelHost && (
                  <button type="button" className={`${styles.button} ${styles.buttonSm}`} onClick={() => panelHost.showPanel("assistant")}>
                    {t("tasks.open")}
                  </button>
                )}
                <button type="button" className={`${styles.button} ${styles.buttonSm}`} disabled={busy !== null} onClick={() => void act("assistant", () => cancelAssistant(data.assistant?.sessionId))}>
                  {t("tasks.stop")}
                </button>
              </div>
              <span className={styles.taskMeta}>
                {[
                  data.assistant.toolCount ? t("tasks.assistant_tools", { count: data.assistant.toolCount }) : null,
                  data.assistant.startedAt ? elapsed(data.assistant.startedAt, now) : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || t("tasks.assistant")}
              </span>
              <span className={styles.taskLog} title={data.assistant.current ?? undefined}>
                {assistantNow(data.assistant, t)}
              </span>
            </li>
          )}
          {quietJobs.length > 0 && (
            <li className={styles.taskQuiet}>
              {t("tasks.quiet", { count: quietJobs.length, names: [...new Set(quietJobs.map(jobLabel))].join(", ") })}
            </li>
          )}
        </ul>
      </section>

      {/* --- 終わったもの（30分） ---------------------------------------------------- */}
      {done.length > 0 && (
        <section className={styles.taskSection}>
          <h3 className={styles.taskHeading}>{t("tasks.recent")}</h3>
          <ul className={styles.taskList}>
            {done.slice(0, 12).map((d) => (
              <li key={d.key} className={styles.taskRow}>
                <div className={styles.taskRowHead}>
                  <span className={d.ok ? styles.taskOk : styles.taskFailed} aria-label={d.ok ? t("tasks.ok") : t("tasks.failed")}>
                    {d.ok ? "✓" : "✕"}
                  </span>
                  <span className={styles.taskKind}>{d.label}</span>
                  <span className={styles.taskName} title={d.detail ?? undefined}>{d.detail ?? ""}</span>
                  <span className={styles.taskMeta}>{t("tasks.ago", { time: elapsed(d.at, now) })}</span>
                </div>
                {!d.ok && d.error && <span className={styles.taskLog} title={d.error}>{d.error}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {panelHost && (
        <div className={styles.taskActions}>
          <button type="button" className={`${styles.button} ${styles.buttonSm}`} onClick={() => panelHost.showPanel("logs")}>
            {t("tasks.open_logs")}
          </button>
          <button type="button" className={`${styles.button} ${styles.buttonSm}`} onClick={() => panelHost.showPanel("downloads")}>
            {t("tasks.open_files")}
          </button>
        </div>
      )}
      {error !== null && <ErrorNotice error={error} />}
    </div>
  );
}

/** 起動している Unity 1つ分の行（何のプロジェクトか・いま何をしているか・待っている仕事の数） */
function UnityInstanceRow({ u, now, jobLabel }: { u: BackgroundUnity; now: number; jobLabel: (j: BackgroundJob) => string }) {
  const { t, tReason } = useLocale();
  const active = u.jobs.find((j) => j.state === "active");
  const waiting = u.jobs.filter((j) => j.state === "waiting").length;
  const label = (j: BackgroundUnity["jobs"][number]) => jobLabel(j as unknown as BackgroundJob);
  const doing = active
    ? `${label(active)}${active.detail ? ` (${tReason(active.detail)})` : ""} · ${elapsed(active.startedAt ?? active.queuedAt, now)}`
    : u.state === "running"
      ? u.lastUsedAt
        ? t("tasks.unity_idle_since", { time: elapsed(u.lastUsedAt, now) })
        : t("tasks.unity_idle")
      : t(`unity.${u.state}` as MessageKey);
  return (
    <li className={styles.taskRow}>
      <div className={styles.taskRowHead}>
        <span className={styles.taskKind}>
          {u.mirror ? t("tasks.unity_mirror") : t(u.mode === "gui" ? "tasks.unity.mode_gui" : "tasks.unity.mode_batch")}
        </span>
        <span className={styles.taskName} title={u.key}>
          {u.mirror
            ? t(u.mirrorTarget ? "tasks.unity_mirror_of_target" : "tasks.unity_mirror_of", { name: u.projectId, target: u.mirrorTarget ?? "" })
            : u.projectId}
        </span>
        {u.current && <span className={styles.badge}>{t("tasks.unity_this_tab")}</span>}
      </div>
      <span className={styles.taskMeta}>
        {doing}
        {waiting > 0 ? ` · ${t("tasks.unity_waiting", { count: waiting })}` : ""}
      </span>
      {active?.lastLog && <span className={styles.taskLog} title={active.lastLog}>{bakeProgressText(active.lastLog, t) ?? active.lastLog}</span>}
    </li>
  );
}

/**
 * 動いている仕事の行（ダウンロード・展開・Unity の仕事・パッケージなどの操作）。
 * 「Unity と裏の仕事」と、Claude パネルの返答中の下（アップロード・取り込みなどの進み具合）で使う
 */
export function RunningTaskItems({
  data,
  now,
  busy = null,
  act,
}: {
  data: BackgroundTasks | null;
  now: number;
  busy?: string | null;
  /** 取り消しのボタンを出すとき（無ければ出さない） */
  act?: (key: string, fn: () => Promise<unknown>) => void | Promise<void>;
}) {
  const { t, tReason } = useLocale();
  const jobLabel = (j: BackgroundJob) => {
    const key = `tasks.job.${j.name}`;
    return hasKey(key) ? t(key as MessageKey) : j.name;
  };
  const visibleJobs = (data?.jobs ?? []).filter((j) => !j.quiet);
  // 順番待ちの仕事が、何の終わりを待っているか（Unity の仕事は1つずつ）
  const activeJob = (data?.jobs ?? []).find((j) => j.state === "active");
  const waitingFor = activeJob ? `${jobLabel(activeJob)}${activeJob.detail ? ` (${tReason(activeJob.detail)})` : ""}` : null;
  const downloads = (data?.downloads ?? []).filter((d) => d.state === "inProgress");
  const runningTasks = (data?.tasks ?? []).filter((x) => x.state === "running");
  const runningOps = (data?.operations ?? []).filter((o) => o.finishedAt === null);
  return (
    <>
    {downloads.map((d) => (
      <li key={`dl-${d.id ?? d.name}`} className={styles.taskRow}>
        <div className={styles.taskRowHead}>
          <span className={styles.taskKind}>{t("tasks.download")}</span>
          <span className={styles.taskName} title={downloadDisplayName(d, t)}>{downloadDisplayName(d, t)}</span>
          {d.id && act && (
            <button type="button" className={`${styles.button} ${styles.buttonSm}`} disabled={busy !== null} onClick={() => void act!(`dl-${d.id}`, () => cancelBrowserDownload(d.id!))}>
              {t("tasks.cancel")}
            </button>
          )}
        </div>
        <Progress value={d.totalBytes > 0 ? d.receivedBytes / d.totalBytes : null} />
        <span className={styles.taskMeta}>
          {d.totalBytes > 0 ? `${formatBytes(d.receivedBytes)} / ${formatBytes(d.totalBytes)}` : formatBytes(d.receivedBytes)}
          {d.startedAt ? ` · ${elapsed(d.startedAt, now)}` : ""}
        </span>
      </li>
    ))}
    {runningTasks.map((x) => (
      <li key={x.id} className={styles.taskRow}>
        <div className={styles.taskRowHead}>
          <span className={styles.taskKind}>{t(TASK_KIND_LABEL[x.kind])}</span>
          <span className={styles.taskName} title={x.label ? tReason(x.label) : undefined}>{x.label ? tReason(x.label) : x.label}</span>
        </div>
        <Progress value={x.progress} />
        <span className={styles.taskMeta}>
          {x.total ? t("tasks.items", { done: x.done ?? 0, total: x.total }) : ""} · {elapsed(x.startedAt, now)}
        </span>
      </li>
    ))}
    {visibleJobs.map((j) => {
      const up = j.state === "active" ? uploadView(j) : null;
      // アップロードの概要: 何を・どこへ・新規か上書きか
      const upSummary = j.upload
        ? [
            j.upload.avatarName,
            j.upload.buildTargets
              .map((x) => UPLOAD_BUILD_TARGET_LABEL[x as UploadBuildTarget] ?? x)
              .join(" + ") || null,
            j.name === "upload-execute" ? t(j.upload.overwrite ? "tasks.upload_overwrite" : "tasks.upload_new") : null,
          ]
            .filter(Boolean)
            .join(" · ")
        : null;
      return (
      <li key={j.id} className={styles.taskRow}>
        <div className={styles.taskRowHead}>
          <span className={styles.taskKind}>{jobLabel(j)}</span>
          <span className={styles.taskName} title={j.detail ? tReason(j.detail) : undefined}>{j.detail ? tReason(j.detail) : ""}</span>
          {j.state === "waiting" && act && (
            <button type="button" className={`${styles.button} ${styles.buttonSm}`} disabled={busy !== null} onClick={() => void act!(`job-${j.id}`, () => cancelWaitingJob(j.id))}>
              {t("tasks.cancel")}
            </button>
          )}
        </div>
        {upSummary && <span className={styles.taskMeta}>{upSummary}</span>}
        {up && <Progress value={up.value} />}
        <span className={styles.taskMeta}>
          {j.state === "waiting"
            ? waitingFor
              ? t("tasks.waiting_for", { name: waitingFor })
              : t("tasks.waiting")
            : up && up.stepKey
              ? `${t("tasks.upload_steps", {
                  done: up.done,
                  total: up.total,
                  step: t(`upload.step.${up.stepKey}` as MessageKey),
                })}${up.target ? ` (${up.target})` : ""} · ${t("tasks.overall", { percent: Math.floor(up.value * 100) })} · ${elapsed(j.startedAt ?? j.queuedAt, now)}`
              : `${t("tasks.active")} · ${elapsed(j.startedAt ?? j.queuedAt, now)}`}
          {j.importing !== null ? ` · ${t("tasks.importing", { count: j.importing })}` : ""}
        </span>
        {j.upload?.snapshotAt ? (
          <span className={styles.taskMeta}>
            {t("tasks.upload_snapshot", {
              time: new Date(j.upload.snapshotAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            })}
            {(j.upload.changedSince ?? 0) > 0 ? ` · ${t("tasks.upload_changed_since", { count: j.upload.changedSince ?? 0 })}` : ""}
          </span>
        ) : null}
        {up?.detail ? (
          <span className={styles.taskLog} title={up.detail}>{up.detail}</span>
        ) : (
          j.lastLog && <span className={styles.taskLog} title={j.lastLog}>{bakeProgressText(j.lastLog, t) ?? j.lastLog}</span>
        )}
      </li>
      );
    })}
    {runningOps.map((o) => (
      <li key={o.id} className={styles.taskRow}>
        <div className={styles.taskRowHead}>
          <span className={styles.taskKind}>{t(`tasks.op.${o.kind}` as MessageKey)}</span>
          <span className={styles.taskName} title={o.label}>{o.label}</span>
        </div>
        <Progress value={o.progress?.overall ?? null} />
        <span className={styles.taskMeta}>
          {o.progress?.overall != null ? `${Math.floor(o.progress.overall * 100)}% · ` : ""}
          {o.progress?.line ? `${o.progress.line} · ` : ""}
          {`${t("tasks.active")} · ${elapsed(o.startedAt, now)}`}
        </span>
      </li>
    ))}
    </>
  );
}

/** 動いている仕事（静かな読み込みを除く）があるか */
export function hasRunningTaskItems(data: BackgroundTasks | null): boolean {
  if (!data) return false;
  return (
    data.jobs.some((j) => !j.quiet) ||
    data.downloads.some((d) => d.state === "inProgress") ||
    data.tasks.some((x) => x.state === "running") ||
    data.operations.some((o) => o.finishedAt === null)
  );
}
