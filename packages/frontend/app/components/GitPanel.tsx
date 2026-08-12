"use client";

import { useCallback, useEffect, useState } from "react";
import {
  commitFiles,
  fetchGitBranches,
  fetchGitStatus,
  pullGit,
  pushGit,
  stageFiles,
} from "@/lib/api";
import type { GitBranch, GitChangedFile } from "@/lib/types";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

const STATUS_LABEL: Record<GitChangedFile["status"], string> = {
  modified: "変更",
  added: "追加",
  deleted: "削除",
  renamed: "リネーム",
  untracked: "未追跡",
  staged: "ステージ済み",
  conflict: "コンフリクト",
  other: "その他",
};

export function GitPanel() {
  const [branch, setBranch] = useState<string | null>(null);
  // null = まだ読み込んでいない
  const [isRepo, setIsRepo] = useState<boolean | null>(null);
  const [remotes, setRemotes] = useState<{ name: string; url: string }[]>([]);
  const [files, setFiles] = useState<GitChangedFile[]>([]);
  const [branches, setBranches] = useState<GitBranch[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<"commit" | "push" | "pull" | null>(null);
  const [lastOutput, setLastOutput] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [status, branchesRes] = await Promise.all([
        fetchGitStatus(),
        fetchGitBranches(),
      ]);
      // 古いbackendは isRepo を返さない。その場合は今までどおり読めたもの勝ち
      setIsRepo(status.isRepo ?? true);
      setBranch(status.branch);
      setRemotes(status.remotes);
      setFiles(status.files);
      setBranches(branchesRes.branches);
      setSelected((prev) => {
        const paths = new Set(status.files.map((f) => f.path));
        return new Set([...prev].filter((p) => paths.has(p)));
      });
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => {
    // マウント時のデータ取得。eslint-config-nextの`set-state-in-effect`は
    // 標準的なfetch-on-mountパターンも一律で検知するため無効化する
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const toggle = (path: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const commit = async () => {
    if (selected.size === 0 || !message.trim()) return;
    setBusy("commit");
    setError(null);
    setLastOutput(null);
    try {
      await stageFiles([...selected]);
      const res = await commitFiles(message.trim(), [...selected]);
      setLastOutput(`コミットしました: ${res.hash}`);
      setMessage("");
      setSelected(new Set());
      await load();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const push = async () => {
    setBusy("push");
    setError(null);
    setLastOutput(null);
    try {
      const res = await pushGit();
      setLastOutput(res.output);
      await load();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const pull = async () => {
    setBusy("pull");
    setError(null);
    setLastOutput(null);
    try {
      const res = await pullGit();
      setLastOutput(res.output);
      await load();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={styles.fileBrowser}>
      <div className={styles.fileBrowserToolbar}>
        <span className={styles.muted}>
          {isRepo === false ? "Gitリポジトリではありません" : branch ? `ブランチ: ${branch}` : ""}
          {remotes.length > 0 && ` / リモート: ${remotes.map((r) => r.name).join(", ")}`}
        </span>
        <div className={styles.vpmToolbarActions}>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => void pull()}
            disabled={busy !== null || isRepo === false}
          >
            Pull
          </button>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => void push()}
            disabled={busy !== null || isRepo === false}
          >
            Push
          </button>
        </div>
      </div>

      {error ? <ErrorNotice error={error} onRetry={() => void load()} /> : null}

      {/*
        押した操作の結果（1〜数行）。**ログ行の羅列はログパネルへ寄せた**ので、
        ここは結果の表示に留める。git本体の出力はbackendが集約バスへ流している
      */}
      {lastOutput && <p className={styles.muted}>{lastOutput}</p>}

      {isRepo === false && (
        <p className={styles.muted}>
          このプロジェクトはGit管理下にありません。git init はまだこの画面からはできないので、
          必要ならターミナルから作成してください。
        </p>
      )}

      {isRepo === null && !error && <p className={styles.muted}>読み込み中…</p>}

      {branch && files.length === 0 && (
        <p className={styles.muted}>変更されたファイルはありません。</p>
      )}

      {files.length > 0 && (
        <ul className={styles.fileList}>
          {files.map((f) => (
            <li key={f.path} className={styles.fileRow}>
              <label className={styles.gitFileLabel}>
                <input
                  type="checkbox"
                  checked={selected.has(f.path)}
                  onChange={() => toggle(f.path)}
                  disabled={busy !== null}
                />
                <span className={styles.fileRowButton} title={f.path}>
                  {f.path}
                </span>
              </label>
              <span className={styles.fileRowMeta}>
                <span className={styles.badge}>{STATUS_LABEL[f.status]}</span>
              </span>
            </li>
          ))}
        </ul>
      )}

      {files.length > 0 && (
        <div className={styles.gitCommitForm}>
          <textarea
            placeholder="コミットメッセージ"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            disabled={busy !== null}
            rows={2}
          />
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => void commit()}
            disabled={busy !== null || selected.size === 0 || !message.trim()}
          >
            選択した{selected.size}件をコミット
          </button>
        </div>
      )}

      {branches.length > 0 && (
        <div className={styles.gitBranchList}>
          <p className={styles.muted}>ブランチ</p>
          <ul className={styles.fileList}>
            {branches.map((b) => (
              <li key={b.name} className={styles.fileRow}>
                <span className={styles.fileRowButton}>{b.name}</span>
                <span className={styles.fileRowMeta}>
                  {b.current && (
                    <span className={`${styles.badge} ${styles.badgeCurrent}`}>
                      現在
                    </span>
                  )}
                  {b.remote && <span className={styles.badge}>リモート</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
