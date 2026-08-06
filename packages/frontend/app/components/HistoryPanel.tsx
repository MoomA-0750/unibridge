"use client";

import { useCallback, useEffect, useState } from "react";
import {
  fetchHistory,
  historySnapshotUrl,
  submitHistoryRevertJob,
} from "@/lib/api";
import type {
  HistoryDetail,
  HistoryEntry,
  HistoryResponse,
  HistoryRevertability,
} from "@/lib/types";
import { useHistory } from "../context/HistoryContext";
import { useOptionalAutoPreview } from "../context/AutoPreviewContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// 操作履歴パネル（T1: 記録と表示 / T2: 巻き戻し）
//
// 1行＝1ジョブ。巻き戻しの単位（ジョブ1回）と行を1対1にしてある
// （値の編集は複数件を1バッチで受けるが、戻すときはバッチごとになるため）。
//
// **「戻せる」と読めるものを出さないこと**が表示の要点。
// 控えが無い・ファイルが変わっていない・途中でunibridge以外から書き換わった、を
// それぞれ明示し、**巻き戻せない行にはボタンではなく理由を出す**。
//
// 巻き戻しのボタンは**行を展開したときの詳細ブロックの中だけ**に出す
// （2026-08-06、ユーザー決定）。畳んだ行からは押せない。
// ---------------------------------------------------------------------------

const JOB_LABEL: Record<HistoryEntry["job"], string> = {
  "apply-edit": "値の編集",
  "structural-edit": "構造の変更",
  "upload-execute": "アップロード",
  "history-revert": "巻き戻し",
};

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

function describeDetail(detail: HistoryDetail): string {
  switch (detail.kind) {
    case "apply-edit":
      return `プロパティを${detail.editCount}件編集`;
    case "add-prefab":
      return `Prefabを追加: ${detail.addPrefabPath}`;
    case "delete-gameobject":
      return "GameObjectを削除";
    case "revert-removed-gameobject":
      // **ファイル単位の巻き戻し（この下の history-revert）とは別物**なので、
      // 「戻した」で終わらせず何を戻したのかまで書く
      return "隠していたGameObjectを1件戻した";
    case "revert-removed-component":
      return "隠していたコンポーネントを1件戻した";
    case "upload-execute":
      return `VRChatへアップロード（${detail.buildTargets.join(" / ")}）`;
    case "history-revert":
      return (
        `${detail.targetAt ? formatTime(detail.targetAt) : "記録の消えた操作"}の直前に戻した` +
        `（${detail.discardedChanges}件の変更を破棄）`
      );
  }
}

function fileName(assetPath: string | null): string {
  if (!assetPath) return "（対象ファイル不明）";
  return assetPath.split("/").pop() ?? assetPath;
}

function shortHash(hash: string | null): string {
  return hash ? `${hash.slice(0, 12)}…` : "—";
}

/** 巻き戻しジョブ1件の完了まで待つ（Unityは起動しないので普通は1秒かからない） */
function awaitRevertJob(jobId: string): Promise<void> {
  const es = new EventSource(`/api/jobs/${jobId}/logs/stream`);
  return new Promise<void>((resolve, reject) => {
    es.addEventListener("done", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        state: "completed" | "failed";
        reason?: string;
      };
      es.close();
      if (data.state === "completed") resolve();
      else reject(new Error(data.reason ?? "巻き戻しジョブが失敗しました"));
    });
    es.addEventListener("error", () => {
      es.close();
      reject(new Error("ジョブの進捗ストリームが切断されました"));
    });
  });
}

/**
 * 巻き戻しの入り口（展開した詳細ブロックの中だけに出る）。
 *
 * **2段階**。1段目は普通のボタン、2段目で**失うものを名指しする**
 * （粒度がファイル単位なので、その操作以降の同じファイルへの変更はまとめて失われる）。
 * 警告があっても段数は増やさず、同じ確認ブロックに警告の行を足す
 * ——段を増やすと「読まずに押す」を訓練するため（2026-08-06、ユーザー決定）。
 */
