"use client";

import { useCallback, useEffect, useState } from "react";
import {
  deleteDownload,
  extractDownload,
  fetchDownloadFiles,
  fetchProjectFiles,
  fetchProjects,
  placeDownload,
  setCurrentProject,
} from "@/lib/api";
import { notifyAssetsChanged } from "@/lib/assets-changed";
import { awaitJobDone } from "@/lib/jobs";
import type { FileEntry, Project } from "@/lib/types";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import { FileIcon } from "./FileIcon";
import { PackageImportDialog } from "./PackageImportDialog";
import { startAssetDrag, type DraggedAsset } from "@/lib/asset-drag";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// ファイル: 落としたもの（画面の中のブラウザで落とした、サーバーにあるファイル）と、
// すべてのプロジェクトの中を見て回る
//
// BOOTH の配布物は zip で、中に .unitypackage と説明書・テクスチャが入っている。
// zip は展開せずに中を見られる（どれが本体か分かる）。必要なら展開して、
// .unitypackage は「取り込む」、それ以外（テクスチャなど）は「プロジェクトに追加」で
// 好きなプロジェクトの好きなフォルダへ写す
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

/** 見ている場所。空文字は落としたもの、それ以外はプロジェクトの id */
type Root = string;
const DOWNLOADS: Root = "";

/** 「追加」「取り込む」を押したあと、行き先のプロジェクト（とフォルダ）を選んでいる */
type Pick = { kind: "place" | "import"; entry: FileEntry };

