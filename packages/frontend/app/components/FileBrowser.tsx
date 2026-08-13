"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchFileList, fileDownloadUrl } from "@/lib/api";
import { uploadFile } from "@/lib/upload";
import type { FileEntry } from "@/lib/types";
import { ErrorNotice } from "./ErrorNotice";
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
  }, [load, currentPath]);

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

      {error ? (
        <ErrorNotice error={error} onRetry={() => void load(currentPath)} />
      ) : null}

      {!entries && !error && <p className={styles.muted}>{t("common.loading")}</p>}

      {entries && entries.length === 0 && (
        <p className={styles.muted}>{t("files.empty")}</p>
      )}

      {entries && entries.length > 0 && (
        <ul className={styles.fileList}>
          {entries.map((entry) => (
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
