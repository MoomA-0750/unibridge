"use client";

import { useEffect, useState } from "react";
import { fetchGitAccounts, fetchGitRepoKinds, fetchGitRepos, type GitAccount, type GitRepo, type GitRepoKind } from "@/lib/api";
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
  /** リポジトリの中身から見た種類（読み終わったものから入る） */
  const [kinds, setKinds] = useState<Record<string, GitRepoKind>>({});
  const [kindFilter, setKindFilter] = useState<"all" | "avatar" | "world" | "unity">("all");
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

  // 並んだリポジトリの中身を見て、アバター・ワールドのプロジェクトかを調べる（1件ずつ API を聞くので、
  // 一覧を出してから後で埋める）
  useEffect(() => {
    if (!accountId || !repos?.length) return;
    let alive = true;
    const todo = repos.filter((r) => !kinds[r.fullName]);
    if (!todo.length) return;
    void (async () => {
      for (let i = 0; i < todo.length && alive; i += 12) {
        try {
          const got = await fetchGitRepoKinds(accountId, todo.slice(i, i + 12));
          if (alive) setKinds((k) => ({ ...k, ...got }));
        } catch {
          // 種類が分からなくても取り込みはできる。印を出さないだけ
          return;
        }
      }
    })();
    return () => {
      alive = false;
    };
    // kinds は読み終わったものを足すだけなので、変わっても読み直さない
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, repos]);

  const shown = (repos ?? []).filter((r) => {
    if (kindFilter === "all") return true;
    const k = kinds[r.fullName]?.kind;
    if (kindFilter === "unity") return k === "avatar" || k === "world" || k === "unity";
    return k === kindFilter;
  });

  const kindBadge = (r: GitRepo) => {
    const k = kinds[r.fullName];
    if (!k || k.kind === "unknown") return null;
    const title = k.unityVersion ? `Unity ${k.unityVersion}` : undefined;
    return (
      <span className={`${styles.badge} ${styles.cloneBadge} ${k.kind === "other" ? styles.cloneBadgeMuted : ""}`} title={title}>
        {t(`project.clone.kind.${k.kind}`)}
      </span>
    );
  };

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
          <div className={styles.settingsChoices} role="radiogroup" aria-label={t("project.clone.kind_filter")}>
            {(["all", "avatar", "world", "unity"] as const).map((k) => (
              <label key={k} className={styles.settingsChoice}>
                <input type="radio" name="clone-kind-filter" checked={kindFilter === k} onChange={() => setKindFilter(k)} />
                {t(`project.clone.filter.${k}`)}
              </label>
            ))}
          </div>
          {!repos && !error && <p className={styles.muted}>{t("project.clone.loading")}</p>}
          {repos && repos.length === 0 && <p className={styles.muted}>{t("project.clone.none")}</p>}
          {repos && repos.length > 0 && shown.length === 0 && <p className={styles.muted}>{t("project.clone.none_of_kind")}</p>}
          {shown.length > 0 && (
            <ul className={`${styles.settingsList} ${styles.cloneList}`}>
              {shown.map((r) => (
                <li key={r.fullName} className={`${styles.settingsRow} ${styles.cloneRow}`}>
                  <span className={styles.settingsRowMain}>
                    <span className={styles.settingsRowName}>
                      {r.fullName}
                      {kindBadge(r)}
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
