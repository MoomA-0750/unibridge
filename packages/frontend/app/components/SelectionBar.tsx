"use client";

import type { MultiSelect } from "@/lib/multi-select";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

/**
 * 複数選んでいる間（とスマホの「選ぶ」状態の間）、一覧の上に出す帯。
 * 件数・すべて選択・やめる（選択を外す）。選んだものへの操作は右クリック・長押しのメニューから
 */
export function SelectionBar({ ms, total }: { ms: MultiSelect; total: number }) {
  const t = useT();
  if (ms.selected.length < 2 && !ms.picking) return null;
  return (
    <div className={styles.selectionBar} role="toolbar" aria-label={t("select.bar")}>
      <span className={styles.selectionCount}>{t("select.count", { count: ms.selected.length })}</span>
      <button
        type="button"
        className={styles.inspectorMinorButton}
        disabled={ms.selected.length >= total}
        onClick={ms.selectAll}
      >
        {t("select.all")}
      </button>
      <button type="button" className={styles.inspectorMinorButton} onClick={ms.clear}>
        {t("select.done")}
      </button>
    </div>
  );
}
