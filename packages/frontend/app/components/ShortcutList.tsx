"use client";

import { SHORTCUTS } from "@/lib/shortcuts";
import type { MessageKey } from "@/lib/i18n";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

/** キーボードショートカットの一覧（Help のメニューから開く） */
export function ShortcutList({ onClose }: { onClose: () => void }) {
  const t = useT();
  const groups = [
    { where: "anywhere", title: t("shortcut.list.anywhere") },
    { where: "objects", title: t("shortcut.list.objects") },
    { where: "scene", title: t("shortcut.list.scene") },
  ] as const;
  return (
    <div className={styles.modalOverlay} onClick={onClose}>
      <div className={styles.modal} role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h2 className={styles.modalTitle}>{t("shortcut.list.title")}</h2>
        <div className={styles.shortcutList}>
          {groups.map((g) => (
            <section key={g.where}>
              <h3 className={styles.shortcutGroup}>{g.title}</h3>
              <dl className={styles.shortcutTable}>
                {SHORTCUTS.filter((s) => s.where === g.where).map((s) => (
                  <div key={s.id} className={styles.shortcutRow}>
                    <dt>{t(`shortcut.name.${s.id}` as MessageKey)}</dt>
                    <dd>
                      <kbd>{s.keys}</kbd>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
          <p className={styles.muted}>{t("shortcut.list.note")}</p>
        </div>
        <div className={styles.modalActions}>
          <button type="button" className={styles.button} autoFocus onClick={onClose}>
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
