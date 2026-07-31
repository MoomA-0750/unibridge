"use client";

import { UnityStatus } from "./UnityStatus";
import styles from "../ui.module.css";

/**
 * 管理画面（`/`）とUnity画面（`/project/[id]`）で共通のヘッダ。
 *
 * `children` に画面ごとの中身（選択中のプロジェクト名、一覧へ戻るリンク等）を入れる。
 * 常駐Unityの状態は右端に固定で出す。
 */
export function AppHeader({ children }: { children?: React.ReactNode }) {
  return (
    <header className={styles.header}>
      <span className={styles.brand}>unibridge</span>
      {children}
      <span className={styles.headerSpacer} />
      <UnityStatus />
    </header>
  );
}
