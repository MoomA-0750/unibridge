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
        <TokenHelp kind={kind} baseUrl={baseUrl} />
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

/** 打った Gitea の URL（http(s)://ホスト[:ポート][/下の階層]）。正しくなければ null */
function giteaBase(url: string): string | null {
  try {
    const u = new URL(url.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/**
 * トークンの作り方の案内と、作る画面へのリンク。★どの権限を付ければよいか分からない、作る画面へ
 * すぐ行きたいと言われた（2026-11-15）。Gitea は URL を打つと、その Gitea の作る画面へのリンクを出す
 */
function TokenHelp({ kind, baseUrl }: { kind: "github" | "gitea"; baseUrl: string }) {
  const t = useT();
  if (kind === "github") {
    return (
      <div className={styles.settingsNote}>
        <p>{t("settings.git.help_github")}</p>
        <p className={styles.settingsLinks}>
          <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">
            {t("settings.git.link_github_fine")}
          </a>
          <a href="https://github.com/settings/tokens/new?scopes=repo&description=unibridge" target="_blank" rel="noreferrer">
            {t("settings.git.link_github_classic")}
          </a>
        </p>
      </div>
    );
  }
  const base = giteaBase(baseUrl);
  return (
    <div className={styles.settingsNote}>
      <p>{t("settings.git.help_gitea")}</p>
      {base ? (
        <p className={styles.settingsLinks}>
          <a href={`${base}/user/settings/applications`} target="_blank" rel="noreferrer">
            {t("settings.git.link_gitea")}
          </a>
        </p>
      ) : (
        <p className={styles.muted}>{t("settings.git.link_gitea_wait")}</p>
      )}
    </div>
  );
}
