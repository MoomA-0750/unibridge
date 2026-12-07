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
import { useLocale } from "../context/LocaleContext";
import { UiError, type MessageKey, type MessageParams } from "@/lib/i18n";
import { awaitJobDone } from "@/lib/jobs";
import { notifyUnityContentChanged } from "@/lib/events";
import { intlTag, type Locale } from "@/lib/i18n/locale";
import styles from "../ui.module.css";
import { Icon } from "./Icon";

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

type T = (key: MessageKey, params?: MessageParams) => string;

/** 日付と時刻は**表示している言語で組む**（`ja-JP` を決め打ちにしない） */
function formatTime(iso: string, locale: Locale): string {
  const tag = intlTag(locale);
  const d = new Date(iso);
  const today = new Date();
  const sameDay =
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate();
  return sameDay
    ? d.toLocaleTimeString(tag)
    : `${d.toLocaleDateString(tag)} ${d.toLocaleTimeString(tag)}`;
}

function describeDetail(detail: HistoryDetail, t: T, locale: Locale): string {
  switch (detail.kind) {
    case "undo-op":
      return t(detail.action === "redo" ? "history.detail.redo" : "history.detail.undo");
    case "apply-edit":
      return t("history.detail.apply-edit", { count: detail.editCount });
    case "values-edit":
      return detail.target === "clip"
        ? t("history.detail.values-edit-clip", { count: detail.count, clip: (detail.clipPath ?? "").split("/").pop() ?? "" })
        : t("history.detail.values-edit-scene", { count: detail.count });
    case "animator-edit":
      return t("history.detail.animator-edit", { count: detail.count, controller: detail.controllerPath.split("/").pop() ?? "" });
    case "anim-edit":
      return t("history.detail.anim-edit", { count: detail.count, clip: detail.clipPath.split("/").pop() ?? "" });
    case "add-prefab":
      return t("history.detail.add-prefab", { path: detail.addPrefabPath ?? "" });
    case "delete-gameobject":
      return t("history.detail.delete-gameobject");
    case "gameobject-op":
      return t("history.detail.gameobject-op", { action: detail.action, count: detail.count });
    case "revert-removed-gameobject":
      // **ファイル単位の巻き戻し（この下の history-revert）とは別物**なので、
      // 「戻した」で終わらせず何を戻したのかまで書く
      return t("history.detail.revert-removed-gameobject");
    case "revert-removed-component":
      return t("history.detail.revert-removed-component");
    case "upload-execute":
      return t("history.detail.upload-execute", {
        targets: detail.buildTargets.join(" / "),
      });
    case "upload-fix":
      return t("history.detail.upload-fix", { issues: detail.issues.join(" / ") });
    case "scene-save":
      return t("history.detail.scene-save");
    case "bake":
      return t(detail.what === "occlusion" ? "bake.label.occlusion" : "bake.label.lighting");
    case "history-revert":
      return t("history.detail.history-revert", {
        at: detail.targetAt
          ? formatTime(detail.targetAt, locale)
          : t("history.detail.lost_record"),
        count: detail.discardedChanges,
      });
  }
}

function fileName(assetPath: string | null, t: T): string {
  if (!assetPath) return t("history.unknown_file");
  return assetPath.split("/").pop() ?? assetPath;
}

function shortHash(hash: string | null): string {
  return hash ? `${hash.slice(0, 12)}…` : "—";
}

/**
 * 巻き戻しジョブ1件の完了まで待つ（Unityは起動しないので普通は1秒かからない）。
 *
 * **待ち方は共通のものに寄せた**（`lib/jobs.ts`）。ここに写しを置いていた頃は、
 * 接続が一瞬切れただけで「失敗」と表示していた——巻き戻しは
 * **押し直すとさらに前へ戻る**ので、失敗に見せるのが一番まずい操作のひとつ
 */
