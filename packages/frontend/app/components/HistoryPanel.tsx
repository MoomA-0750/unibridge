"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchHistory, historySnapshotUrl } from "@/lib/api";
import type { HistoryDetail, HistoryEntry, HistoryResponse } from "@/lib/types";
import { useHistory } from "../context/HistoryContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// 操作履歴パネル（T1: 記録と表示。**巻き戻しは無い**）
//
// 1行＝1ジョブ。巻き戻しの単位（ジョブ1回）と行を1対1にしてある
// （値の編集は複数件を1バッチで受けるが、戻すときはバッチごとになるため）。
//
// **「戻せる」と読めるものを出さないこと**が今回の表示の要点。
// 控えが無い・ファイルが変わっていない・途中でunibridge以外から書き換わった、を
// それぞれ明示する。
// ---------------------------------------------------------------------------

const JOB_LABEL: Record<HistoryEntry["job"], string> = {
  "apply-edit": "値の編集",
  "structural-edit": "構造の変更",
  "upload-execute": "アップロード",
};

function describeDetail(detail: HistoryDetail): string {
  switch (detail.kind) {
    case "apply-edit":
      return `プロパティを${detail.editCount}件編集`;
    case "add-prefab":
      return `Prefabを追加: ${detail.addPrefabPath}`;
    case "delete-gameobject":
      return "GameObjectを削除";
    case "upload-execute":
      return `VRChatへアップロード（${detail.buildTargets.join(" / ")}）`;
  }
}

function fileName(assetPath: string | null): string {
  if (!assetPath) return "（対象ファイル不明）";
  return assetPath.split("/").pop() ?? assetPath;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const sameDay =
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate();
  return sameDay
    ? d.toLocaleTimeString("ja-JP")
    : `${d.toLocaleDateString("ja-JP")} ${d.toLocaleTimeString("ja-JP")}`;
}

function shortHash(hash: string | null): string {
  return hash ? `${hash.slice(0, 12)}…` : "—";
}

