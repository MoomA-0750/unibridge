"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ApiError,
  fetchFileList,
  fileDownloadUrl,
  submitAssetDuplicateJob,
  submitPackageImportJob,
} from "@/lib/api";
import { UiError } from "@/lib/i18n";
import { awaitJobDone, awaitJobResult } from "@/lib/jobs";
import { notifyAssetsChanged } from "@/lib/assets-changed";
import { uploadFile } from "@/lib/upload";
import type { FileEntry } from "@/lib/types";
import { ErrorNotice } from "./ErrorNotice";
import { PanelActivity } from "./PanelActivity";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

function formatSize(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${value.toFixed(1)} ${units[i]}`;
}

/** プロジェクトの現在のディレクトリを一覧表示・アップロード・ダウンロードするパネル本体 */
export function FileBrowser({
  projectId,
  initialPath = "",
  onPathChange,
}: {
  projectId: string;
  /**
   * 最初に開く場所（プロジェクトルートからの相対パス）。
   * 保存したレイアウトを呼び出した時に、**そのパネルが見ていた場所**まで戻すために使う
   * （複数枚開ける以上、全部ルートに戻ると同じ名前のタブが並ぶ）。
   */
  initialPath?: string;
  /**
   * 見ている場所が変わったときに呼ぶ。タブの名前に出すために使っている
   * （このパネルは複数枚開けるので、どれがどこを見ているかがタブから分かる必要がある）
   */
  onPathChange?: (path: string) => void;
}) {
  const t = useT();
  // プロジェクトルートからの相対パス。空文字はルート
  const [currentPath, setCurrentPath] = useState(initialPath);
  // projectIdが変わった時にルートへ戻す。Effectではなくレンダー中に前回値と
  // 比較して調整する（Reactの「propが変わったらstateをリセットする」推奨パターン）
  const [prevProjectId, setPrevProjectId] = useState(projectId);
  if (projectId !== prevProjectId) {
    setPrevProjectId(projectId);
    setCurrentPath("");
  }
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  // 取り込み中のファイル名。ジョブは直列なので同時に1つだけ
  const [importing, setImporting] = useState<string | null>(null);
  const [importFailure, setImportFailure] = useState<string | null>(null);
  const [importDone, setImportDone] = useState<string | null>(null);

  const load = useCallback(async (path: string) => {
    setError(null);
    setEntries(null);
    try {
      const res = await fetchFileList(path);
      setEntries(res.entries);
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => {
    // ディレクトリ移動のたびのデータ取得。eslint-config-nextの
    // `set-state-in-effect`は標準的な「fetch on effect」パターンも
    // 一律で検知するため無効化する
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(currentPath);
    // ★プロジェクトが変わったら、場所が同じ（ルートのまま）でも読み直す。読み直さず、
    //   切り替えた先で前のプロジェクトの中身を出したままだった
  }, [load, currentPath, projectId]);

  useEffect(() => {
    onPathChange?.(currentPath);
  }, [currentPath, onPathChange]);

  const openDirectory = (entry: FileEntry) => {
    if (entry.type !== "directory") return;
    setCurrentPath(entry.path);
  };

  const breadcrumbs = currentPath === "" ? [] : currentPath.split("/");

  const goToBreadcrumb = (index: number) => {
    setCurrentPath(breadcrumbs.slice(0, index + 1).join("/"));
  };

  const handleUpload = async (fileList: FileList | null) => {
    const file = fileList?.[0];
    if (!file) return;

    const targetPath = currentPath ? `${currentPath}/${file.name}` : file.name;
    setUploading(true);
    setUploadProgress(0);
    setError(null);
    try {
      await uploadFile(targetPath, file, setUploadProgress);
      await load(currentPath);
    } catch (e) {
      setError(e);
    } finally {
      setUploading(false);
    }
  };

  /**
   * .unitypackage を取り込む。改変はアバター本体と衣装の取り込みから始まるので、
   * アップロードしたものをその場で取り込めるようにする
   */
  const importPackage = async (entry: FileEntry) => {
    if (importing) return;
    setImporting(t("files.importing", { name: entry.name }));
    setError(null);
    setImportFailure(null);
    setImportDone(null);
    try {
      const res = await submitPackageImportJob(entry.path);
      // zip は中の .unitypackage ごとにジョブが積まれる。**積んだ順に**終わりを待つ
      const jobs = res.jobs ?? [{ id: res.id, name: entry.name }];
      for (let i = 0; i < jobs.length; i++) {
        if (jobs.length > 1) {
          setImporting(t("files.importing_many", { name: jobs[i].name, n: i + 1, total: jobs.length }));
        }
        await awaitJobDone(jobs[i].id, "files.import_failed");
      }
      setImportDone(
        jobs.length > 1
          ? t("files.imported_many", { name: entry.name, count: jobs.length })
          : t("files.imported", { name: entry.name }),
      );
      notifyAssetsChanged();
      await load(currentPath);
    } catch (e) {
      // 入口で断られた（コード付き）・こちらで書いた文面は、訳して出す側へ。
      // Unityの中で落ちたものは理由の英語をそのまま添え、ログへの導線を付ける
      if (e instanceof ApiError || e instanceof UiError) {
        setError(e);
      } else {
        setImportFailure(
          e instanceof Error && e.message
            ? `${t("files.import_failed", { name: entry.name })}: ${e.message}`
            : t("files.import_failed", { name: entry.name }),
        );
      }
    } finally {
      setImporting(null);
    }
  };

  /**
   * アセットを同じ場所に複製する。ツールがファイル保存の画面で新しいアセットを作らせる場面
   * （表情の新しい Clip など）では、既存を複製してから割り当てる
   */
  const duplicate = async (entry: FileEntry) => {
    if (importing) return;
    setImporting(t("files.duplicating", { name: entry.name }));
    // 前の操作の失敗を残したまま進めない（今の状態と食い違う）
    setError(null);
    setImportFailure(null);
    setImportDone(null);
    try {
      const job = await submitAssetDuplicateJob(entry.path);
      const res = await awaitJobResult<{ source: string; path: string }>(job.id, "files.duplicate_failed");
      const newName = res?.path.split("/").pop() ?? "";
      setImportDone(t("files.duplicated", { name: entry.name, newName }));
      notifyAssetsChanged();
      await load(currentPath);
    } catch (e) {
      setError(e);
    } finally {
      setImporting(null);
    }
  };

  // .meta は出さない（Unity が1ファイルごとに作る管理用のファイルで、全部並ぶと一覧が倍になる）
  const shown = entries?.filter((e) => !(e.type === "file" && e.name.endsWith(".meta"))) ?? null;

  return (
    <div className={styles.fileBrowser}>
      <div className={styles.fileBrowserToolbar}>
        <nav className={styles.breadcrumbs}>
          <button type="button" onClick={() => setCurrentPath("")}>
            {t("files.project_root")}
          </button>
          {breadcrumbs.map((seg, i) => (
            <span key={i}>
              {" / "}
              <button type="button" onClick={() => goToBreadcrumb(i)}>
                {seg}
              </button>
            </span>
          ))}
        </nav>

        <label className={styles.uploadButton}>
          {t("files.upload")}
          <input
            type="file"
            onChange={(e) => void handleUpload(e.target.files)}
            disabled={uploading}
            hidden
          />
        </label>
      </div>

      {uploading && (
        <div className={styles.uploadProgress}>
          <div
            className={styles.uploadProgressBar}
            style={{ width: `${Math.round(uploadProgress * 100)}%` }}
          />
          <span>{Math.round(uploadProgress * 100)}%</span>
        </div>
      )}

      <PanelActivity
        running={importing !== null}
        runningLabel={importing ?? undefined}
        failure={importFailure}
      />
      {importDone && <p className={styles.structuralAddNotice}>{importDone}</p>}

      {error ? (
        <ErrorNotice error={error} onRetry={() => void load(currentPath)} />
      ) : null}

      {!entries && !error && <p className={styles.muted}>{t("common.loading")}</p>}

      {shown && shown.length === 0 && (
        <p className={styles.muted}>{t("files.empty")}</p>
      )}

      {shown && shown.length > 0 && (
        <ul className={styles.fileList}>
          {shown.map((entry) => (
            <li key={entry.path} className={styles.fileRow}>
              {entry.type === "directory" ? (
                <button
                  type="button"
                  className={styles.fileRowButton}
                  onClick={() => openDirectory(entry)}
                >
                  📁 {entry.name}
                </button>
              ) : (
                <span className={styles.fileRowButton}>📄 {entry.name}</span>
              )}
              <span className={styles.fileRowMeta}>
                {entry.type === "file" && (
                  <>
                    <span>{formatSize(entry.size)}</span>
                    {/* zip は中の .unitypackage を取り込む（BOOTH の配布物はそのまま zip） */}
                    {/\.(unitypackage|zip)$/i.test(entry.name) && (
                      <button
                        type="button"
                        className={styles.fileDownloadLink}
                        disabled={importing !== null}
                        onClick={() => void importPackage(entry)}
                      >
                        {t("files.import")}
                      </button>
                    )}
                    {/* Unity のアセットだけ（Assets/ の下・.meta 以外）。写すだけだと GUID が重なるので Unity で複製する */}
                    {entry.path.startsWith("Assets/") && !entry.name.endsWith(".meta") && (
                      <button
                        type="button"
                        className={styles.fileDownloadLink}
                        disabled={importing !== null}
                        onClick={() => void duplicate(entry)}
                      >
                        {t("files.duplicate")}
                      </button>
                    )}
                    <a
                      className={styles.fileDownloadLink}
                      href={fileDownloadUrl(entry.path)}
                    >
                      {t("files.download")}
                    </a>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
