"use client";

import { useCallback, useEffect, useState } from "react";
import {
  deleteDownload,
  extractDownload,
  fetchDownloadFiles,
  placeDownload,
  submitPackageImportJob,
} from "@/lib/api";
import { awaitJobDone } from "@/lib/jobs";
import { notifyAssetsChanged } from "@/lib/assets-changed";
import type { FileEntry } from "@/lib/types";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import { FileIcon } from "./FileIcon";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// 落としたもの（画面の中のブラウザで落とした、サーバーにあるファイル）を見て回る
//
// BOOTH の配布物は zip で、中に .unitypackage と説明書・テクスチャが入っている。
// zip は展開せずに中を見られる（どれが本体か分かる）。必要なら展開して、
// .unitypackage は「取り込む」、それ以外（テクスチャなど）は「プロジェクトに置く」
// ---------------------------------------------------------------------------

function formatBytes(n: number | null): string {
  if (n === null) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

const isZip = (e: FileEntry) => e.type === "file" && /\.zip$/i.test(e.name);
const isPackage = (e: FileEntry) => e.type === "file" && /\.unitypackage$/i.test(e.name);

/** `a/b.zip!/c/d` → 区切りの一覧（パンくず） */
function crumbsOf(path: string): { label: string; path: string }[] {
  const out: { label: string; path: string }[] = [];
  const [outer, inner] = path.split("!/");
  let acc = "";
  for (const part of outer.split("/").filter(Boolean)) {
    acc = acc ? `${acc}/${part}` : part;
    out.push({ label: part, path: /\.zip$/i.test(part) && inner !== undefined ? `${acc}!/` : acc });
  }
  if (inner !== undefined) {
    let accIn = "";
    for (const part of inner.split("/").filter(Boolean)) {
      accIn = accIn ? `${accIn}/${part}` : part;
      out.push({ label: part, path: `${outer}!/${accIn}` });
    }
  }
  return out;
}

export function DownloadsPanel({
  canImport,
  projectName,
}: {
  /** 取り込み（Unity を使う）を出すか。エディターの画面だけ */
  canImport: boolean;
  /** 置く先・取り込む先のプロジェクト（開いていなければ null。置くのも出さない） */
  projectName: string | null;
}) {
  const t = useT();
  const [path, setPath] = useState("");
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** 消すを1回押したもの（もう一度押すと消す） */
  const [armed, setArmed] = useState<string | null>(null);
  const inZip = path.includes("!/");
  const zipPath = inZip ? path.split("!/")[0] : null;

  const load = useCallback(async (p: string) => {
    try {
      const res = await fetchDownloadFiles(p);
      setEntries(res.entries);
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);

  // 落としている間に増えるので、見ている場所を数秒おきに読み直す（zip の中は変わらない）
  useEffect(() => {
    const first = window.setTimeout(() => void load(path), 0);
    const id = inZip ? undefined : window.setInterval(() => void load(path), 3000);
    return () => {
      window.clearTimeout(first);
      if (id) window.clearInterval(id);
    };
  }, [path, inZip, load]);

  const open = (e: FileEntry) => {
    setArmed(null);
    if (e.type === "directory") setPath(e.path);
    else if (isZip(e) && !inZip) setPath(`${e.path}!/`);
  };

  const run = async (key: string, work: () => Promise<string | null>) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    setArmed(null);
    try {
      setNotice(await work());
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
      void load(path);
    }
  };

  const importEntry = (e: FileEntry) =>
    run(e.path, async () => {
      const placed = await placeDownload(e.path);
      setNotice(t("browser.importing", { name: e.name }));
      const res = await submitPackageImportJob(placed.path);
      const jobs = res.jobs ?? [{ id: res.id, name: e.name }];
      for (let i = 0; i < jobs.length; i++) {
        if (jobs.length > 1) setNotice(t("files.importing_many", { name: jobs[i].name, n: i + 1, total: jobs.length }));
        await awaitJobDone(jobs[i].id, "files.import_failed");
      }
      notifyAssetsChanged();
      return jobs.length > 1
        ? t("files.imported_many", { name: e.name, count: jobs.length })
        : t("browser.imported", { name: e.name });
    });

  const placeEntry = (e: FileEntry) =>
    run(e.path, async () => {
      const placed = await placeDownload(e.path);
      notifyAssetsChanged();
      return t("browser.placed", { name: e.name, path: placed.path });
    });

  const extract = (zip: string, name: string) =>
    run(zip, async () => {
      const res = await extractDownload(zip);
      setPath(res.path);
      return t("downloads.extracted", { name });
    });

  const remove = (e: FileEntry) => {
    if (armed !== e.path) {
      setArmed(e.path);
      return;
    }
    void run(e.path, async () => {
      await deleteDownload(e.path);
      return null;
    });
  };

  const btn = `${styles.button} ${styles.buttonSm}`;

  return (
    <div className={styles.downloadsPanel}>
      <div className={styles.downloadsBar}>
        <nav className={styles.breadcrumbs}>
          <button type="button" onClick={() => setPath("")}>
            {t("panel.downloads")}
          </button>
          {crumbsOf(path).map((c) => (
            <span key={c.path}>
              {" / "}
              <button type="button" onClick={() => setPath(c.path)}>
                {c.label}
              </button>
            </span>
          ))}
        </nav>
        {inZip && zipPath && (
          <button
            type="button"
            className={`${btn} ${styles.buttonPrimary}`}
            disabled={busy !== null}
            onClick={() => void extract(zipPath, zipPath.split("/").pop() ?? zipPath)}
          >
            {t("downloads.extract")}
          </button>
        )}
      </div>
      <p className={styles.muted}>
        {projectName ? t("downloads.target", { name: projectName }) : t("downloads.no_project")}
      </p>
      {inZip && <p className={styles.muted}>{t("downloads.in_zip")}</p>}
      {error !== null && <ErrorNotice error={error} />}
      {notice && <p className={styles.muted}>{notice}</p>}
      {entries !== null && entries.length === 0 && !error && (
        <p className={styles.muted}>{path ? t("downloads.empty_folder") : t("downloads.empty")}</p>
      )}
      <ul className={styles.downloadsList}>
        {(entries ?? []).map((e) => (
          <li key={e.path} className={styles.downloadsRow}>
            <button
              type="button"
              className={styles.downloadsName}
              onClick={() => open(e)}
              disabled={e.type === "file" && !(isZip(e) && !inZip)}
              title={e.name}
            >
              <FileIcon entry={e} />
              <span>{e.name}</span>
            </button>
            <span className={styles.downloadsSize}>{formatBytes(e.size)}</span>
            {!inZip && (
              <span className={styles.downloadsActions}>
                {canImport && projectName && (isPackage(e) || isZip(e)) && (
                  <button type="button" className={`${btn} ${styles.buttonPrimary}`} disabled={busy !== null} onClick={() => void importEntry(e)}>
                    {t("browser.import")}
                  </button>
                )}
                {isZip(e) && (
                  <button type="button" className={btn} disabled={busy !== null} onClick={() => void extract(e.path, e.name)}>
                    {t("downloads.extract")}
                  </button>
                )}
                {projectName && (!canImport || (!isZip(e) && !isPackage(e))) && (
                  <button type="button" className={btn} disabled={busy !== null} onClick={() => void placeEntry(e)}>
                    {t("browser.place")}
                  </button>
                )}
                <button
                  type="button"
                  className={armed === e.path ? `${btn} ${styles.buttonDanger}` : btn}
                  disabled={busy !== null}
                  onClick={() => remove(e)}
                >
                  {armed === e.path ? t("downloads.delete_confirm") : t("browser.delete")}
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