export function DownloadsPanel({
  scope,
  current,
  onCurrentChange,
}: {
  /** editor: 開いているプロジェクトにだけ取り込む。manage: 取り込む先のプロジェクトを選ぶ（選んだものが「選択中」になる） */
  scope: "editor" | "manage";
  /** 開いている（選択中の）プロジェクト */
  current: Project | null;
  onCurrentChange?: (p: Project) => void;
}) {
  const t = useT();
  const [root, setRoot] = useState<Root>(DOWNLOADS);
  const [path, setPath] = useState("");
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** 消すを1回押したもの（もう一度押すと消す） */
  const [armed, setArmed] = useState<string | null>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  /** 取り込む画面を出しているもの */
  const [importTarget, setImportTarget] = useState<FileEntry | null>(null);
  const inZip = root === DOWNLOADS && path.includes("!/");
  const zipPath = inZip ? path.split("!/")[0] : null;

  useEffect(() => {
    fetchProjects()
      .then((r) => setProjects(r.projects))
      .catch(setError);
  }, []);

  const load = useCallback(async (r: Root, p: string) => {
    try {
      const res = r === DOWNLOADS ? await fetchDownloadFiles(p) : await fetchProjectFiles(r, p);
      setEntries(res.entries);
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);

  // 落としている間に増えるので、見ている場所を数秒おきに読み直す（zip の中は変わらない）
  useEffect(() => {
    const first = window.setTimeout(() => void load(root, path), 0);
    const id = inZip ? undefined : window.setInterval(() => void load(root, path), 3000);
    return () => {
      window.clearTimeout(first);
      if (id) window.clearInterval(id);
    };
  }, [root, path, inZip, load]);

  const go = (r: Root, p: string) => {
    setArmed(null);
    if (r !== root) {
      setEntries(null);
      setNotice(null);
    }
    setRoot(r);
    setPath(p);
  };

  const open = (e: FileEntry) => {
    if (e.type === "directory") go(root, e.path);
    else if (isZip(e) && root === DOWNLOADS && !inZip) go(root, `${e.path}!/`);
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
      void load(root, path);
    }
  };

  /** 開いているプロジェクトへ取り込む（写さずに、落としたものから直接）。先に中身を選ぶ画面を出す */
  const importInto = (e: FileEntry) => {
    setNotice(null);
    setImportTarget(e);
  };

  const startPick = (kind: Pick["kind"], e: FileEntry) => {
    setNotice(null);
    setPick({ kind, entry: e });
    const target = current?.id ?? projects[0]?.id;
    if (target) go(target, kind === "place" ? "Assets" : "");
  };

  const cancelPick = () => {
    setPick(null);
    go(DOWNLOADS, "");
  };

  const confirmPick = async () => {
    if (!pick || root === DOWNLOADS) return;
    const { kind, entry } = pick;
    const project = projects.find((p) => p.id === root);
    if (!project) return;
    const dest = path;
    setPick(null);
    if (kind === "place") {
      await run(entry.path, async () => {
        const placed = await placeDownload(entry.path, { project: project.id, dest });
        // 開いているプロジェクトなら、Unity が読み込み終わるのを待つ（写しただけでは Unity は気づかない）
        if (placed.refreshJob) {
          setNotice(t("files.refreshing", { name: entry.name }));
          await awaitJobDone(placed.refreshJob, "files.refresh_failed");
        }
        if (project.id === current?.id) notifyAssetsChanged();
        return t("downloads.added", { name: entry.name, project: project.name, path: placed.path });
      });
      void load(root, dest);
      return;
    }
    // 取り込みは選択中のプロジェクトの Unity で行うので、選んだプロジェクトを選択中にする
    if (project.id !== current?.id) {
      try {
        const res = await setCurrentProject(project.id);
        onCurrentChange?.(res.current ?? project);
      } catch (e) {
        setError(e);
        return;
      }
    }
    go(DOWNLOADS, "");
    importInto(entry);
  };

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

  /**
   * 運べるもの。開いているプロジェクトのアセットは Hierarchy・Inspector へ、落としたもの・ほかの
   * プロジェクトのものは Project パネルのフォルダへ（追加・取り込み）。zip の中はまだ運べない
   */
  const dragOf = (e: FileEntry): DraggedAsset | null => {
    if (inZip || pick) return null;
    if (root === DOWNLOADS) return { path: e.path, name: e.name, from: "download" };
    if (root === current?.id)
      return e.type === "file" && e.path.startsWith("Assets/") ? { path: e.path, name: e.name, from: "asset" } : null;
    return { path: e.path, name: e.name, from: "project", project: root };
  };

  const btn = `${styles.button} ${styles.buttonSm}`;
  const rootName = root === DOWNLOADS ? t("downloads.root") : (projects.find((p) => p.id === root)?.name ?? root);
  const pickProject = pick && root !== DOWNLOADS ? projects.find((p) => p.id === root) : null;

  return (
    <div className={styles.downloadsPanel}>
      {importTarget && (
        <PackageImportDialog
          source="download"
          path={importTarget.path}
          name={importTarget.name}
          onClose={() => setImportTarget(null)}
        />
      )}
      {pick && (
        <div className={styles.downloadsPick}>
          <p>
            {pick.kind === "place"
              ? t("downloads.pick_place", { name: pick.entry.name })
              : t("downloads.pick_import", { name: pick.entry.name })}
          </p>
          <div className={styles.downloadsPickActions}>
            <button
              type="button"
              className={`${btn} ${styles.buttonPrimary}`}
              disabled={!pickProject || busy !== null}
              onClick={() => void confirmPick()}
            >
              {pick.kind === "place"
                ? t("downloads.add_here", { place: path ? `${pickProject?.name ?? ""}/${path}` : (pickProject?.name ?? "") })
                : t("downloads.import_here", { name: pickProject?.name ?? "" })}
            </button>
            <button type="button" className={btn} onClick={cancelPick}>
              {t("downloads.cancel")}
            </button>
          </div>
          {pick.kind === "import" && pickProject && pickProject.id !== current?.id && (
            <p className={styles.muted}>{t("downloads.import_selects")}</p>
          )}
        </div>
      )}
      <div className={styles.downloadsBar}>
        <select
          className={`${styles.field} ${styles.downloadsRoot}`}
          value={root}
          aria-label={t("downloads.place_label")}
          onChange={(e) => go(e.target.value, pick?.kind === "place" && e.target.value ? "Assets" : "")}
        >
          {!pick && <option value={DOWNLOADS}>{t("downloads.root")}</option>}
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {p.id === current?.id ? ` ${t("downloads.current_mark")}` : ""}
            </option>
          ))}
        </select>
        <nav className={styles.breadcrumbs}>
          <button type="button" onClick={() => go(root, "")}>
            {rootName}
          </button>
          {crumbsOf(path).map((c) => (
            <span key={c.path}>
              {" / "}
              <button type="button" onClick={() => go(root, c.path)}>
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
      {inZip && <p className={styles.muted}>{t("downloads.in_zip")}</p>}
      {error !== null && <ErrorNotice error={error} />}
      {notice && <p className={styles.muted}>{notice}</p>}
      {entries !== null && entries.length === 0 && !error && (
        <p className={styles.muted}>
          {path || root !== DOWNLOADS ? t("downloads.empty_folder") : t("downloads.empty")}
        </p>
      )}
      <ul className={styles.downloadsList}>
        {(entries ?? [])
          // 行き先を選んでいる間はフォルダだけ
          .filter((e) => !pick || e.type === "directory")
          .map((e) => (
            <li key={e.path} className={styles.downloadsRow}>
              <button
                type="button"
                className={styles.downloadsName}
                // 開いているプロジェクトの Assets の下のものは、Hierarchy・Inspector へ運べる
                onPointerDown={(ev) => startAssetDrag(ev, dragOf(e))}
                onClick={() => open(e)}
                disabled={e.type === "file" && !(isZip(e) && root === DOWNLOADS && !inZip)}
                title={e.name}
              >
                <FileIcon entry={e} />
                <span>{e.name}</span>
              </button>
              <span className={styles.downloadsSize}>{formatBytes(e.size)}</span>
              {root === DOWNLOADS && !inZip && !pick && (
                <span className={styles.downloadsActions}>
                  {(isPackage(e) || isZip(e)) &&
                    (scope === "editor" ? (
                      current && (
                        <button
                          type="button"
                          className={`${btn} ${styles.buttonPrimary}`}
                          disabled={busy !== null}
                          onClick={() => void importInto(e)}
                        >
                          {t("browser.import")}
                        </button>
                      )
                    ) : (
                      <button
                        type="button"
                        className={`${btn} ${styles.buttonPrimary}`}
                        disabled={busy !== null || projects.length === 0}
                        onClick={() => startPick("import", e)}
                      >
                        {t("downloads.import_to")}
                      </button>
                    ))}
                  {isZip(e) && (
                    <button type="button" className={btn} disabled={busy !== null} onClick={() => void extract(e.path, e.name)}>
                      {t("downloads.extract")}
                    </button>
                  )}
                  <button
                    type="button"
                    className={btn}
                    disabled={busy !== null || projects.length === 0}
                    onClick={() => startPick("place", e)}
                  >
                    {t("downloads.add_to")}
                  </button>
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
