"use client";

import { useEffect, useId, useState } from "react";
import { onMigrationTabRequested, takeMigrationTabRequest, type MigrationTab } from "@/lib/events";
import { useT } from "../context/LocaleContext";
import { MigrationExportTab } from "./MigrationExportTab";
import { MigrationImportTab } from "./MigrationImportTab";
import { MigrationSafetyTab } from "./MigrationSafetyTab";
import styles from "../ui.module.css";

const TABS: readonly MigrationTab[] = ["safety", "export", "import"];

export function MigrationPanel() {
  const t = useT();
  const baseId = useId();
  const [tab, setTab] = useState<MigrationTab>(() => takeMigrationTabRequest() ?? "safety");

  useEffect(() => {
    const requested = takeMigrationTabRequest();
    if (requested) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setTab(requested);
    }
    return onMigrationTabRequested(() => {
      const next = takeMigrationTabRequest();
      if (next) setTab(next);
    });
  }, []);

  return (
    <div className={`${styles.fileBrowser} ${styles.migrationPanel}`}>
      <div className={styles.seg} role="tablist" aria-label={t("panel.migration")}>
        {TABS.map((id) => (
          <button
            key={id}
            id={`${baseId}-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-controls={`${baseId}-panel-${id}`}
            className={`${styles.segItem} ${tab === id ? styles.segItemActive : ""}`}
            onClick={() => setTab(id)}
          >
            {t(`migration.tab.${id}`)}
          </button>
        ))}
      </div>

      <div
        id={`${baseId}-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-${tab}`}
        className={styles.migrationTabBody}
      >
        {tab === "safety" && <MigrationSafetyTab />}
        {tab === "export" && <MigrationExportTab />}
        {tab === "import" && <MigrationImportTab />}
      </div>
    </div>
  );
}