function awaitRevertJob(jobId: string): Promise<void> {
  return awaitJobDone(jobId, "history.revert_job_failed");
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
  const { t, tCode } = useLocale();
  const [confirming, setConfirming] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<unknown>(null);

  if (!revertability) return null;

  if (!revertability.canRevert) {
    // **押せないボタンを黙って置かない。** 理由をそのまま出す
    return (
      <p className={styles.historyRevertBlocked}>
        {t("history.blocked", {
          reason:
            (revertability.blockedCode
              ? tCode(revertability.blockedCode, revertability.blockedParams)
              : null) ??
            revertability.blockedReason ??
            "",
        })}
      </p>
    );
  }

  const fileLabel = fileName(entry.assetPath, t);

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
          {t("history.revert_button")}
        </button>
      ) : (
        <div className={styles.historyRevertConfirm}>
          <p>
            <strong>
              {t("history.revert_confirm_title", { file: fileLabel })}
            </strong>
            <br />
            {t("history.revert_confirm_before")}{" "}
            <strong>
              {t("history.revert_confirm_strong", {
                count: revertability.discardedChanges,
              })}
            </strong>
            {t("history.revert_confirm_after")}
          </p>
          <p className={styles.muted}>{t("history.revert_keeps_snapshot")}</p>
          {revertability.driftedNow && (
            <p className={styles.historyRevertWarn}>
              {t("history.warn_drifted", { file: fileLabel })}
            </p>
          )}
          {revertability.discardedChainBroken && (
            <p className={styles.historyRevertWarn}>
              {t("history.warn_chain_broken")}
            </p>
          )}
          <div className={styles.structuralAddRow}>
            <button
              type="button"
              className={styles.uploadButton}
              onClick={() => void run()}
              disabled={running}
            >
              {running ? t("history.reverting") : t("history.revert")}
            </button>
            <button
              type="button"
              className={styles.retry}
              onClick={() => setConfirming(false)}
              disabled={running}
            >
              {t("common.cancel")}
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
  const { t, locale, tReason } = useLocale();
  const { detail } = entry;
  return (
    <div className={styles.historyDetail}>
      <dl className={styles.historyFacts}>
        <dt>{t("history.fact.target")}</dt>
        <dd className={styles.historyMono}>
          {entry.assetPath ?? t("history.fact.target_unknown")}
        </dd>
        <dt>{t("history.fact.operation")}</dt>
        <dd>{describeDetail(detail, t, locale)}</dd>
        <dt>{t("history.fact.job")}</dt>
        <dd className={styles.historyMono}>
          {t("history.fact.job_line", {
            id: entry.jobId,
            state:
              entry.state === "completed"
                ? t("history.fact.job_ok")
                : t("history.fact.job_failed"),
          })}
        </dd>
        <dt>{t("history.fact.before")}</dt>
        <dd className={styles.historyMono}>{shortHash(entry.sha256Before)}</dd>
        <dt>{t("history.fact.after")}</dt>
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
                <td className={styles.historyMono}>
                  <Icon name="arrowRight" size={12} /> {e.value}
                </td>
              </tr>
            ))}
            {detail.truncated && (
              <tr>
                <td colSpan={2} className={styles.muted}>
                  {t("history.edits_truncated")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}

      {detail.kind === "delete-gameobject" && (
        <p className={styles.historyMono}>
          {t("history.deleted_target", { id: detail.targetId ?? "" })}
        </p>
      )}

      {(detail.kind === "revert-removed-gameobject" ||
        detail.kind === "revert-removed-component") && (
        <p className={styles.historyMono}>
          {t("history.reverted_target", {
            id: detail.assetId ?? "",
            instance: detail.instanceId || t("history.instance_root"),
          })}
        </p>
      )}

      {entry.error && (
        <p className={styles.historyError}>
          {t("history.failure_reason", { reason: tReason(entry.error) })}
        </p>
      )}

      {entry.snapshot ? (
        <p>
          <a
            className={styles.fileDownloadLink}
            href={historySnapshotUrl(entry.id)}
            download
          >
            {t("history.download_snapshot")}
          </a>
        </p>
      ) : (
        <p className={styles.muted}>
          {t("history.no_snapshot", {
            reason: entry.snapshotError ?? t("history.no_snapshot_reason_unknown"),
          })}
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
  const { t, locale, tReason } = useLocale();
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
        t("history.reverted_notice", { path: assetPath }) +
          (autoPreview
            ? t("history.reverted_refetch") +
              (autoPreview.enabled
                ? t("history.reverted_recapture")
                : t("history.reverted_no_recapture"))
            : t("history.reverted_manage_screen")),
      );
      // 巻き戻し自体も履歴に1件増える
      bumpHistory();
      // 保存・追加・削除と同じ扱いで撮り直す（トグル・デバウンスはprovider側の責任）
      autoPreview?.requestRecapture();
      // Hierarchyの取り直しはツリーを持っているHierarchyPanelに任せる
      notifyReverted(assetPath);
      // Animator・Animation などの開いているパネルに読み直させる（Hierarchy は上の合図で読むので除く）
      notifyUnityContentChanged("hierarchy");
    },
    [autoPreview, bumpHistory, notifyReverted, t],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // 窓の操作の記録（最大50件）があっても、戻せる記録を上限の分まで見せる
      setData(await fetchHistory(250));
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
          {loading ? t("history.loading") : t("history.refresh")}
        </button>
        <span className={styles.muted}>
          {t("history.newest_first")}
          {data
            ? t("history.count", {
                // 上限は控えを取る記録の件数（窓の操作は別に数える）
                count: data.entries.filter((e) => e.job !== "editor-window-input").length,
                max: data.maxEntries,
              })
            : ""}
        </span>
      </div>

      <p className={styles.muted}>
        {t("history.intro_before")}
        <strong>{t("history.intro_strong1")}</strong>
        {t("history.intro_middle")}
        <strong>{t("history.intro_strong2")}</strong>
        {t("history.intro_after")}
      </p>

      {revertNotice && <p className={styles.structuralAddNotice}>{revertNotice}</p>}

      {error ? <ErrorNotice error={error} onRetry={() => void load()} /> : null}

      {data && data.entries.length === 0 && !error && (
        <p className={styles.muted}>{t("history.empty")}</p>
      )}

      <div className={styles.historyList}>
        {groupWindowInputs(data?.entries ?? []).map(({ entry, inputs }) => {
          // Unity の窓の操作は控えも対象のファイルも無いので、続いた分を1行にまとめる
          if (inputs > 0) {
            return (
              <div key={entry.id} className={styles.historyEntry} data-history-inputs={inputs}>
                <div className={styles.historyInputs}>
                  <span className={styles.historyTime}>{formatTime(entry.at, locale)}</span>
                  <span>{t("history.window_inputs", { count: inputs })}</span>
                </div>
              </div>
            );
          }
          const isOpen = expanded.has(entry.id);
          const currentSha = entry.assetPath
            ? (data?.current[entry.assetPath] ?? null)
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
                <span className={styles.historyToggle}>
                  <Icon name={isOpen ? "chevronDown" : "chevronRight"} size={12} />
                </span>
                <span className={styles.historyTime}>
                  {formatTime(entry.at, locale)}
                </span>
                <span className={styles.historySummary}>
                  <span className={styles.historyOp}>
                    {jobLabel(entry.job, t)}
                    {/* Undo／Redo の名前は表示の言語で組む（記録した時の言語の名前が残る） */}
                    {entry.label && entry.detail.kind !== "undo-op" ? tReason(entry.label) : describeDetail(entry.detail, t, locale)}
                  </span>
                  <span className={styles.historyFile}>
                    {fileName(entry.assetPath, t)}
                  </span>
                </span>
              </button>

              <div className={styles.historyBadges}>
                {entry.state === "failed" && (
                  <span className={`${styles.historyBadge} ${styles.historyBadgeError}`}>
                    {t("history.badge.failed")}
                  </span>
                )}
                {entry.state === "completed" && !entry.changed && (
                  <span className={styles.historyBadge}>
                    {t("history.badge.unchanged")}
                  </span>
                )}
                {!entry.snapshot && (
                  <span className={`${styles.historyBadge} ${styles.historyBadgeWarn}`}>
                    {t("history.badge.no_snapshot")}
                  </span>
                )}
                {entry.chainBroken && (
                  <span className={`${styles.historyBadge} ${styles.historyBadgeWarn}`}>
                    {t("history.badge.chain_broken")}
                  </span>
                )}
                {driftedAfter && (
                  <span className={`${styles.historyBadge} ${styles.historyBadgeWarn}`}>
                    {t("history.badge.drifted_after")}
                  </span>
                )}
              </div>

              {isOpen && (
                <EntryDetail
                  entry={entry}
                  revertability={data?.revert[entry.id]}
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

/** 続いた Unity の窓の操作（成功したもの）を1つにまとめる。inputs はまとめた件数（0 はふつうの行） */
function groupWindowInputs(entries: HistoryEntry[]): { entry: HistoryEntry; inputs: number }[] {
  const out: { entry: HistoryEntry; inputs: number }[] = [];
  for (const entry of entries) {
    const input = entry.job === "editor-window-input" && entry.state === "completed" && !entry.snapshot;
    const last = out[out.length - 1];
    if (input && last && last.inputs > 0) last.inputs++;
    else out.push({ entry, inputs: input ? 1 : 0 });
  }
  return out;
}

/**
 * 操作の種類の前置き（「値の編集: 」など）。辞書に無い種類は前置きを出さない
 * （キーがそのまま画面に出ていた。`history.job.scene-save: …`）
 */
function jobLabel(job: string, t: (key: MessageKey) => string): string {
  const key = `history.job.${job}` as MessageKey;
  const label = t(key);
  return label === key ? "" : `${label}: `;
}
