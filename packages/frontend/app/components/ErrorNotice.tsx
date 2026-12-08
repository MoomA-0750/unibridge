"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api";
import { ASSETS_CHANGED_EVENT } from "@/lib/assets-changed";
import { isTransientError, onReconnectSignal } from "@/lib/connection";
import { latestUnityStatus, useUnityStatusFeed } from "@/lib/unity-status-feed";

import { parseCodedText, UiError } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n";
import type { UnityActivity } from "@/lib/types";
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
  onDismiss,
}: {
  error: unknown;
  onRetry?: () => void;
  /** 閉じるボタンを出す（押したら呼ぶ）。無ければ出さない */
  onDismiss?: () => void;
}) {
  if (error instanceof ApiError && error.code === "editor_window_unity_busy") {
    return <UnityBusyNotice activity={String(error.params?.activity ?? "other") as UnityActivity} onRetry={onRetry} />;
  }
  if (isTransientError(error)) return <ReconnectNotice error={error} onRetry={onRetry} />;
  if (isCompileError(error)) {
    return <CompileErrorNotice error={error} onRetry={onRetry} onDismiss={onDismiss} />;
  }
  return <ErrorBox error={error} onRetry={onRetry} onDismiss={onDismiss} />;
}

/** つながらないまま、この時間を過ぎたら今までどおりのエラーとして出す（やり直しは続ける） */
const ESCALATE_AFTER_MS = 45_000;
/** 自分でやり直す間隔（だんだん空ける） */
const RECONNECT_DELAYS_MS = [1500, 3000, 6000, 10000, 15000];

/**
 * 一時的につながらないときの表示。
 *
 * ★赤い「backend に接続できません」をやめた。スマホでアプリから離れて戻った直後や、読み込み直した直後、
 *   backend・Unity の入れ替えの間に出て、つながり直しても残っていた（本人の指摘）。控えめに「つながるのを
 *   待っています」と出し、表に戻った・回線が戻った・backend が応えた・一定の間隔、のどれかで自分で
 *   読み直す。45秒つながらなければ、本当に止まっているとみてエラーとして出す
 */
