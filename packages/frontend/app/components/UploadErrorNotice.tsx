"use client";

import { useEffect, useRef } from "react";
import type { UploadFailure } from "../context/UploadContext";
import { useT } from "../context/LocaleContext";
import { hasKey } from "@/lib/i18n";
import { VrchatLoginForm } from "./VrchatLoginForm";
import { ValidationIssueList } from "./ValidationIssueList";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// アップロードの失敗表示（errorCodeごとの出し分け）
//
// errorCodeの一覧は dev/done/phase3-vrchat-upload-impl/tasks.md にある。
// Unity側が返す `error` は日本語でそのまま出せるので、ここでは
// **「それでユーザーは何をすればいいのか」**だけを足す。
//
// 特に `not_logged_in` は導線が要る。SDKの資格情報はプロジェクトごとなので、
// 新しいプロジェクトでは必ずここで止まる。その場でログインできる欄を出す。
// ---------------------------------------------------------------------------

/**
 * 下調べからやり直せば直る見込みのあるコード。
 *
 * **案内の文面は辞書（`upload.err.<code>`）に置いた**（S9）。ここに残すのは
 * 「やり直せるか」という*振る舞い*だけで、文言ではない。
 */
const REPREPARABLE = new Set<string>([
  "agreement_failed",
  "ambiguous_target",
  "blueprint_mismatch",
  "build_failed",
  "validation_failed",
  "builder_unavailable",
  "missing_name",
  "missing_thumbnail",
  "no_descriptor",
  "no_pipeline_manager",
  "no_target",
  "not_agreed",
  "not_logged_in",
  "overwrite_not_allowed",
  "remote_not_found",
  "scene_not_found",
  "scene_unsaved",
  "timeout",
  "upload_failed"
]);

export function UploadErrorNotice({
  failure,
  onReprepare,
}: {
  failure: UploadFailure;
  onReprepare?: () => void;
}) {
  const t = useT();
  const { phase, result, reason } = failure;
  const boxRef = useRef<HTMLDivElement>(null);

  // 失敗はパネルの一番下に出るので、ボタンの所からは見えないことが多い。
  // ボタンが元に戻っただけに見えて「何も起きなかった」と受け取られた（2026-10-05）
  useEffect(() => {
    boxRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [failure]);
  const hintKey = result ? `upload.err.${result.errorCode}` : null;

  const title =
    phase === "prepare"
      ? t("upload.err.title_prepare")
      : t("upload.err.title_execute");

  // ★ログインしていないのは失敗ではなく、最初に1回通る手順。赤い「失敗しました」で出さない
  if (result?.errorCode === "not_logged_in") {
    return (
      <div ref={boxRef} className={styles.uploadLogin}>
        <span>{t("upload.login_help")}</span>
        <VrchatLoginForm onLoggedIn={onReprepare} />
      </div>
    );
  }

  return (
    <div ref={boxRef} className={styles.error} role="alert">
      <span className={styles.errorTitle}>
        {title}
        {result?.errorCode
          ? t("upload.err.code_suffix", { code: result.errorCode })
          : ""}
      </span>
      <span className={styles.errorDetail}>{result?.error || reason}</span>

      {/*
        SDKが例外に載せない理由（バリデーションの内訳）。backendがUnityのログから
        拾ったもので、`error` より具体的なのでエラー本文の直後に出す。
        ログ欄にも同じ行が流れるが、そこは数十行あるので見落とす
      */}
      {result?.validationIssues && result.validationIssues.length > 0 ? (
        <ValidationIssueList result={result} onFixed={onReprepare} />
      ) : result?.logIssues && result.logIssues.length > 0 && (
        <ul className={styles.errorList}>
          {result.logIssues.map((issue, i) => (
            <li key={i}>{issue}</li>
          ))}
        </ul>
      )}

      <span className={styles.errorDetail}>
        {result
          ? hintKey && hasKey(hintKey)
            ? t(hintKey)
            : t("upload.err.fallback")
          : t("upload.err.no_result")}
      </span>

      {result?.errorCode === "ambiguous_target" && result.candidates.length > 0 && (
        <span className={styles.errorDetail}>
          {t("upload.err.candidates", { names: result.candidates.join(" / ") })}
        </span>
      )}

      {result?.errorCode === "not_owner" && result.remote.authorName && (
        <span className={styles.errorDetail}>
          {t("upload.err.author", { name: result.remote.authorName })}
        </span>
      )}

      {result?.errorCode === "not_logged_in" && (
        <VrchatLoginForm onLoggedIn={onReprepare} />
      )}

      {onReprepare && (!result || REPREPARABLE.has(result.errorCode)) && (
        <button type="button" className={styles.retry} onClick={onReprepare}>
          {t("upload.err.reprepare")}
        </button>
      )}
    </div>
  );
}
