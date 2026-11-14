"use client";

import { useEffect, useState } from "react";
import { fetchGitAccounts, fetchGitRepos, type GitAccount, type GitRepo } from "@/lib/api";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

/** リポジトリの名前から、プロジェクトのフォルダの名前を作る（backend が受け付ける文字だけ） */
export function dirNameFor(repoNameOrUrl: string): string {
  const last = repoNameOrUrl.replace(/\.git$/, "").split(/[/:]/).filter(Boolean).pop() ?? "project";
  return last.replace(/[^a-zA-Z0-9._-]/g, "-") || "project";
}

/**
 * 「リポジトリから取り込む」。設定で登録した Git アカウント（GitHub・Gitea）で自分のリポジトリを並べ、
 * 選んでクローンする。アカウントが無いときは URL を直接入れる（公開リポジトリ）
 */
/** 比べるための URL（末尾の .git・/、大文字小文字の違いを無視する） */
function sameRepo(a: string, b: string): boolean {
  const n = (u: string) => u.trim().toLowerCase().replace(/\/+$/, "").replace(/\.git$/, "");
  return n(a) === n(b);
}

export function GitCloneForm({
  busy,
  onClone,
  existingRemotes = [],
}: {
  busy: boolean;
  onClone: (url: string, name: string, accountId?: string) => void;
  /** もう取り込んであるプロジェクトのリモート（その行には「取り込み済み」と出す） */
  existingRemotes?: string[];
}) {
  const t = useT();
  const [accounts, setAccounts] = useState<GitAccount[] | null>(null);
  const [accountId, setAccountId] = useState<string>("");
  const [query, setQuery] = useState("");
  const [repos, setRepos] = useState<GitRepo[] | null>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let alive = true;
    void fetchGitAccounts()
      .then((list) => {
        if (!alive) return;
        setAccounts(list);
        if (list.length) setAccountId(list[0].id);
      })
      .catch((e) => alive && setError(e));
    return () => {
      alive = false;
    };
  }, []);

  // アカウント・絞り込みが変わったら読み直す（打っている間は少し待つ）
  useEffect(() => {
    if (!accountId) return;
    let alive = true;
    const id = window.setTimeout(() => {
      setRepos(null);
      setError(null);
      void fetchGitRepos(accountId, query.trim() || undefined)
        .then((r) => alive && setRepos(r))
        .catch((e) => alive && setError(e));
    }, query ? 400 : 0);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
  }, [accountId, query]);

  return (
    <div className={styles.settingsAddForm}>
      {accounts && accounts.length === 0 && <p className={styles.settingsNote}>{t("project.clone.no_accounts")}</p>}
      <label className={styles.settingsChoice}>
        {t("project.clone.account")}
        <select className={styles.field} value={accountId} onChange={(e) => setAccountId(e.target.value)} disabled={busy}>
          {(accounts ?? []).map((a) => (
            <option key={a.id} value={a.id}>
              {(a.kind === "github" ? "GitHub" : "Gitea") + " " + (a.username || a.baseUrl)}
            </option>
          ))}
          <option value="">{t("project.clone.url_only")}</option>
        </select>
      </label>
      {accountId ? (
        <>
          <input className={styles.field} type="search" placeholder={t("project.clone.search")} value={query} onChange={(e) => setQuery(e.target.value)} disabled={busy} />
          {!repos && !error && <p className={styles.muted}>{t("project.clone.loading")}</p>}
          {repos && repos.length === 0 && <p className={styles.muted}>{t("project.clone.none")}</p>}
          {repos && repos.length > 0 && (
            <ul className={`${styles.settingsList} ${styles.cloneList}`}>
              {repos.map((r) => (
                <li key={r.fullName} className={`${styles.settingsRow} ${styles.cloneRow}`}>
                  <span className={styles.settingsRowMain}>
                    <span className={styles.settingsRowName}>
                      {r.fullName}
                      {r.private && <span className={`${styles.badge} ${styles.cloneBadge}`}>{t("project.clone.private")}</span>}
                    </span>
                    {r.description && <span className={styles.muted}>{r.description}</span>}
                  </span>
                  {existingRemotes.some((u) => sameRepo(u, r.cloneUrl)) ? (
                    <span className={styles.badge}>{t("project.clone.already")}</span>
                  ) : (
                    <button type="button" className={styles.uploadButton} disabled={busy} onClick={() => onClone(r.cloneUrl, dirNameFor(r.fullName), accountId)}>
                      {busy ? t("project.clone.cloning") : t("project.clone.submit")}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <>
          <input className={styles.field} type="url" placeholder={t("project.clone.url_placeholder")} value={url} onChange={(e) => setUrl(e.target.value)} disabled={busy} />
          <button type="button" className={styles.uploadButton} disabled={busy || !/^https?:\/\//.test(url.trim())} onClick={() => onClone(url.trim(), dirNameFor(url.trim()))}>
            {busy ? t("project.clone.cloning") : t("project.clone.submit")}
          </button>
        </>
      )}
      {error ? <ErrorNotice error={error} /> : null}
    </div>
  );
}