function ReconnectNotice({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useLocale();
  const [since] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const attempt = useRef(0);
  const lastRetry = useRef(0);
  const retryRef = useRef(onRetry);
  useEffect(() => {
    retryRef.current = onRetry;
  });

  const retry = () => {
    // 合図が重なって何度も読み直さない
    if (Date.now() - lastRetry.current < 1000) return;
    lastRetry.current = Date.now();
    retryRef.current?.();
  };

  useEffect(() => {
    if (!onRetry) return;
    const off = onReconnectSignal(retry);
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const delay = RECONNECT_DELAYS_MS[Math.min(attempt.current, RECONNECT_DELAYS_MS.length - 1)];
      attempt.current += 1;
      timer = setTimeout(() => {
        if (document.visibilityState === "visible") retry();
        setNow(Date.now());
        tick();
      }, delay);
    };
    tick();
    return () => {
      off();
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!onRetry]);

  // backend が応え始めたら、すぐ読み直す
  useUnityStatusFeed(
    (st) => {
      if (st) retry();
    },
    { enabled: !!onRetry },
  );

  if (now - since >= ESCALATE_AFTER_MS) return <ErrorBox error={error} onRetry={onRetry} />;
  return (
    <p className={styles.busyNotice} role="status">
      {t("error.reconnecting")}
      {onRetry && (
        <>
          {" "}
          <button type="button" className={styles.linkInline} onClick={() => retryRef.current?.()}>
            {t("common.retry")}
          </button>
        </>
      )}
    </p>
  );
}

/**
 * Unity がアップロード・取り込みなどで手が離せない間の表示。
 *
 * ★エラーにしない。アップロードを押せばこうなるのは仕様どおりで、赤い「API error (HTTP 400)」は
 *   普通の作業の途中に出る表示として違和感があった（本人の指摘）。何で忙しいかを書き、
 *   終わったら（状態から用事が消えたら）自分でやり直す
 */
function UnityBusyNotice({ activity, onRetry }: { activity: UnityActivity; onRetry?: () => void }) {
  const { t } = useLocale();
  // ★この知らせが出た後に取った状態だけを見る。購読した瞬間に届く直前の状態は、忙しくなる前の
  //   「空いている」のことがあり、開き直す→断られる→また開き直すを 0.1 秒ごとに繰り返していた
  const [stale] = useState(() => latestUnityStatus());
  useUnityStatusFeed((st) => {
    if (st && st !== stale && !st.activity) onRetry?.();
  }, { enabled: !!onRetry });
  const key = `unity.busy_notice.${activity}` as MessageKey;
  return (
    <p className={styles.busyNotice} role="status">
      {t(key)}
    </p>
  );
}

/** コンパイルエラーで Unity が起きない失敗か（要求の失敗と、ジョブの失敗の `ub:` の形の両方） */
function isCompileError(error: unknown): boolean {
  if (error instanceof ApiError) return error.code === "unity_compile_error";
  return error instanceof Error && parseCodedText(error.message)?.code === "unity_compile_error";
}

/**
 * コンパイルエラーで Unity が起きないときの箱。★原因のスクリプトを消したあとも「再試行」を押すまで
 *   残っていた。アセットが変わった・ほかの操作で Unity が起きた、のどちらかで自分でやり直す。
 *   やり直す口の無い箱（Scene の撮影の失敗など）は消す（まだ直っていなければ、次の操作がまた出す）
 */
function CompileErrorNotice({ error, onRetry, onDismiss }: { error: unknown; onRetry?: () => void; onDismiss?: () => void }) {
  /** 消した失敗（次の失敗が来たら、また出す） */
  const [resolved, setResolved] = useState<unknown>(null);
  const retryRef = useRef<() => void>(() => {});
  useEffect(() => {
    retryRef.current = onRetry ?? (() => setResolved(() => error));
  });
  useEffect(() => {
    const retry = () => retryRef.current();
    window.addEventListener(ASSETS_CHANGED_EVENT, retry);
    return () => window.removeEventListener(ASSETS_CHANGED_EVENT, retry);
  }, []);
  // 「起きていない → 起きた」の変わり目だけ（起きたままを見るたびにやり直すと繰り返す）
  const wasState = useRef(latestUnityStatus()?.state ?? "running");
  useUnityStatusFeed((st) => {
    if (!st) return;
    if (st.state === "running" && wasState.current !== "running") retryRef.current();
    wasState.current = st.state;
  });
  if (resolved === error) return null;
  return <ErrorBox error={error} onRetry={onRetry} onDismiss={onDismiss} />;
}

function ErrorBox({ error, onRetry, onDismiss }: { error: unknown; onRetry?: () => void; onDismiss?: () => void }) {
  const { t, tCode, tReason } = useLocale();
  const isApi = error instanceof ApiError;
  // ★`UiError` は**アプリが自分で書いた文面**（「先に保存してください」等）なので、
  //   「予期しないエラー」と名乗らせない（F38-12）。押した本人に向けて
  //   用意してある案内が、想定外の事故として出ていた
  const title = isApi
    ? error.status > 0
      ? t("error.title.api", { status: error.status })
      : t("error.title.offline")
    : error instanceof UiError || (error instanceof Error && parseCodedText(error.message))
      // ジョブの失敗は理由の分かった `ub:` の形の文字列で来る。「予期しない」と名乗らせない
      ? t("error.title.known")
      : t("error.title.unexpected");

  const translated =
    error instanceof UiError
      ? t(error.key, error.params)
      : isApi && error.code
        ? tCode(error.code, error.params)
        : null;
  const body =
    translated ?? tReason(error instanceof Error ? error.message : String(error));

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
      {onDismiss && (
        <button type="button" className={styles.retry} onClick={onDismiss}>
          {t("common.close")}
        </button>
      )}
    </div>
  );
}
