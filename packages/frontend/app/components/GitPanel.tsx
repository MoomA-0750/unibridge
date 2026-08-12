"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  commitFiles,
  fetchGitBranches,
  fetchGitStatus,
  initGitRepo,
  pullGit,
  pushGit,
  stageFiles,
} from "@/lib/api";
import { notifyProjectsChanged } from "@/lib/events";
import { applyRangeSelection } from "@/lib/rangeSelect";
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
  // プロジェクト未選択と「Gitリポジトリでない」は別の状態（`GitStatusResponse` 参照）
  const [projectOpen, setProjectOpen] = useState<boolean | null>(null);
  const [hasGitignore, setHasGitignore] = useState(false);
  const [outsideRoot, setOutsideRoot] = useState<string | null>(null);
  /** 外側のリポジトリがこのプロジェクトを追跡しているか（`GitStatusResponse` 参照） */
  const [outerTracks, setOuterTracks] = useState(false);
  /** 外側がこのプロジェクトを無視する設定になっているか（作っても外側に影響しない） */
  const [outerIgnores, setOuterIgnores] = useState(false);
  const [remotes, setRemotes] = useState<{ name: string; url: string }[]>([]);
  const [files, setFiles] = useState<GitChangedFile[]>([]);
  const [branches, setBranches] = useState<GitBranch[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<"commit" | "push" | "pull" | "init" | null>(null);
  const [lastOutput, setLastOutput] = useState<string | null>(null);
  /** Shift+クリックの起点（最後に押した行）。表示には出さないのでrefで持つ */
  const anchor = useRef<string | null>(null);
  /** 押した時にShiftが押されていたか（`lib/rangeSelect.ts` の頭を参照） */
  const shiftHeld = useRef(false);
  const selectAll = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [status, branchesRes] = await Promise.all([
        fetchGitStatus(),
        fetchGitBranches(),
      ]);
      // 古いbackendは isRepo / projectOpen を返さない。
      // その場合は今までどおり読めたもの勝ち
      setProjectOpen(status.projectOpen ?? true);
      setIsRepo(status.isRepo ?? true);
      setHasGitignore(status.hasGitignore ?? false);
      setOutsideRoot(status.rootOutsideProject ? (status.root ?? null) : null);
      // 古いbackendは返さない。その場合は「追跡されているかもしれない」側に倒す
      // （作らせない方が安全）
      setOuterTracks(status.outerTracksProject ?? true);
      setOuterIgnores(status.outerIgnoresProject ?? false);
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

  // 「一部だけ選んでいる」はHTMLの属性では書けず、DOMのプロパティにしか無い
  useEffect(() => {
    if (selectAll.current) {
      selectAll.current.indeterminate =
        selected.size > 0 && selected.size < files.length;
    }
  }, [selected, files]);

  const toggle = (path: string, checked: boolean, withShift: boolean) => {
    const keys = files.map((f) => f.path);
    // **起点は setSelected を呼ぶ前に読む。** 更新関数は後から呼ばれるので、
    // 中で `anchor.current` を読むと、下で書き換えた後の値（＝今押した行）に
    // なってしまう。実測で「Shift+クリックしても1行しか変わらない」を踏んだ
    const from = withShift ? anchor.current : null;
    setSelected((prev) => applyRangeSelection(prev, keys, from, path, checked));
    anchor.current = path;
  };

  // 全選択（Q19）。**数えるのは今表示されている行**。
  // 全部選ばれている時に押したら解除する
  const allSelected = files.length > 0 && selected.size === files.length;
  const toggleAll = () => {
    setSelected(allSelected ? new Set() : new Set(files.map((f) => f.path)));
    anchor.current = null;
  };

  const runInit = async () => {
    setBusy("init");
    setError(null);
    setLastOutput(null);
    try {
      const res = await initGitRepo();
      setLastOutput(
        `Gitリポジトリを作りました（ブランチ: ${res.branch}）。` +
          (res.gitignore === "created"
            ? ".gitignore も作りました。"
            : ".gitignore はすでにあったので触っていません。") +
          "最初のコミットはまだありません。",
      );
      // プロジェクトのカードに出ている「git無し」の印は、これでもう嘘になる
      notifyProjectsChanged();
      await load();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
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
    <div className={`${styles.fileBrowser} ${styles.gitPanel}`}>
      <div className={styles.fileBrowserToolbar}>
        <span className={styles.muted}>
          {isRepo === false
            ? projectOpen === false
              ? "プロジェクト未選択"
              : "Gitリポジトリではありません"
            : branch
              ? `ブランチ: ${branch}`
              : ""}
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

      {/* 外側のリポジトリを見ている時は、並んでいるファイルが
          このプロジェクトのものとは限らない。黙って並べない */}
      {outsideRoot && (
        <div className={styles.gitInit}>
          <p className={styles.settingsWarn}>
            このプロジェクト自身にはリポジトリがありません。外側の{" "}
            <code>{outsideRoot}</code>{" "}
            を見ているので、下の一覧にはプロジェクトの外のファイルも入ります。
          </p>

          {/* ここでリポジトリを作れるかは、**外側がこのプロジェクトを
              追跡しているか**で決まる。追跡されている状態で作ると、
              警告も出ないまま同じファイルを2つのリポジトリが二重に管理する */}
          {outerTracks ? (
            <p className={styles.muted}>
              このプロジェクトのファイルは、すでに外側のリポジトリで管理されています。
              そのため、ここにリポジトリを作ることはできません（同じファイルを
              2つのリポジトリが二重に管理する状態になり、このプロジェクトの{" "}
              <code>.gitignore</code> も外側には効きません）。
            </p>
          ) : (
            <>
              <button
                type="button"
                className={styles.uploadButton}
                onClick={() => void runInit()}
                disabled={busy !== null}
              >
                {busy === "init" ? "作成中…" : "このプロジェクトにリポジトリを作る"}
              </button>
              {outerIgnores ? (
                <p className={styles.muted}>
                  外側のリポジトリはこのプロジェクトを無視する設定になっているので、
                  ここにリポジトリを作っても外側には影響しません。
                </p>
              ) : (
                <p className={styles.muted}>
                  外側はこのプロジェクトのファイルをまだ管理していないので、作れます。
                  ただし作ったあとは、
                  <strong>
                    外側から見るとこのプロジェクトは中身の無い1つの入れ物になります
                  </strong>
                  （外側のリポジトリをcloneした人にはファイルが届きません）。
                  <br />
                  また、ここで最初のコミットを作るまでの間、外側のリポジトリで{" "}
                  <code>git add -A</code> が失敗します。
                </p>
              )}
            </>
          )}
        </div>
      )}

      {projectOpen === false && (
        <p className={styles.muted}>
          プロジェクトが選択されていません。プロジェクトパネルで選ぶと、
          そのプロジェクトの変更がここに出ます。
        </p>
      )}

      {projectOpen && isRepo === false && (
        <div className={styles.gitInit}>
          <p className={styles.muted}>このプロジェクトはGit管理下にありません。</p>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => void runInit()}
            disabled={busy !== null}
          >
            {busy === "init" ? "作成中…" : "Gitリポジトリを作る"}
          </button>
          <p className={styles.muted}>
            {hasGitignore
              ? "git init を実行します。.gitignore はすでにあるので、そのまま使います。"
              : "git init を実行し、Unity・VRChat向けの .gitignore を作ります。"}
            <br />
            最初のコミットは作りません（何を入れるかは、この一覧から選んでください）。
          </p>
        </div>
      )}

      {isRepo === null && !error && <p className={styles.muted}>読み込み中…</p>}

      {isRepo && files.length === 0 && (
        <p className={styles.muted}>変更されたファイルはありません。</p>
      )}

      {files.length > 0 && (
        <>
          {/* 全選択（Q19）。ボタン2つより、押すたびに今の状態が同じ場所に出る */}
          <div className={styles.gitSelectAll}>
            <label className={styles.gitFileLabel}>
              <input
                ref={selectAll}
                type="checkbox"
                checked={allSelected}
                onChange={toggleAll}
                disabled={busy !== null}
              />
              <span>すべて選択</span>
            </label>
            <span className={styles.fileRowMeta}>
              {files.length}件中 {selected.size}件を選択
            </span>
          </div>

          <ul className={`${styles.fileList} ${styles.gitFileList}`}>
            {files.map((f) => (
              <li key={f.path} className={styles.fileRow}>
                <label className={styles.gitFileLabel}>
                  <input
                    type="checkbox"
                    checked={selected.has(f.path)}
                    // Shift+クリックで範囲選択（Q24）。Shiftはclickでしか
                    // 読めない（`lib/rangeSelect.ts` の頭に実測を書いた）
                    onClick={(e) => {
                      shiftHeld.current = e.shiftKey;
                    }}
                    onChange={(e) =>
                      toggle(f.path, e.target.checked, shiftHeld.current)
                    }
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
        </>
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
