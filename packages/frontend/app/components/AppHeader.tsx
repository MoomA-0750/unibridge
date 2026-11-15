"use client";

import { UnityStatus } from "./UnityStatus";
import styles from "../ui.module.css";

/**
 * 管理画面（`/`）とUnity画面（`/project/[id]`）で共通のヘッダ。
 *
 * `children` に画面ごとの中身（選択中のプロジェクト名、一覧へ戻るリンク等）を入れる。
 * 常駐Unityの状態は右端に固定で出す。
 */
export function AppHeader({
  children,
  leading,
  center,
  currentName,
}: {
  /** 左に出している今のプロジェクトの名前。右端の Unity の状態では同じ名前を繰り返さない */
  currentName?: string;
  children?: React.ReactNode;
  /** 左端（編集画面のメニューのボタン） */
  leading?: React.ReactNode;
  /** 真ん中（編集画面の Play・Pause・Step。Unity と同じ位置） */
  center?: React.ReactNode;
}) {
  return (
    <header className={styles.header}>
      {leading}
      {children}
      <span className={styles.headerSpacer} />
      {center && <div className={styles.headerCenter}>{center}</div>}
      <UnityStatus currentName={currentName} />
    </header>
  );
}
