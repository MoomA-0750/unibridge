"use client";

import { useCallback, useEffect, useState } from "react";
import { exportMigrationBundle, fetchMigrationInventory } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import type { MessageKey } from "@/lib/i18n";
import type { MigrationInventory, MigrationSectionId } from "@/lib/types";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

function timestampForFile(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export function MigrationExportTab() {
  const t = useT();
  const [inventory, setInventory] = useState<MigrationInventory | null>(null);
  const [selected, setSelected] = useState<Set<MigrationSectionId>>(new Set());
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const inv = await fetchMigrationInventory();
      setInventory(inv);
      setSelected(new Set(inv.sections.filter((s) => s.available).map((s) => s.id)));
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = (id: MigrationSectionId, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const runExport = async () => {
    if (exporting || selected.size === 0) return;
    setExporting(true);
    setError(null);
    setDoneMsg(null);
    try {
      const bundle = await exportMigrationBundle([...selected]);
      const json = JSON.stringify(bundle, null, 2);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `unibridge-migration-${timestampForFile()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setDoneMsg(t("migration.export.done", { size: formatBytes(blob.size) }));
    } catch (e) {
      setError(e);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className={styles.migrationSectionStack}>
      <h2 className={styles.settingsHeading}>{t("migration.export.heading")}</h2>
      <p className={styles.settingsNote}>{t("migration.export.note")}</p>

      {error ? <ErrorNotice error={error} onRetry={() => void load()} /> : null}
      {loading && !inventory && <p className={styles.muted}>{t("common.loading")}</p>}

      {inventory && (
        <form
          className={styles.migrationSectionStack}
          onSubmit={(e) => {
            e.preventDefault();
            void runExport();
          }}
        >
          <fieldset className={styles.migrationFieldset}>
            <legend className={styles.migrationLegend}>{t("migration.export.select_legend")}</legend>
            <ul className={styles.settingsList}>
              {inventory.sections.map((s) => (
                <li key={s.id} className={styles.settingsRow}>
                  <label className={styles.settingsChoice}>
                    <input
                      type="checkbox"
                      checked={selected.has(s.id)}
                      onChange={(e) => toggle(s.id, e.target.checked)}
                      disabled={exporting}
                    />
                    <span>{t(`migration.section.${s.id}` as MessageKey)}</span>
                  </label>
                  <span className={styles.fileRowMeta}>
                    <span className={styles.badge}>
                      {t("migration.export.item_count", {
                        count: s.count,
                        size: formatBytes(s.bytes),
                      })}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </fieldset>

          <div>
            <button
              type="submit"
              className={`${styles.button} ${styles.buttonPrimary}`}
              disabled={exporting || selected.size === 0}
            >
              {exporting ? t("migration.export.exporting") : t("migration.export.button")}
            </button>
          </div>

          {doneMsg && (
            <p className={styles.structuralAddNotice} role="status">
              {doneMsg}
            </p>
          )}

          <details className={styles.migrationAccordion}>
            <summary>{t("migration.export.excluded_heading")}</summary>
            <div className={styles.migrationDetailsBody}>
              <ul className={styles.migrationSubList}>
                {inventory.excludedDirs.map((d) => (
                  <li key={d}>
                    <code>{d}</code>
                  </li>
                ))}
              </ul>
            </div>
          </details>

          <details className={styles.migrationAccordion}>
            <summary>{t("migration.export.checklist_heading")}</summary>
            <div className={styles.migrationDetailsBody}>
              {inventory.checklist.gitAccounts.length > 0 && (
                <div>
                  <strong>
                    {t("migration.checklist.git_accounts", {
                      count: inventory.checklist.gitAccounts.length,
                    })}
                  </strong>
                  <ul className={styles.migrationSubList}>
                    {inventory.checklist.gitAccounts.map((a, idx) => (
                      <li key={idx}>
                        {a.kind} · {a.username} ({a.baseUrl})
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {inventory.checklist.hasEnvGiteaToken && (
                <p className={styles.settingsNote}>{t("migration.checklist.env_gitea")}</p>
              )}
              {inventory.checklist.webPush.configured && (
                <p className={styles.settingsNote}>
                  {t("migration.checklist.web_push", {
                    count: inventory.checklist.webPush.subscriptionCount,
                  })}
                </p>
              )}
              <div>
                <strong>{t("migration.checklist.env_entries")}</strong>
                <ul className={styles.migrationSubList}>
                  {inventory.checklist.envEntries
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
            </div>
          </details>
        </form>
      )}
    </div>
  );
}
