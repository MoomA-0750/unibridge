"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { fetchMigrationSafety, setCurrentProject, verifyMigrationRemote } from "@/lib/api";
import { notifyProjectsChanged } from "@/lib/events";
import { formatBytes } from "@/lib/format";
import { intlTag } from "@/lib/i18n/locale";
import type { MessageKey } from "@/lib/i18n";
import { setProjectScope } from "@/lib/project-scope";
import type {
  SafetyBranchInfo,
  SafetyProjectReport,
  SafetyRemoteVerifyResult,
  SafetyReport,
  SafetyStatus,
} from "@/lib/types";
import { useLocale } from "../context/LocaleContext";
import { usePanelHost } from "../context/PanelHostContext";
import { useProjectContext } from "../context/ProjectContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

function statusIcon(status: SafetyStatus): string {
  switch (status) {
    case "safe":
      return "✓";
    case "caution":
      return "!";
    case "unknown":
      return "?";
    case "unsafe":
      return "✕";
  }
}

function statusBadgeClass(status: SafetyStatus): string {
  switch (status) {
    case "safe":
      return `${styles.badge} ${styles.badgeAccent}`;
    case "caution":
      return `${styles.badge} ${styles.badgeWarn}`;
    case "unknown":
      return styles.badge;
    case "unsafe":
      return `${styles.badge} ${styles.badgeDanger}`;
  }
}

function branchSyncLabel(
  b: SafetyBranchInfo,
  t: (key: MessageKey, params?: Record<string, string | number>) => string,
): string {
  switch (b.syncState) {
    case "synced":
      return t("migration.safety.detail.branch.synced");
    case "ahead":
      return t("migration.safety.detail.branch.ahead", { count: b.ahead ?? 0 });
    case "behind":
      return t("migration.safety.detail.branch.behind", { count: b.behind ?? 0 });
    case "diverged":
      return t("migration.safety.detail.branch.diverged", {
        ahead: b.ahead ?? 0,
        behind: b.behind ?? 0,
      });
    case "no_upstream_unpushed":
      return t("migration.safety.detail.branch.no_upstream_unpushed", { count: b.ahead ?? 0 });
    case "no_upstream_reachable":
      return t("migration.safety.detail.branch.no_upstream_reachable");
    case "upstream_missing":
      return t("migration.safety.detail.branch.upstream_missing");
    case "upstream_missing_unpushed":
      return t("migration.safety.detail.branch.upstream_missing_unpushed", { count: b.ahead ?? 0 });
    case "local_remote_only":
      return t("migration.safety.detail.branch.local_remote_only");
    case "unverifiable":
      return t("migration.safety.detail.branch.unverifiable");
  }
}

