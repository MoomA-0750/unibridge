"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSessionState } from "@/lib/use-session-state";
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
import { GitPublishForm } from "./GitPublishForm";
import { useProjectContext } from "../context/ProjectContext";
import { useT } from "../context/LocaleContext";
import type { MessageKey } from "@/lib/i18n";
import { streamSSE } from "@/lib/sse";
import { fetchOperations, findRunningOperation, operationStreamPath } from "@/lib/operations";
import styles from "../ui.module.css";

function statusLabel(
  status: GitChangedFile["status"],
  t: (key: MessageKey) => string,
): string {
  return t(`git.status.${status}` as MessageKey);
}

export function GitPanel() {
  const t = useT();
  const { current } = useProjectContext();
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
  // 「リモートを作る」は origin が無いときに出す。作った直後は origin ができるが、結果の表示を残すため出し続ける
  const [canPublish, setCanPublish] = useState(false);
  const [files, setFiles] = useState<GitChangedFile[]>([]);
  const [branches, setBranches] = useState<GitBranch[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // コミットメッセージは、ページを更新しても残す
  const [message, setMessage] = useSessionState("unibridge.git.message");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<"commit" | "push" | "pull" | "init" | null>(null);
  const [lastOutput, setLastOutput] = useState<string | null>(null);
  // push・pull の進み（backend が操作の記録に載せる。1 秒おきに読む）
  const [opProgress, setOpProgress] = useState<{ overall: number | null; line: string | null } | null>(null);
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
      if (status.remotes.length === 0) setCanPublish(true);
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
        t("git.init.done", { branch: res.branch }) +
          (res.gitignore === "created"
            ? t("git.init.gitignore_created")
            : t("git.init.gitignore_kept")) +
          t("git.init.no_commit_yet"),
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
      setLastOutput(t("git.committed", { hash: res.hash }));
      setMessage("");
      setSelected(new Set());
      await load();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    if (busy === null) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setOpProgress(null);
      return;
    }
    let alive = true;
    const tick = async () => {
      const op = await findRunningOperation("git");
      if (alive) setOpProgress(op?.progress ? { overall: op.progress.overall, line: op.progress.line } : null);
    };
    void tick();
    const timer = setInterval(() => void tick(), 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [busy]);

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

  // ★開いたとき、ページを更新する前に始めた Git の操作が走っていれば、終わるまで待って結果を出す
  //   （作業中を忘れて押し直せ、index.lock で落ちた。backend も Git の操作は1つずつしか受けない）
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });
  // 「リモートを作る」を走らせた（または終えて間もない）なら、origin ができていてもフォームを出し続ける
  useEffect(() => {
    let alive = true;
    void fetchOperations("git")
      .then((ops) => alive && ops.some((o) => o.label.startsWith("publish ")) && setCanPublish(true))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const op = await findRunningOperation("git");
      if (!alive || !op) return;
      const verb = op.label.split(" ")[0];
      const isPublish = verb === "publish"; // 結果の表示は GitPublishForm が出す。ここは操作中の印（ボタンを止める）とバーだけ
      setBusy(verb === "push" || verb === "publish" ? "push" : verb === "pull" || verb === "commit" ? verb : "pull");
      try {
        for await (const evt of streamSSE(operationStreamPath(op.id), { method: "GET" })) {
          if (evt.event !== "done" || !alive || isPublish) continue;
          const done = JSON.parse(evt.data) as { success: boolean; error?: string; output?: string; hash?: string };
          if (!done.success) setError(new Error(done.error ?? ""));
          else if (done.hash) setLastOutput(t("git.committed", { hash: done.hash }));
          else if (done.output !== undefined) setLastOutput(done.output);
        }
        if (alive) await loadRef.current();
      } catch (e) {
        if (alive) setError(e);
      } finally {
        if (alive) setBusy(null);
      }
    })();
    return () => {
      alive = false;
    };
    // 開いたときに1回だけ（t は言語が変わっても追い直さない）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className={`${styles.fileBrowser} ${styles.gitPanel}`}>
      <div className={styles.fileBrowserToolbar}>
        <span className={styles.muted}>
          {isRepo === false
            ? projectOpen === false
              ? t("git.no_project")
              : t("git.not_a_repo")
            : branch
              ? t("git.branch", { branch })
              : ""}
          {remotes.length > 0 &&
            t("git.remotes", { names: remotes.map((r) => r.name).join(", ") })}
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
      {busy !== null && opProgress && opProgress.overall !== null && (
        <div role="status">
          <span className={styles.browserDownloadProgress} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(opProgress.overall * 100)}>
            <span style={{ width: `${Math.floor(opProgress.overall * 100)}%` }} />
          </span>
          <p className={styles.muted}>
            {Math.floor(opProgress.overall * 100)}%{opProgress.line ? <code> {opProgress.line}</code> : null}
          </p>
        </div>
      )}
      {lastOutput && <p className={styles.muted}>{lastOutput}</p>}

      {/* 外側のリポジトリを見ている時は、並んでいるファイルが
          このプロジェクトのものとは限らない。黙って並べない */}
      {outsideRoot && (
        <div className={styles.gitInit}>
          <p className={styles.settingsWarn}>
            {t("git.outer.warn.before")} <code>{outsideRoot}</code>{" "}
            {t("git.outer.warn.after")}
          </p>

          {/* ここでリポジトリを作れるかは、**外側がこのプロジェクトを
              追跡しているか**で決まる。追跡されている状態で作ると、
              警告も出ないまま同じファイルを2つのリポジトリが二重に管理する */}
          {outerTracks ? (
            <p className={styles.muted}>
              {t("git.outer.tracked.before")} <code>.gitignore</code>{" "}
              {t("git.outer.tracked.after")}
            </p>
          ) : (
            <>
              <button
                type="button"
                className={styles.uploadButton}
                onClick={() => void runInit()}
                disabled={busy !== null}
              >
                {busy === "init" ? t("git.creating") : t("git.init.here")}
              </button>
              {outerIgnores ? (
                <p className={styles.muted}>{t("git.outer.ignored")}</p>
              ) : (
                <p className={styles.muted}>
                  {t("git.outer.plain.before")}{" "}
                  <strong>{t("git.outer.plain.strong")}</strong>
                  {t("git.outer.plain.middle")}
                  <br />
                  {t("git.outer.plain.add_before")} <code>git add -A</code>{" "}
                  {t("git.outer.plain.add_after")}
                </p>
              )}
            </>
          )}
        </div>
      )}

      {projectOpen === false && (
        <p className={styles.muted}>{t("git.project_not_selected")}</p>
      )}

      {projectOpen && isRepo === false && (
        <div className={styles.gitInit}>
          <p className={styles.muted}>{t("git.not_managed")}</p>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => void runInit()}
            disabled={busy !== null}
          >
            {busy === "init" ? t("git.creating") : t("git.init.button")}
          </button>
          <p className={styles.muted}>
            {hasGitignore
              ? t("git.init.note_kept")
              : t("git.init.note_create")}
            <br />
            {t("git.init.note_no_first_commit")}
          </p>
        </div>
      )}

      {isRepo === null && !error && (
        <p className={styles.muted}>{t("common.loading")}</p>
      )}

      {isRepo && canPublish && !outsideRoot && current && (
        <GitPublishForm projectName={current.name} onDone={() => void load()} />
      )}

      {isRepo && files.length === 0 && (
        <p className={styles.muted}>{t("git.no_changes")}</p>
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
              <span>{t("git.select_all")}</span>
            </label>
            <span className={styles.fileRowMeta}>
              {t("git.selected_count", {
                total: files.length,
                selected: selected.size,
              })}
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
                  <span className={styles.badge}>{statusLabel(f.status, t)}</span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      {files.length > 0 && (
        <div className={styles.gitCommitForm}>
          <textarea className={styles.field}
            placeholder={t("git.commit_message")}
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
            {t("git.commit_selected", { count: selected.size })}
          </button>
        </div>
      )}

      {branches.length > 0 && (
        <div className={styles.gitBranchList}>
          <p className={styles.muted}>{t("git.branches")}</p>
          <ul className={styles.fileList}>
            {branches.map((b) => (
              <li key={b.name} className={styles.fileRow}>
                <span className={styles.fileRowButton}>{b.name}</span>
                <span className={styles.fileRowMeta}>
                  {b.current && (
                    <span className={`${styles.badge} ${styles.badgeCurrent}`}>
                      {t("git.branch_current")}
                    </span>
                  )}
                  {b.remote && (
                    <span className={styles.badge}>{t("git.branch_remote")}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
