"use client";

import { useCallback, useEffect, useState } from "react";
import { addGitAccount, fetchGitAccounts, removeGitAccount, type GitAccount } from "@/lib/api";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

/**
 * 設定の「Git アカウント」。GitHub・Gitea のアクセストークンを登録すると、プロジェクトの一覧の
 * 「リポジトリから取り込む」で自分のリポジトリを選んでクローンでき、pull・push にもそのアカウントを使う。
 * トークンは backend にだけ置き、画面には返ってこない
 */
export function GitAccountsSettings() {
  const t = useT();
  const [accounts, setAccounts] = useState<GitAccount[] | null>(null);
  const [kind, setKind] = useState<"github" | "gitea">("github");
  const [baseUrl, setBaseUrl] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    try {
      setAccounts(await fetchGitAccounts());
    } catch (e) {
      setError(e);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 開いたときに一覧を読む
    void load();
  }, [load]);

  const add = async () => {
    if (busy || !token.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await addGitAccount({ kind, ...(kind === "gitea" ? { baseUrl } : {}), token });
      setToken("");
      await load();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={styles.settingsSection}>
      <h2 className={styles.settingsHeading}>{t("settings.git.heading")}</h2>
      <p className={styles.settingsNote}>{t("settings.git.note")}</p>
      {accounts && accounts.length > 0 && (
        <ul className={styles.settingsList}>
          {accounts.map((a) => (
            <li key={a.id} className={styles.settingsRow}>
              <span className={styles.settingsRowMain}>
                <span className={styles.settingsRowName}>
                  <strong>{a.kind === "github" ? "GitHub" : "Gitea"}</strong> {a.username || t("settings.git.env_user")}
                </span>
                <span className={styles.muted}>{a.baseUrl}</span>
              </span>
              {a.source === "settings" ? (
                <button type="button" className={styles.retry} onClick={() => void removeGitAccount(a.id).then(load).catch(setError)}>
                  {t("settings.git.remove")}
                </button>
              ) : (
                <span className={styles.muted}>{t("settings.git.from_env")}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className={styles.settingsAddForm}>
        <div className={styles.settingsChoices}>
          {(["github", "gitea"] as const).map((k) => (
            <label key={k} className={styles.settingsChoice}>
              <input type="radio" name="git-account-kind" checked={kind === k} onChange={() => setKind(k)} disabled={busy} />
              {k === "github" ? "GitHub" : "Gitea"}
            </label>
          ))}
        </div>
        {kind === "gitea" && (
          <input
            className={styles.field}
            type="url"
            placeholder={t("settings.git.url_placeholder")}
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            disabled={busy}
          />
        )}
        <input
          className={styles.field}
          type="password"
          autoComplete="off"
          placeholder={t(kind === "github" ? "settings.git.token_github" : "settings.git.token_gitea")}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          disabled={busy}
        />
        <button type="button" className={styles.uploadButton} onClick={() => void add()} disabled={busy || !token.trim() || (kind === "gitea" && !baseUrl.trim())}>
          {busy ? t("settings.git.adding") : t("settings.git.add")}
        </button>
      </div>
      {error ? <ErrorNotice error={error} /> : null}
    </section>
  );
}