function EntryDetail({ entry }: { entry: HistoryEntry }) {
  const { detail } = entry;
  return (
    <div className={styles.historyDetail}>
      <dl className={styles.historyFacts}>
        <dt>対象</dt>
        <dd className={styles.historyMono}>{entry.assetPath ?? "特定できませんでした"}</dd>
        <dt>操作</dt>
        <dd>{describeDetail(detail)}</dd>
        <dt>ジョブ</dt>
        <dd className={styles.historyMono}>
          #{entry.jobId}（{entry.state === "completed" ? "成功" : "失敗"}）
        </dd>
        <dt>操作前</dt>
        <dd className={styles.historyMono}>{shortHash(entry.sha256Before)}</dd>
        <dt>操作後</dt>
        <dd className={styles.historyMono}>{shortHash(entry.sha256After)}</dd>
      </dl>

      {detail.kind === "apply-edit" && (
        <table className={styles.historyEdits}>
          <tbody>
            {detail.edits.map((e, i) => (
              <tr key={i}>
                <td className={styles.historyMono}>
                  [{e.componentIndex}] {e.path}
                </td>
                <td className={styles.historyMono}>→ {e.value}</td>
              </tr>
            ))}
            {detail.truncated && (
              <tr>
                <td colSpan={2} className={styles.muted}>
                  （表示しきれない編集があります）
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}

      {detail.kind === "delete-gameobject" && (
        <p className={styles.historyMono}>削除した対象: {detail.targetId}</p>
      )}

      {entry.error && <p className={styles.historyError}>失敗の理由: {entry.error}</p>}

      {entry.snapshot ? (
        <p>
          <a
            className={styles.fileDownloadLink}
            href={historySnapshotUrl(entry.id)}
            download
          >
            この操作の直前のファイルをダウンロード
          </a>
        </p>
      ) : (
        <p className={styles.muted}>
          控えなし: {entry.snapshotError ?? "理由は記録されていません"}
        </p>
      )}
    </div>
  );
}

export function HistoryPanel() {
  const [data, setData] = useState<HistoryResponse | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const { version } = useHistory();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await fetchHistory());
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // マウント時のデータ取得と、操作が成功したとき（version）の取り直し。
    // eslint-config-nextの`set-state-in-effect`は標準的なfetch-on-mount
    // パターンも一律で検知するため無効化する
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, version]);

  const toggle = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // 各ファイルについて「いちばん新しい記録」だけが、現物との突き合わせに意味を持つ
  // （それより前の記録は、後続の操作で違って当たり前）
  const newestEntryIds = new Set<string>();
  const seenFiles = new Set<string>();
  for (const e of data?.entries ?? []) {
    if (!e.assetPath || seenFiles.has(e.assetPath)) continue;
    seenFiles.add(e.assetPath);
    newestEntryIds.add(e.id);
  }

  return (
    <div className={styles.fileBrowser}>
      <div className={styles.fileBrowserToolbar}>
        <button
          type="button"
          className={styles.uploadButton}
          onClick={() => void load()}
          disabled={loading}
        >
          {loading ? "取得中…" : "更新"}
        </button>
        <span className={styles.muted}>
          新しい順
          {data ? `・${data.entries.length}件（上限${data.maxEntries}件）` : ""}
        </span>
      </div>

      <p className={styles.muted}>
        値の編集・Prefabの追加・GameObjectの削除・アップロードのたびに、その直前の
        シーン／Prefabを控えています。
        <strong>巻き戻し（元に戻す）はまだありません</strong>
        （次のタスクで入ります）。いまはGitパネルから戻してください。
      </p>

      {error ? <ErrorNotice error={error} onRetry={() => void load()} /> : null}

      {data && data.entries.length === 0 && !error && (
        <p className={styles.muted}>まだ記録がありません。</p>
      )}

      <div className={styles.historyList}>
        {data?.entries.map((entry) => {
          const isOpen = expanded.has(entry.id);
          const currentSha = entry.assetPath
            ? (data.current[entry.assetPath] ?? null)
            : null;
          // 「この操作の直後の状態が、いまのファイルか」。意味があるのは
          // そのファイルのいちばん新しい記録だけ
          const isNewestForFile = newestEntryIds.has(entry.id);
          const driftedAfter =
            isNewestForFile &&
            entry.sha256After !== null &&
            currentSha !== null &&
            currentSha !== entry.sha256After;

          return (
            <div key={entry.id} className={styles.historyEntry}>
              <button
                type="button"
                className={styles.historyRow}
                onClick={() => toggle(entry.id)}
                aria-expanded={isOpen}
              >
                <span className={styles.historyToggle}>{isOpen ? "▾" : "▸"}</span>
                <span className={styles.historyTime}>{formatTime(entry.at)}</span>
                <span className={styles.historySummary}>
                  <span className={styles.historyOp}>
                    {JOB_LABEL[entry.job]}: {entry.label ?? describeDetail(entry.detail)}
                  </span>
                  <span className={styles.historyFile}>{fileName(entry.assetPath)}</span>
                </span>
              </button>

              <div className={styles.historyBadges}>
                {entry.state === "failed" && (
                  <span className={`${styles.historyBadge} ${styles.historyBadgeError}`}>
                    失敗
                  </span>
                )}
                {entry.state === "completed" && !entry.changed && (
                  <span className={styles.historyBadge}>ファイルは変わっていません</span>
                )}
                {!entry.snapshot && (
                  <span className={`${styles.historyBadge} ${styles.historyBadgeWarn}`}>
                    控えなし
                  </span>
                )}
                {entry.chainBroken && (
                  <span className={`${styles.historyBadge} ${styles.historyBadgeWarn}`}>
                    この直前にunibridge以外からの変更あり
                  </span>
                )}
                {driftedAfter && (
                  <span className={`${styles.historyBadge} ${styles.historyBadgeWarn}`}>
                    この後にunibridge以外からの変更あり
                  </span>
                )}
              </div>

              {isOpen && <EntryDetail entry={entry} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}