export function MigrationSafetyTab() {
  const { t, locale } = useLocale();
  const panelHost = usePanelHost();
  const { current, setCurrent } = useProjectContext();
  const router = useRouter();
  const tableTitleId = useId();
  const dialogTitleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [report, setReport] = useState<SafetyReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [filter, setFilter] = useState<"all" | "attention">("all");
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [verifyResults, setVerifyResults] = useState<Record<string, SafetyRemoteVerifyResult>>({});
  const [verifyErrors, setVerifyErrors] = useState<Record<string, unknown>>({});
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [confirmSwitchProject, setConfirmSwitchProject] = useState<SafetyProjectReport | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await fetchMigrationSafety());
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (confirmSwitchProject && !dlg.open) {
      dlg.showModal();
    } else if (!confirmSwitchProject && dlg.open) {
      dlg.close();
    }
  }, [confirmSwitchProject]);

  const formatTime = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(intlTag(locale), {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  };

  const runVerifyRemote = async (project: SafetyProjectReport) => {
    const targetRemote = project.remotes.find((r) => !r.isLocalPath)?.name;
    setVerifyingId(project.projectId);
    setVerifyErrors((prev) => {
      const next = { ...prev };
      delete next[project.projectId];
      return next;
    });
    try {
      const res = await verifyMigrationRemote(project.projectId, targetRemote);
      setVerifyResults((prev) => ({ ...prev, [project.projectId]: res }));
    } catch (e) {
      setVerifyErrors((prev) => ({ ...prev, [project.projectId]: e }));
    } finally {
      setVerifyingId(null);
    }
  };

  const openGitForProject = async (project: SafetyProjectReport) => {
    if (panelHost?.scope === "manage") {
      if (current?.id !== project.projectId) {
        setSwitchingId(project.projectId);
        setError(null);
        try {
          const res = await setCurrentProject(project.projectId);
          setCurrent(res.current);
          setProjectScope(res.current.id);
          notifyProjectsChanged();
        } catch (e) {
          setError(e);
          setSwitchingId(null);
          return;
        }
        setSwitchingId(null);
      }
      panelHost.showPanel("git");
      return;
    }

    if (current?.id === project.projectId) {
      panelHost?.showPanel("git");
      return;
    }
    setConfirmSwitchProject(project);
  };

  const visibleProjects = (report?.projects ?? []).filter((p) =>
    filter === "all" ? true : p.status !== "safe",
  );
  const attentionCount = (report?.projects ?? []).filter((p) => p.status !== "safe").length;

  return (
    <div className={styles.migrationSectionStack}>
      <div className={styles.fileBrowserToolbar}>
        <div className={styles.migrationSummaryBadges}>
          {report && (
            <>
              <span className={`${styles.badge} ${styles.badgeAccent}`}>
                ✓ {t("migration.safety.status.safe")}: {report.summary.safe}
              </span>
              <span className={`${styles.badge} ${styles.badgeWarn}`}>
                ! {t("migration.safety.status.caution")}: {report.summary.caution}
              </span>
              <span className={styles.badge}>
                ? {t("migration.safety.status.unknown")}: {report.summary.unknown}
              </span>
              <span className={`${styles.badge} ${styles.badgeDanger}`}>
                ✕ {t("migration.safety.status.unsafe")}: {report.summary.unsafe}
              </span>
            </>
          )}
        </div>
        <div className={styles.vpmToolbarActions}>
          <div className={styles.seg} role="group" aria-label={t("migration.safety.col.status")}>
            <button
              type="button"
              className={`${styles.segItem} ${filter === "all" ? styles.segItemActive : ""}`}
              aria-pressed={filter === "all"}
              onClick={() => setFilter("all")}
            >
              {t("migration.safety.filter_all", { count: report?.summary.total ?? 0 })}
            </button>
            <button
              type="button"
              className={`${styles.segItem} ${filter === "attention" ? styles.segItemActive : ""}`}
              aria-pressed={filter === "attention"}
              onClick={() => setFilter("attention")}
            >
              {t("migration.safety.filter_attention", { count: attentionCount })}
            </button>
          </div>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => void load()}
            disabled={loading}
          >
            {loading ? t("migration.safety.checking") : t("migration.safety.recheck")}
          </button>
        </div>
      </div>

      {report && (
        <p className={styles.settingsNote}>
          {t("migration.safety.checked_at", { time: formatTime(report.checkedAt) })}
        </p>
      )}

      <p className={styles.settingsNote} role="note">
        {t("migration.safety.honest_note")}
      </p>

      {error ? <ErrorNotice error={error} onRetry={() => void load()} /> : null}
      {loading && !report && <p className={styles.muted}>{t("migration.safety.checking")}</p>}

      {report && report.projects.length === 0 && (
        <p className={styles.muted}>{t("migration.safety.empty")}</p>
      )}
      {report && report.projects.length > 0 && visibleProjects.length === 0 && (
        <p className={styles.muted}>{t("migration.safety.empty_attention")}</p>
      )}

      {visibleProjects.length > 0 && (
        <div
          tabIndex={0}
          role="region"
          aria-labelledby={tableTitleId}
          className={styles.migrationTableWrap}
        >
          <table
            className={styles.migrationTable}
            style={
              {
                "--col-status": JSON.stringify(t("migration.safety.col.status")),
                "--col-issues": JSON.stringify(t("migration.safety.col.issues")),
                "--col-actions": JSON.stringify(t("migration.safety.col.actions")),
              } as React.CSSProperties
            }
          >
            <caption id={tableTitleId} className={styles.visuallyHidden}>
              {t("migration.tab.safety")}
            </caption>
            <thead>
              <tr>
                <th scope="col">{t("migration.safety.col.project")}</th>
                <th scope="col">{t("migration.safety.col.status")}</th>
                <th scope="col">{t("migration.safety.col.issues")}</th>
                <th scope="col">{t("migration.safety.col.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {visibleProjects.map((p) => {
                const hasNetworkRemote = p.remotes.some((r) => !r.isLocalPath);
                const verifyRes = verifyResults[p.projectId];
                const verifyErr = verifyErrors[p.projectId];
                return (
                  <tr key={p.projectId}>
                    <th scope="row">
                      <div className={styles.migrationProjectCell}>
                        <strong>{p.name}</strong>
                        <span className={styles.settingsPath}>{p.head.branch ?? (p.head.detached ? "HEAD (detached)" : "")}</span>
                      </div>
                    </th>
                    <td>
                      <span className={statusBadgeClass(p.status)}>
                        <span aria-hidden="true">{statusIcon(p.status)}</span>{" "}
                        {t(`migration.safety.status.${p.status}` as MessageKey)}
                      </span>
                    </td>
                    <td>
                      {p.issues.length === 0 ? (
                        <span className={styles.muted}>{t("migration.safety.no_issues")}</span>
                      ) : (
                        <ul className={styles.migrationIssueList}>
                          {p.issues.map((iss, idx) => (
                            <li key={`${iss.code}-${idx}`}>
                              {t(`migration.safety.issue.${iss.code}` as MessageKey, {
                                ...iss.params,
                                root: p.rootInfo.root ?? "",
                              })}
                            </li>
                          ))}
                        </ul>
                      )}
                      {p.gitError && <p className={styles.settingsWarn}>{p.gitError}</p>}

                      <details className={styles.migrationDetails}>
                        <summary>{t("migration.safety.details")}</summary>
                        <div className={styles.migrationDetailsBody}>
                          <p className={styles.settingsNote}>
                            {p.lastFetchAt
                              ? t("migration.safety.detail.last_fetch", { time: formatTime(p.lastFetchAt) })
                              : t("migration.safety.detail.last_fetch_unknown")}
                          </p>
                          <div>
                            <strong>{t("migration.safety.detail.remotes")}:</strong>{" "}
                            {p.remotes.length === 0 ? (
                              <span className={styles.muted}>{t("migration.safety.detail.no_remotes")}</span>
                            ) : (
                              <ul className={styles.migrationSubList}>
                                {p.remotes.map((r) => (
                                  <li key={r.name}>
                                    <code>{r.name}</code>: <span className={styles.settingsPath}>{r.pushUrl}</span>{" "}
                                    {r.isLocalPath && (
                                      <span className={`${styles.badge} ${styles.badgeDanger}`}>
                                        {t("migration.safety.detail.local_path_badge")}
                                      </span>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                          {p.branches.length > 0 && (
                            <div>
                              <strong>{t("migration.safety.detail.branches", { count: p.branches.length })}</strong>
                              <ul className={styles.migrationSubList}>
                                {p.branches.map((b) => (
                                  <li key={b.name}>
                                    <code>{b.name}</code>
                                    {b.upstream ? ` → ${b.upstream}` : ""}: {branchSyncLabel(b, t)}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {p.stashes.count > 0 && (
                            <div>
                              <strong>{t("migration.safety.detail.stashes", { count: p.stashes.count })}</strong>
                              <ul className={styles.migrationSubList}>
                                {p.stashes.entries.map((entry, idx) => (
                                  <li key={idx}>
                                    <code>{entry}</code>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>
                      </details>

                      {verifyErr ? <ErrorNotice error={verifyErr} /> : null}
                      {verifyRes && (
                        <div className={styles.migrationVerifyBox}>
                          <strong>
                            {t("migration.safety.verify_result.title", {
                              remote: verifyRes.remote,
                              time: formatTime(verifyRes.checkedAt),
                            })}
                          </strong>
                          <ul className={styles.migrationSubList}>
                            {verifyRes.branches.map((vb) => (
                              <li key={vb.name}>
                                <code>{vb.name}</code>:{" "}
                                {t(`migration.safety.verify_result.${vb.status}` as MessageKey, {
                                  branches: vb.matchedBranches?.join(", ") ?? "",
                                })}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </td>
                    <td>
                      <div className={styles.migrationRowActions}>
                        <button
                          type="button"
                          className={`${styles.button} ${styles.buttonSm}`}
                          onClick={() => void openGitForProject(p)}
                          disabled={switchingId === p.projectId}
                        >
                          {t("migration.safety.open_git")}
                        </button>
                        {hasNetworkRemote && (
                          <button
                            type="button"
                            className={`${styles.button} ${styles.buttonSm}`}
                            onClick={() => void runVerifyRemote(p)}
                            disabled={verifyingId === p.projectId}
                          >
                            {verifyingId === p.projectId
                              ? t("migration.safety.verifying_remote")
                              : t("migration.safety.verify_remote")}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {report && (
        <details className={styles.migrationAccordion} open>
          <summary>{t("migration.safety.env.heading")}</summary>
          <div className={styles.migrationDetailsBody}>
            <p className={styles.settingsNote}>
              {report.environment.downloads.truncated
                ? t("migration.safety.env.downloads_truncated", {
                    count: report.environment.downloads.count,
                    size: formatBytes(report.environment.downloads.totalBytes),
                  })
                : t("migration.safety.env.downloads", {
                    count: report.environment.downloads.count,
                    size: formatBytes(report.environment.downloads.totalBytes),
                  })}
              {" "}
              {t("migration.safety.env.downloads_note")}
            </p>
            {report.environment.browserProfileExists && (
              <p className={styles.settingsNote}>{t("migration.safety.env.browser_profile")}</p>
            )}
            <p className={styles.settingsNote}>{t("migration.safety.env.vrchat_sdk")}</p>
            {report.environment.nonUnityDirs.totalCount > 0 && (
              <p className={styles.settingsWarn}>
                {t("migration.safety.env.non_unity", {
                  count: report.environment.nonUnityDirs.totalCount,
                  names: report.environment.nonUnityDirs.names.slice(0, 10).join(", "),
                })}
              </p>
            )}
            {report.environment.activeBlockers.length > 0 && (
              <p className={styles.settingsWarn}>
                {t("migration.safety.env.blockers", {
                  count: report.environment.activeBlockers.reduce((a, b) => a + b.count, 0),
                })}
              </p>
            )}
            <div>
              <strong>{t("migration.safety.env.tools_heading")}</strong>
              <ul className={styles.migrationToolsList}>
                {report.environment.tools.map((tool) => (
                  <li key={tool.name}>
                    <code>{tool.name}</code>:{" "}
                    <span className={tool.available ? `${styles.badge} ${styles.badgeAccent}` : `${styles.badge} ${styles.badgeWarn}`}>
                      {t(tool.available ? "migration.safety.env.tool_ok" : "migration.safety.env.tool_missing")}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </details>
      )}

      <dialog
        ref={dialogRef}
        className={styles.nativeDialog}
        aria-labelledby={dialogTitleId}
        onClose={() => setConfirmSwitchProject(null)}
      >
        {confirmSwitchProject && (
          <form
            method="dialog"
            className={styles.nativeDialogBody}
            onSubmit={(e) => {
              e.preventDefault();
              const id = confirmSwitchProject.projectId;
              setConfirmSwitchProject(null);
              router.push(`/?project=${encodeURIComponent(id)}&panel=git`);
            }}
          >
            <h1 id={dialogTitleId} className={styles.modalTitle}>
              {t("migration.safety.open_git_confirm_title")}
            </h1>
            <p className={styles.settingsNote}>
              {t("migration.safety.open_git_confirm_body", { name: confirmSwitchProject.name })}
            </p>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.button}
                autoFocus
                onClick={() => setConfirmSwitchProject(null)}
              >
                {t("migration.safety.open_git_confirm_cancel")}
              </button>
              <button type="submit" className={styles.modalPrimary}>
                {t("migration.safety.open_git_confirm_ok")}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </div>
  );
}
