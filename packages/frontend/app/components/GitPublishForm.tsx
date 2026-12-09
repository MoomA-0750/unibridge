"use client";

import { useEffect, useState } from "react";
import { fetchGitAccounts, type GitAccount } from "@/lib/api";
import { fetchOperations, operationStreamPath } from "@/lib/operations";
import { streamSSE } from "@/lib/sse";
import { useT } from "../context/LocaleContext";
import type { MessageKey } from "@/lib/i18n";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

type Progress = { step: string; phase?: string; percent?: number | null; line?: string; overall?: number };
type Done = { success: boolean; code?: string; error?: string; fullName?: string; htmlUrl?: string };

/** フォルダ名などから、リポジトリ名の初期値を作る（backend の suggestRepoName と同じ） */
function suggestName(folder: string): string {
  const s = folder.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").replace(/-+$/, "");
  return (s || "unity-project").slice(0, 100);
}

const VALID_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/**
 * 「リモートを作る」。登録した Git アカウント（Gitea・GitHub）に非公開のリポジトリを作り、origin を設定して push する。
 * 公開で作る選択肢は無い（購入素材を含むため）。終わったら匿名で見えないことを確かめた旨を出す
 */
export function GitPublishForm({ projectName, onDone }: { projectName: string; onDone: () => void }) {
  const t = useT();
  const [accounts, setAccounts] = useState<GitAccount[] | null>(null);
  const [accountId, setAccountId] = useState("");
  const [name, setName] = useState(suggestName(projectName));
  const [description, setDescription] = useState("");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let alive = true;
    fetchGitAccounts()
      .then((list) => {
        if (!alive) return;
        setAccounts(list);
        setAccountId((cur) => cur || list[0]?.id || "");
      })
      .catch((e) => alive && setError(e));
    return () => {
      alive = false;
    };
  }, []);

  const consume = async (events: AsyncGenerator<{ event: string; data: string }>) => {
    setRunning(true);
    setDone(null);
    setError(null);
    try {
      for await (const evt of events) {
        const data = JSON.parse(evt.data);
        if (evt.event === "step") {
          const e = data as { step: string; overall?: number; progress?: { phase: string; percent: number | null; line: string } };
          setProgress({ step: e.step, overall: e.overall, ...(e.progress ?? {}) });
        } else if (evt.event === "done") {
          setDone(data as Done);
        }
      }
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setRunning(false);
    }
  };

  // ページを更新しても、走っている「リモートを作る」の続きを出す
  useEffect(() => {
    let alive = true;
    void (async () => {
      // 画面を離れた・更新したあとも、走っている続きと、終わって間もない結果（backend は 1 時間控える）を出す
      const ops = await fetchOperations("git").catch(() => []);
      const op = ops.find((o) => o.label.startsWith("publish "));
      if (!alive || !op) return;
      if (op.finishedAt === null) {
        await consume(streamSSE(operationStreamPath(op.id), { method: "GET" }));
      } else if (op.done) {
        setDone(op.done as Done);
      }
    })();
    return () => {
      alive = false;
    };
    // 開いたときに1回だけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const nameOk = VALID_NAME.test(name) && !name.endsWith(".git");

  const start = () => {
    setProgress({ step: "create" });
    void consume(streamSSE("/api/git/publish", { method: "POST", body: { accountId, name, description: description.trim() || undefined } }));
  };

  if (accounts && accounts.length === 0) {
    return (
      <div className={styles.gitInit}>
        <p className={styles.muted}>{t("git.publish.no_account")}</p>
      </div>
    );
  }

  const stepText = progress
    ? progress.step === "push" && progress.percent != null
      ? t("git.publish.step.push_pct", { phase: progress.phase ?? "", percent: progress.percent })
      : t(`git.publish.step.${progress.step}` as MessageKey)
    : "";

  return (
    <div className={styles.gitInit}>
      <strong>{t("git.publish.title")}</strong>
      {!done?.success && <p className={styles.muted}>{t("git.publish.note")}</p>}
      {!done?.success && (<>
      <label style={{ display: "grid", gap: 4 }}>
        {t("git.publish.account")}
        <select className={styles.field} value={accountId} onChange={(e) => setAccountId(e.target.value)} disabled={running}>
          {(accounts ?? []).map((a) => (
            <option key={a.id} value={a.id}>
              {(a.kind === "github" ? "GitHub" : "Gitea") + " " + (a.username || a.baseUrl)}
            </option>
          ))}
        </select>
      </label>
      <label style={{ display: "grid", gap: 4 }}>
        {t("git.publish.name")}
        <input className={styles.field} type="text" value={name} onChange={(e) => setName(e.target.value)} disabled={running} spellCheck={false} />
      </label>
      {!nameOk && name !== "" && <p className={styles.settingsWarn}>{t("git.publish.name_invalid")}</p>}
      <label style={{ display: "grid", gap: 4 }}>
        {t("git.publish.description")}
        <input className={styles.field} type="text" value={description} onChange={(e) => setDescription(e.target.value)} disabled={running} maxLength={300} />
      </label>
      <button type="button" className={styles.uploadButton} onClick={start} disabled={running || !accountId || !nameOk}>
        {running ? t("git.publish.running") : t("git.publish.submit")}
      </button>
      </>)}
      {running && progress && (
        <div role="status">
          <p className={styles.muted}>
            {stepText}
            {progress.line ? <code> {progress.line}</code> : null}
          </p>
          {progress.overall != null && (
            <span className={styles.browserDownloadProgress} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(progress.overall * 100)}>
              <span style={{ width: `${Math.floor(progress.overall * 100)}%` }} />
            </span>
          )}
        </div>
      )}
      {done?.success && (
        <p className={styles.muted} role="status">
          {t("git.publish.done", { name: done.fullName ?? "" })}
          {done.htmlUrl ? <code> {done.htmlUrl}</code> : null}
        </p>
      )}
      {done && !done.success && (
        <p className={styles.settingsWarn} role="alert">
          {t(`git.publish.error.${done.code ?? "push_failed"}` as MessageKey)}
          {done.error ? <code> {done.error}</code> : null}
        </p>
      )}
      {error ? <ErrorNotice error={error} /> : null}
    </div>
  );
}
