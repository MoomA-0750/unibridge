"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, previewMigrationImport } from "@/lib/api";
import { notifyRegistriesChanged, requestSettingsGroup } from "@/lib/events";
import type { MessageKey } from "@/lib/i18n";
import { intlTag, type Locale } from "@/lib/i18n/locale";
import { findRunningOperation, operationStreamPath } from "@/lib/operations";
import { streamSSE } from "@/lib/sse";
import type {
  MigrationApplyResult,
  MigrationMergeMode,
  MigrationPreview,
  MigrationSectionId,
} from "@/lib/types";
import { useLocale } from "../context/LocaleContext";
import { usePanelHost } from "../context/PanelHostContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

const MAX_IMPORT_BYTES = 16 * 1024 * 1024;

function formatExportDate(iso: string, locale: Locale): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(intlTag(locale), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function MigrationImportTab() {
  const { t, locale } = useLocale();
  const panelHost = usePanelHost();
  const fileInputId = useId();
  const tableTitleId = useId();
  const confirmTitleId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [fileName, setFileName] = useState<string | null>(null);

  const [bundle, setBundle] = useState<unknown>(null);
  const [mode, setMode] = useState<MigrationMergeMode>("merge");
  const [selected, setSelected] = useState<Set<MigrationSectionId>>(new Set());
  const [preview, setPreview] = useState<MigrationPreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const [progress, setProgress] = useState<{ section: string; percent: number } | null>(null);
  const [result, setResult] = useState<MigrationApplyResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const runPreview = useCallback(
    async (nextBundle: unknown, nextMode: MigrationMergeMode, nextSections?: MigrationSectionId[]) => {
      setPreviewBusy(true);
      setError(null);
      try {
        const res = await previewMigrationImport({
          bundle: nextBundle,
          mode: nextMode,
          ...(nextSections ? { sections: nextSections } : {}),
        });
        setPreview(res);
        if (!nextSections) {
          setSelected(new Set(res.sections.filter((s) => s.includedInBundle).map((s) => s.id)));
        }
      } catch (e) {
        setPreview(null);
        setError(e);
      } finally {
        setPreviewBusy(false);
      }
    },
    [],
  );

  const consumeApply = useCallback(
    async (events: AsyncGenerator<{ event: string; data: string }>) => {
      setApplying(true);
      setError(null);
      setProgress(null);
      try {
        for await (const evt of events) {
          if (evt.event === "step") {
            const d = JSON.parse(evt.data) as { section?: string; overall?: number };
            setProgress({
              section: d.section ?? "",
              percent: Math.round((d.overall ?? 0) * 100),
            });
          } else if (evt.event === "done") {
            const d = JSON.parse(evt.data) as {
              success: boolean;
              result?: MigrationApplyResult;
              code?: string;
              params?: Record<string, string | number>;
              error?: string;
            };
            if (d.result) {
              setResult(d.result);
              notifyRegistriesChanged();
            } else if (!d.success) {
              setError(new ApiError(400, d.error ?? "Import failed", d, d.code, d.params));
            }
          }
        }
      } catch (e) {
        setError(e);
      } finally {
        setApplying(false);
        setProgress(null);
      }
    },
    [],
  );

  useEffect(() => {
    let alive = true;
    void findRunningOperation("migration").then((op) => {
      if (!alive || !op) return;
      void consumeApply(streamSSE(operationStreamPath(op.id), { method: "GET" }));
    });
    return () => {
      alive = false;
    };
  }, [consumeApply]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (confirmOpen && !dlg.open) dlg.showModal();
    else if (!confirmOpen && dlg.open) dlg.close();
  }, [confirmOpen]);

  const handleFile = async (file: File | null) => {
    setResult(null);
    setError(null);
    setPreview(null);
    setBundle(null);
    setFileName(file ? file.name : null);
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      setError(
        new ApiError(
          413,
          "Migration file too large",
          undefined,
          "migration_bundle_too_large",
          { maxMb: Math.round(MAX_IMPORT_BYTES / (1024 * 1024)) },
        ),
      );
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      setBundle(parsed);
      await runPreview(parsed, mode);
    } catch {
      setError(
        new ApiError(400, "Invalid JSON", undefined, "migration_invalid_bundle", {
          detail: "Invalid JSON",
        }),
      );
    }
  };

  const changeMode = (nextMode: MigrationMergeMode) => {
    setMode(nextMode);
    if (bundle) {
      void runPreview(bundle, nextMode, [...selected]);
    }
  };

  const toggleSection = (id: MigrationSectionId, checked: boolean) => {
    const next = new Set(selected);
    if (checked) next.add(id);
    else next.delete(id);
    setSelected(next);
    if (bundle) {
      void runPreview(bundle, mode, [...next]);
    }
  };

  const executeImport = () => {
    if (!bundle || selected.size === 0 || applying) return;
    setResult(null);
    void consumeApply(
      streamSSE("/api/migration/import/apply", {
        method: "POST",
        body: { bundle, mode, sections: [...selected] },
      }),
    );
  };

  const requestApply = () => {
    if (mode === "overwrite") {
      setConfirmOpen(true);
    } else {
      executeImport();
    }
  };

  const openSettings = (group: "accounts" | "notify") => {
    requestSettingsGroup(group);
    panelHost?.showPanel("settings");
  };

  const activeChecklist = result?.checklist ?? preview?.checklist ?? null;

  return (
    <div className={styles.migrationSectionStack}>
      <h2 className={styles.settingsHeading}>{t("migration.import.heading")}</h2>
      <p className={styles.settingsNote}>{t("migration.import.note")}</p>

      <form
        className={styles.migrationSectionStack}
        onSubmit={(e) => {
          e.preventDefault();
          requestApply();
        }}
      >
        <div className={styles.migrationFileField}>
          <label htmlFor={fileInputId}>{t("migration.import.file_label")}</label>
          <div className={styles.migrationFilePicker}>
            <input
              ref={fileInputRef}
              id={fileInputId}
              type="file"
              accept=".json,application/json"
              className={styles.visuallyHidden}
              disabled={applying || previewBusy}
              onChange={(e) => void handleFile(e.target.files?.[0] ?? null)}
            />
            <button
              type="button"
              className={styles.button}
              disabled={applying || previewBusy}
              onClick={() => fileInputRef.current?.click()}
            >
              {t("migration.import.choose_file")}
            </button>
            <span className={styles.settingsPath}>{fileName ?? t("migration.import.no_file")}</span>
          </div>
        </div>

        <fieldset className={styles.migrationFieldset}>
          <legend className={styles.migrationLegend}>{t("migration.import.mode_legend")}</legend>
          <div className={styles.settingsChoices}>
            <label className={styles.settingsChoice}>
              <input
                type="radio"
                name="migration-import-mode"
                checked={mode === "merge"}
                onChange={() => changeMode("merge")}
                disabled={applying || previewBusy}
              />
              {t("migration.import.mode_merge")}
            </label>
            <label className={styles.settingsChoice}>
              <input
                type="radio"
                name="migration-import-mode"
                checked={mode === "overwrite"}
                onChange={() => changeMode("overwrite")}
                disabled={applying || previewBusy}
              />
              {t("migration.import.mode_overwrite")}
            </label>
          </div>
        </fieldset>

        {error ? <ErrorNotice error={error} /> : null}
        {previewBusy && <p className={styles.muted}>{t("migration.import.preview_loading")}</p>}

        {preview && (
          <div className={styles.migrationSectionStack}>
            <h3 className={styles.settingsSubheading}>
              {t("migration.import.preview_heading", {
                from: preview.sourcePlatform,
                to: preview.targetPlatform,
              })}
            </h3>
            <p className={styles.settingsNote}>
              {t("migration.import.preview_meta", { date: formatExportDate(preview.exportedAt, locale) })}
            </p>

            {preview.environmentWarnings.length > 0 && (
              <ul className={styles.migrationWarnStack}>
                {preview.environmentWarnings.map((w, idx) => (
                  <li key={`${w.code}-${idx}`} className={styles.settingsWarn}>
                    {t(`migration.import.env_warn.${w.code}` as MessageKey, w.params)}
                  </li>
                ))}
              </ul>
            )}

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
                    "--col-status": JSON.stringify(t("migration.import.col.add")),
                    "--col-issues": JSON.stringify(t("migration.import.col.overwrite")),
                    "--col-actions": JSON.stringify(t("migration.import.col.skip")),
                  } as React.CSSProperties
                }
              >
                <caption id={tableTitleId} className={styles.visuallyHidden}>
                  {t("migration.import.preview_sections")}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">{t("migration.import.col.section")}</th>
                    <th scope="col">{t("migration.import.col.add")}</th>
                    <th scope="col">{t("migration.import.col.overwrite")}</th>
                    <th scope="col">{t("migration.import.col.skip")}</th>
                    <th scope="col">{t("migration.import.col.conflicts")}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.sections.map((s) => (
                    <tr key={s.id}>
                      <th scope="row">
                        <label className={styles.settingsChoice}>
                          <input
                            type="checkbox"
                            checked={selected.has(s.id)}
                            disabled={!s.includedInBundle || applying || previewBusy}
                            onChange={(e) => toggleSection(s.id, e.target.checked)}
                          />
                          <span>{t(`migration.section.${s.id}` as MessageKey)}</span>
                        </label>
                        {!s.includedInBundle && (
                          <span className={styles.settingsNote}> {t("migration.import.not_included")}</span>
                        )}
                      </th>
                      <td>{s.addCount}</td>
                      <td>{s.overwriteCount}</td>
                      <td>{s.skipCount}</td>
                      <td>
                        {s.conflictItems.length > 0 && (
                          <span className={styles.settingsNote}>{s.conflictItems.slice(0, 5).join(", ")}</span>
                        )}
                        {s.warnings.map((w, idx) => (
                          <p key={idx} className={styles.settingsWarn}>
                            {t(`migration.import.warn.${w.code}` as MessageKey, w.params)}
                          </p>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div>
              <button
                type="submit"
                className={`${styles.button} ${styles.buttonPrimary}`}
                disabled={applying || previewBusy || selected.size === 0}
              >
                {applying ? t("migration.import.applying") : t("migration.import.apply_button")}
              </button>
            </div>
          </div>
        )}
      </form>

      {applying && progress && (
        <div role="status" className={styles.migrationSectionStack}>
          <span
            className={styles.browserDownloadProgress}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress.percent}
          >
            <span style={{ width: `${progress.percent}%` }} />
          </span>
          <p className={styles.muted}>
            {t("migration.import.progress", {
              section: progress.section
                ? t(`migration.section.${progress.section}` as MessageKey)
                : "",
              percent: progress.percent,
            })}
          </p>
        </div>
      )}

      {result && (
        <section className={styles.settingsSection} aria-live="polite">
          <h3 className={styles.settingsHeading}>{t("migration.import.result_heading")}</h3>
          <p className={styles.settingsNote}>
            {t("migration.import.result_backup", { path: result.backupDir })}
          </p>
          <ul className={styles.settingsList}>
            {result.sections.map((s) => (
              <li key={s.id} className={styles.settingsRow}>
                <span className={styles.settingsRowMain}>
                  <span className={styles.settingsRowName}>
                    {t(`migration.section.${s.id}` as MessageKey)}
                  </span>
                  <span className={styles.settingsNote}>
                    {t("migration.import.result_counts", {
                      added: s.added,
                      updated: s.updated,
                      skipped: s.skipped,
                      failed: s.failed,
                    })}
                  </span>
                  {s.errors.length > 0 && (
                    <span className={styles.settingsWarn}>{s.errors.join("; ")}</span>
                  )}
                </span>
                <span className={styles.badge}>
                  {t(`migration.import.result_status.${s.status}` as MessageKey)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {activeChecklist && (result || preview) && (
        <section className={styles.settingsSection}>
          <h3 className={styles.settingsHeading}>{t("migration.export.checklist_heading")}</h3>
          {activeChecklist.gitAccounts.length > 0 && (
            <div className={styles.migrationSectionStack}>
              <p className={styles.settingsNote}>
                {t("migration.checklist.git_accounts", {
                  count: activeChecklist.gitAccounts.length,
                })}
              </p>
              <ul className={styles.migrationSubList}>
                {activeChecklist.gitAccounts.map((a, idx) => (
                  <li key={idx}>
                    {a.kind} · {a.username} ({a.baseUrl})
                  </li>
                ))}
              </ul>
              {panelHost && (
                <div>
                  <button
                    type="button"
                    className={`${styles.button} ${styles.buttonSm}`}
                    onClick={() => openSettings("accounts")}
                  >
                    {t("migration.checklist.open_accounts")}
                  </button>
                </div>
              )}
            </div>
          )}

          {activeChecklist.hasEnvGiteaToken && (
            <p className={styles.settingsNote}>{t("migration.checklist.env_gitea")}</p>
          )}

          {activeChecklist.webPush.configured && (
            <div className={styles.migrationSectionStack}>
              <p className={styles.settingsNote}>
                {t("migration.checklist.web_push", {
                  count: activeChecklist.webPush.subscriptionCount,
                })}
              </p>
              {panelHost && (
                <div>
                  <button
                    type="button"
                    className={`${styles.button} ${styles.buttonSm}`}
                    onClick={() => openSettings("notify")}
                  >
                    {t("migration.checklist.open_notify")}
                  </button>
                </div>
              )}
            </div>
          )}

          <details className={styles.migrationAccordion}>
            <summary>{t("migration.checklist.env_entries")}</summary>
            <div className={styles.migrationDetailsBody}>
              <ul className={styles.migrationSubList}>
                {activeChecklist.envEntries
                  .filter((e) => e.configured)
                  .map((e) => (
                    <li key={e.key}>
                      <code>{e.key}</code>:{" "}
                      {e.kind === "secret"
                        ? t("migration.checklist.env_kind.secret")
                        : e.kind === "path"
                          ? t("migration.checklist.env_kind.path")
                          : e.value ?? t("migration.checklist.env_configured")}
                    </li>
                  ))}
              </ul>
            </div>
          </details>
        </section>
      )}

      <dialog
        ref={dialogRef}
        className={styles.nativeDialog}
        aria-labelledby={confirmTitleId}
        onClose={() => setConfirmOpen(false)}
      >
        {confirmOpen && (
          <form
            method="dialog"
            className={styles.nativeDialogBody}
            onSubmit={(e) => {
              e.preventDefault();
              setConfirmOpen(false);
              executeImport();
            }}
          >
            <h1 id={confirmTitleId} className={styles.modalTitle}>
              {t("migration.import.confirm_overwrite_title")}
            </h1>
            <p className={styles.settingsNote}>{t("migration.import.confirm_overwrite_body")}</p>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.button}
                autoFocus
                onClick={() => setConfirmOpen(false)}
              >
                {t("migration.import.confirm_overwrite_cancel")}
              </button>
              <button type="submit" className={`${styles.button} ${styles.buttonDanger}`}>
                {t("migration.import.confirm_overwrite_ok")}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </div>
  );
}
