"use client";

import { ApiError } from "@/lib/api";
import styles from "../ui.module.css";

/**
 * APIエラーを内容つきで表示する。
 *
 * Phase 1の受け入れ条件:
 *   IF backendのAPIがエラーを返した場合、
 *   THEN THE UI SHALL エラーの内容をユーザーに表示する（サイレントに握り潰さない）
 *
 * Phase 0で `/api/vpm/status` が内部エラーを握り潰して「更新0件」という
 * 嘘の値を返していたため、エラーは必ず見える形で出す。
 */
export function ErrorNotice({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry?: () => void;
}) {
  const isApi = error instanceof ApiError;
  const title = isApi
    ? error.status > 0
      ? `APIエラー (HTTP ${error.status})`
      : "backendに接続できません"
    : "予期しないエラー";
  const detail =
    error instanceof Error ? error.message : String(error);

  return (
    <div className={styles.error} role="alert">
      <span className={styles.errorTitle}>{title}</span>
      <span className={styles.errorDetail}>{detail}</span>
      {onRetry && (
        <button type="button" className={styles.retry} onClick={onRetry}>
          再試行
        </button>
      )}
    </div>
  );
}
