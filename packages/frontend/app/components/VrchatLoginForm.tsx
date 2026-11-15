"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  cancelVrchatLogin,
  fetchVrchatLogin,
  sendVrchatLoginCode,
  startVrchatLogin,
  type VrchatLoginProgress,
} from "@/lib/api";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// VRChatへのログイン（アップロードの下調べが not_logged_in で止まったときに出す）
//
// SDK Control Panel のログインと同じ手順（パスワード → 必要なら2FAのコード）を
// この画面で行う。成功したら下調べをやり直す（onLoggedIn）。
//
// パスワードは送ったらすぐ入力欄から消す。画面の状態にも残さない。
// ---------------------------------------------------------------------------

type Phase = "form" | "running" | "done";

export function VrchatLoginForm({ onLoggedIn }: { onLoggedIn?: () => void }) {
  const t = useT();
  const [phase, setPhase] = useState<Phase>("form");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [progress, setProgress] = useState<VrchatLoginProgress | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [sendingCode, setSendingCode] = useState(false);
  const codeFormRef = useRef<HTMLFormElement>(null);
  const onLoggedInRef = useRef(onLoggedIn);
  useEffect(() => {
    onLoggedInRef.current = onLoggedIn;
  });

  // ★開いた時点でログインが走っていれば、その続きから出す（2段階認証のコードを待っているならコードの欄）。
  //   常に最初の入力欄から始めていたので、コードを待つ間に更新すると欄が消え、ログインは裏で最大11分
  //   コードを待ってキューを塞いだまま、もう一度ログインしようとしても断られた
  useEffect(() => {
    let alive = true;
    void fetchVrchatLogin()
      .then((p) => {
        if (!alive) return;
        if (p.jobState === "active" || p.jobState === "waiting" || p.jobState === "delayed") {
          setProgress(p);
          setPhase("running");
        }
      })
      .catch(() => {
        // 読めなければ、いつもどおり入力欄から
      });
    return () => {
      alive = false;
    };
  }, []);

  // 走っている間だけ、進み具合を1秒ごとに見に行く
  useEffect(() => {
    if (phase !== "running") return;
    // ★setInterval だと応えが遅いときに問い合わせが重なり、「終わった」を2回受けてログインの後の
    //   処理が2回走りえた。前の回が終わってから1秒待って次を見る（2026-11-15）
    let stopped = false;
    let timer: number | undefined;
    const tick = async () => {
      try {
        const p = await fetchVrchatLogin();
        if (stopped) return;
        setProgress(p);
        if (p.jobState === "completed" || p.jobState === "failed" || p.jobState === null) {
          stopped = true;
          setPhase("done");
          if (p.result?.ok) onLoggedInRef.current?.();
          return;
        }
      } catch (e) {
        if (!stopped) setError(e);
      }
      if (!stopped) timer = window.setTimeout(() => void tick(), 1000);
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [phase]);

  const submit = useCallback(async () => {
    setError(null);
    setProgress(null);
    try {
      await startVrchatLogin(username.trim(), password);
      setPassword("");
      setPhase("running");
    } catch (e) {
      setError(e);
    }
  }, [username, password]);

  const submitCode = useCallback(async () => {
    setError(null);
    setSendingCode(true);
    try {
      await sendVrchatLoginCode(code.trim());
      setCode("");
    } catch (e) {
      setError(e);
    } finally {
      setSendingCode(false);
    }
  }, [code]);

  const cancel = useCallback(async () => {
    try {
      await cancelVrchatLogin();
    } catch (e) {
      setError(e);
    }
  }, []);

  const status = progress?.status ?? null;
  const result = progress?.result ?? null;
  const needsCode = phase === "running" && status?.state === "needs_code";

  useEffect(() => {
    if (needsCode) codeFormRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [needsCode]);

  return (
    <div className={styles.loginBox}>
      <span className={styles.uploadResultTitle}>{t("login.title")}</span>

      {phase === "form" && (
        <form
          className={styles.loginForm}
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <label className={styles.uploadField}>
            {t("login.username")}
            <input className={styles.field}
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </label>
          <label className={styles.uploadField}>
            {t("login.password")}
            <input className={styles.field}
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <span className={styles.muted}>{t("login.note")}</span>
          <div>
            <button
              type="submit"
              className={styles.retry}
              disabled={!username.trim() || !password}
            >
              {t("login.submit")}
            </button>
          </div>
        </form>
      )}

      {needsCode && status && (
        <form
          ref={codeFormRef}
          className={styles.loginForm}
          onSubmit={(e) => {
            e.preventDefault();
            void submitCode();
          }}
        >
          <label className={styles.uploadField}>
            {status.codeType === "email" ? t("login.code_email") : t("login.code_totp")}
            <input className={styles.field}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          {status.invalidCode && (
            <span className={styles.errorDetail}>{t("login.code_invalid")}</span>
          )}
          <div className={styles.loginActions}>
            <button
              type="submit"
              className={styles.retry}
              disabled={sendingCode || code.trim().length < 4}
            >
              {t("login.code_submit")}
            </button>
            <button type="button" className={styles.retry} onClick={() => void cancel()}>
              {t("login.cancel")}
            </button>
          </div>
        </form>
      )}

      {phase === "running" && status?.state !== "needs_code" && (
        <div className={styles.loginActions}>
          <span className={styles.muted}>
            {status?.state === "checking_code" ? t("login.checking_code") : t("login.logging_in")}
          </span>
          <button type="button" className={styles.retry} onClick={() => void cancel()}>
            {t("login.cancel")}
          </button>
        </div>
      )}

      {phase === "done" && result?.ok && (
        <span className={styles.muted}>
          {t("login.done", { name: result.userDisplayName })}
        </span>
      )}

      {phase === "done" && !result?.ok && (
        <>
          <span className={styles.errorDetail}>
            {result?.errorCode === "login_cancelled"
              ? t("login.cancelled")
              : t("login.failed", { detail: result?.error ?? "" })}
          </span>
          <div>
            <button type="button" className={styles.retry} onClick={() => setPhase("form")}>
              {t("login.retry")}
            </button>
          </div>
        </>
      )}

      {error !== null && <ErrorNotice error={error} />}
    </div>
  );
}
