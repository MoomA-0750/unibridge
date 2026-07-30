import type { ReactNode } from "react";
import styles from "../ui.module.css";

/**
 * パネルの外枠。
 *
 * Phase 1ではCSS Gridで並べるだけの最小構成。
 * タイリングライブラリ導入時は、このコンポーネントを各パネルの中身として
 * ライブラリのパネル領域に載せ替える想定なので、レイアウトに関する責務は
 * 内側に持たせていない。
 */
export function Panel({
  title,
  actions,
  disabled = false,
  disabledNote,
  children,
}: {
  title: string;
  actions?: ReactNode;
  /** プロジェクト未選択などで操作できない状態か */
  disabled?: boolean;
  /** 操作できない理由 */
  disabledNote?: string;
  children?: ReactNode;
}) {
  return (
    <section
      className={`${styles.panel} ${disabled ? styles.panelDisabled : ""}`}
      aria-disabled={disabled || undefined}
    >
      <header className={styles.panelHeader}>
        <span>{title}</span>
        {actions}
      </header>
      <div className={styles.panelBody}>
        {disabled ? (
          <p className={styles.disabledNote}>{disabledNote}</p>
        ) : (
          children
        )}
      </div>
    </section>
  );
}