function RevertBlock({
  entry,
  revertability,
  currentSha,
  onDone,
}: {
  entry: HistoryEntry;
  revertability: HistoryRevertability | undefined;
  currentSha: string | null;
  onDone: (assetPath: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<unknown>(null);

  if (!revertability) return null;

  if (!revertability.canRevert) {
    // **押せないボタンを黙って置かない。** 理由をそのまま出す
    return (
      <p className={styles.historyRevertBlocked}>
        巻き戻せません: {revertability.blockedReason}
      </p>
    );
  }

  const fileLabel = fileName(entry.assetPath);

  const run = async () => {
    if (!entry.assetPath || !currentSha) return;
    setRunning(true);
    setError(null);
    try {
      // 表示名は付けない。**何に戻したかはbackendが `detail` に記録する**ので、
      // frontendが付けた飾りより正確（記録が消えても時刻と件数は残る）
      const job = await submitHistoryRevertJob(entry.id, currentSha);
      await awaitRevertJob(job.id);
      setConfirming(false);
      onDone(entry.assetPath);
    } catch (e) {
      setError(e);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className={styles.historyRevert}>
      {!confirming ? (
        <button
          type="button"
          className={styles.uploadButton}
          onClick={() => setConfirming(true)}
          disabled={running}
        >
          この操作の直前に戻す
        </button>
      ) : (
        <div className={styles.historyRevertConfirm}>
          <p>
            <strong>この操作の直前の {fileLabel} に戻します。</strong>
            <br />
            この操作を含む、このファイルへの
            <strong>{revertability.discardedChanges}件の変更が失われます</strong>
            （巻き戻しの粒度はファイル単位です）。
          </p>
          <p className={styles.muted}>
            いまの状態はこの巻き戻しの控えとして残るので、戻したくなったら
            巻き戻しの行から戻せます。
          </p>
          {revertability.driftedNow && (
            <p className={styles.historyRevertWarn}>
              いまの {fileLabel} には、unibridge以外からの変更が含まれています
              （控えがないので一緒に失われます）。
            </p>
          )}
          {revertability.discardedChainBroken && (
            <p className={styles.historyRevertWarn}>
              失う変更の中に、unibridge以外からの変更をまたぐものがあります。
            </p>
          )}
          <div className={styles.structuralAddRow}>
            <button
              type="button"
              className={styles.uploadButton}
              onClick={() => void run()}
              disabled={running}
            >
              {running ? "巻き戻し中…" : "戻す"}
            </button>
            <button
              type="button"
              className={styles.retry}
              onClick={() => setConfirming(false)}
              disabled={running}
            >
              やめる
            </button>
          </div>
        </div>
      )}
      {error ? <ErrorNotice error={error} /> : null}
    </div>
  );
}

function EntryDetail({
  entry,
  revertability,
  currentSha,
  onReverted,
}: {
  entry: HistoryEntry;
  revertability: HistoryRevertability | undefined;
  currentSha: string | null;
  onReverted: (assetPath: string) => void;
}) {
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

      {(detail.kind === "revert-removed-gameobject" ||
        detail.kind === "revert-removed-component") && (
        <p className={styles.historyMono}>
          戻した対象: {detail.assetId}（Prefabインスタンス: {detail.instanceId || "（ルート）"}）
        </p>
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

      {/* 「この操作の直前のファイル」に対する操作をひとまとまりにする
          （ダウンロードと巻き戻しは同じ控えを見ている） */}
      <RevertBlock
        entry={entry}
        revertability={revertability}
        currentSha={currentSha}
        onDone={onReverted}
      />
    </div>
  );
}

/**
 * 操作履歴パネル。管理画面（`/`）とUnityで編集する画面（`/project/[id]`）の両方に置く。
 *
 * **巻き戻したあとの取り直しは画面によって違う。**
 * 管理画面にはHierarchyもプレビューも無く、そもそもUnityを起動しない画面なので
 * 取り直さない（2026-08-06、ユーザー決定）。**取り直さないならそう書く**のが
 * ここの責任で、その判定は `AutoPreviewProvider` があるかどうかで分かる。
 */
export function HistoryPanel() {
  const [data, setData] = useState<HistoryResponse | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  /** 直近の巻き戻しの結果（成功したことと、この画面で何が起きたか） */
  const [revertNotice, setRevertNotice] = useState<string | null>(null);
  const { version, bumpHistory, notifyReverted } = useHistory();
  const autoPreview = useOptionalAutoPreview();

  const handleReverted = useCallback(
    (assetPath: string) => {
      setRevertNotice(
        `${assetPath} を巻き戻しました。` +
          (autoPreview
            ? `Hierarchyを取り直します。${
                autoPreview.enabled
                  ? "プレビューも撮り直します。"
                  : "自動再撮影がOFFなのでプレビューは撮り直しません。"
              }`
            : "この画面ではプレビューとHierarchyは取り直しません（Unityで編集する画面で「更新」を押すか、開き直してください）。"),
      );
      // 巻き戻し自体も履歴に1件増える
      bumpHistory();
      // 保存・追加・削除と同じ扱いで撮り直す（トグル・デバウンスはprovider側の責任）
      autoPreview?.requestRecapture();
      // Hierarchyの取り直しはツリーを持っているHierarchyPanelに任せる
      notifyReverted(assetPath);
    },
    [autoPreview, bumpHistory, notifyReverted],
  );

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
        シーン／Prefabを控えています。行を開くと
        <strong>その時点まで巻き戻せます</strong>。
        <strong>巻き戻しの粒度はファイル単位</strong>
        なので、ある操作の直前に戻すと、そのファイルへのそれ以降の変更も
        まとめて失われます。
      </p>

      {revertNotice && <p className={styles.structuralAddNotice}>{revertNotice}</p>}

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

              {isOpen && (
                <EntryDetail
                  entry={entry}
                  revertability={data.revert[entry.id]}
                  currentSha={currentSha}
                  onReverted={handleReverted}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
