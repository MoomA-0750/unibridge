"use client";

import { ApiError } from "@/lib/api";
import { UiError } from "@/lib/i18n";
import { useLocale } from "../context/LocaleContext";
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
 *
 * **backendの文面をここで訳す。** backendは `{ error, code, params }` を返し、
 * `code` が辞書にあればそれを、無ければ `error`（英語）をそのまま出す
 * （S9・`dev/done/i18n/context.md` 5章）。訳せないコードが来ても
 * **画面が空にならない**ことがこの作りの狙い。
 */
export function ErrorNotice({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry?: () => void;
}) {
  const { t, tCode } = useLocale();
  const isApi = error instanceof ApiError;
  // ★`UiError` は**アプリが自分で書いた文面**（「先に保存してください」等）なので、
  //   「予期しないエラー」と名乗らせない（F38-12）。押した本人に向けて
  //   用意してある案内が、想定外の事故として出ていた
  const title = isApi
    ? error.status > 0
      ? t("error.title.api", { status: error.status })
      : t("error.title.offline")
    : error instanceof UiError
      ? t("error.title.known")
      : t("error.title.unexpected");

  const translated =
    error instanceof UiError
      ? t(error.key, error.params)
      : isApi && error.code
        ? tCode(error.code, error.params)
        : null;
  const body =
    translated ?? (error instanceof Error ? error.message : String(error));

  // backendが理由を言っていない時だけ、ステータスからの補足が入っている
  const hint = isApi && error.hintCode ? tCode(error.hintCode) : null;
  const detail = hint ? t("error.with_hint", { message: body, hint }) : body;

  return (
    <div className={styles.error} role="alert">
      <span className={styles.errorTitle}>{title}</span>
      <span className={styles.errorDetail}>{detail}</span>
      {onRetry && (
        <button type="button" className={styles.retry} onClick={onRetry}>
          {t("common.retry")}
        </button>
      )}
    </div>
  );
}
