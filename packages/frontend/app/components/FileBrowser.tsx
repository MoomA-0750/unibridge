"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchAssetPreviews,
  fetchFileList,
  fileDownloadUrl,
  submitAssetDuplicateJob,
  placeDownload,
  copyProjectFile,
} from "@/lib/api";
import { awaitJobDone, awaitJobResult } from "@/lib/jobs";
import { toast } from "@/lib/toast";
import { notifyAssetsChanged } from "@/lib/assets-changed";
import { uploadFile } from "@/lib/upload";
import type { FileEntry } from "@/lib/types";
import { ErrorNotice } from "./ErrorNotice";
import { PanelActivity } from "./PanelActivity";
import { useT } from "../context/LocaleContext";
import { useOptionalHierarchy } from "../context/HierarchyContext";
import { LockButton } from "./UnityInspectorPanel";
import { PopupMenu, useContextMenuTrigger, type PopupItem } from "./PopupMenu";
import { FileIcon } from "./FileIcon";
import { startAssetDrag, useAssetDropTarget, type DraggedAsset } from "@/lib/asset-drag";
import { PackageImportDialog } from "./PackageImportDialog";
import styles from "../ui.module.css";
import { Icon } from "./Icon";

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


type ViewMode = "list" | "icons";
const VIEW_KEY = "unibridge.files.view";
const SIZE_KEY = "unibridge.files.iconSize";
const MIN_ICON = 48;
const MAX_ICON = 160;
/** これより広いパネルでは 2 カラム（左にフォルダの木）。狭いときは中身だけ（Unity の 1 カラム表示） */
const TWO_COLUMN_MIN_WIDTH = 560;

function readStored<T>(key: string, fallback: T, parse: (v: string) => T | null): T {
  try {
    const v = window.localStorage.getItem(key);
    if (v === null) return fallback;
    return parse(v) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 覚えられないだけ
  }
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i;

/** Unity のアセット（Inspector に出せる）か */
function isAssetPath(path: string): boolean {
  return path.startsWith("Assets/") || path.startsWith("Packages/");
}

function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

/** 左のフォルダの木（開いたところだけ読む） */
function FolderTree({
  path,
  depth,
  current,
  expanded,
  childrenOf,
  onToggle,
  onOpen,
}: {
  path: string;
  depth: number;
  current: string;
  expanded: Set<string>;
  childrenOf: Map<string, FileEntry[]>;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
}) {
  const dirs = childrenOf.get(path)?.filter((e) => e.type === "directory") ?? [];
  return (
    <ul className={styles.folderTree}>
      {dirs.map((d) => {
        const open = expanded.has(d.path);
        return (
          <li key={d.path}>
            <div
              className={d.path === current ? styles.folderTreeRowOn : styles.folderTreeRow}
              style={{ paddingLeft: 4 + depth * 12 }}
              {...FOLDER_DROP}
              data-drop-dir={d.path}
            >
              <button type="button" className={styles.folderTreeArrow} onClick={() => onToggle(d.path)} aria-label={d.name}>
                <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
              </button>
              <button type="button" className={styles.folderTreeName} onClick={() => onOpen(d.path)}>
                <FileIcon entry={d} /> {d.name}
              </button>
            </div>
            {open && (
              <FolderTree
                path={d.path}
                depth={depth + 1}
                current={current}
                expanded={expanded}
                childrenOf={childrenOf}
                onToggle={onToggle}
                onOpen={onOpen}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** フォルダに付ける受け口の印（落としたもの・ほかのプロジェクトのものを、そのフォルダへ追加する） */
const FOLDER_DROP = { "data-asset-drop": "", "data-asset-from": "download,project" } as const;

/** Hierarchy・Inspector へ運べるもの（Assets の下のファイル）。それ以外は null */
function draggableAsset(entry: FileEntry): DraggedAsset | null {
  return entry.type === "file" && entry.path.startsWith("Assets/") && !entry.name.endsWith(".meta")
    ? { path: entry.path, name: entry.name, from: "asset" }
    : null;
}

/** アイコン表示の1つ（右クリック・長押しで操作のメニュー） */
function IconTile({
  entry,
  size,
  selected,
  thumbnail,
  onActivate,
  onMenu,
}: {
  entry: FileEntry;
  size: number;
  selected: boolean;
  thumbnail: string | null;
  onActivate: () => void;
  onMenu: (x: number, y: number) => void;
}) {
  const trigger = useContextMenuTrigger(onMenu);
  return (
    <button
      type="button"
      className={selected ? styles.iconTileOn : styles.iconTile}
      style={{ width: size + 16 }}
      title={entry.name}
      {...(entry.type === "directory" ? { ...FOLDER_DROP, "data-drop-dir": entry.path } : {})}
      onContextMenu={trigger.onContextMenu}
      onPointerDown={(e) => {
        trigger.onPointerDown(e);
        startAssetDrag(e, draggableAsset(entry));
      }}
      onPointerMove={trigger.onPointerMove}
      onPointerUp={trigger.onPointerUp}
      onPointerCancel={trigger.onPointerCancel}
      onClick={() => {
        if (trigger.consumedLongPress()) return;
        onActivate();
      }}
    >
      <span className={styles.iconTileImage} style={{ width: size, height: size, fontSize: Math.round(size * 0.55) }}>
        {thumbnail ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={thumbnail} alt="" draggable={false} loading="lazy" />
        ) : (
          <FileIcon entry={entry} size={Math.round(size * 0.6)} />
        )}
      </span>
      <span className={styles.iconTileName}>{entry.name}</span>
    </button>
  );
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
  /** 取り込む画面を出しているもの */
  const [importTarget, setImportTarget] = useState<FileEntry | null>(null);
  /** ファイルパネルから落とされた .unitypackage・zip（落としたもの） */
  const [importDownloadTarget, setImportDownloadTarget] = useState<{ path: string; name: string } | null>(null);

  // --- 表示（リスト / アイコン）とアイコンの大きさ。ブラウザに覚えさせる -----------------
  const [view, setViewState] = useState<ViewMode>("list");
  const [iconSize, setIconSizeState] = useState(80);
  useEffect(() => {
    // 覚えた設定はマウント後に読む（サーバーの描画と食い違わないように）
    const timer = window.setTimeout(() => {
      setViewState(readStored<ViewMode>(VIEW_KEY, "list", (v) => (v === "icons" || v === "list" ? v : null)));
      setIconSizeState(
        readStored(SIZE_KEY, 80, (v) => {
          const n = Number(v);
          return Number.isFinite(n) ? Math.min(MAX_ICON, Math.max(MIN_ICON, n)) : null;
        }),
      );
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  const setView = (v: ViewMode) => {
    setViewState(v);
    writeStored(VIEW_KEY, v);
  };
  const setIconSize = (n: number) => {
    setIconSizeState(n);
    writeStored(SIZE_KEY, String(n));
  };

  // --- 2 カラム（パネルが広いときだけ左にフォルダの木） -----------------------------------
  const rootRef = useRef<HTMLDivElement>(null);
  const [twoColumn, setTwoColumn] = useState(false);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const update = () => setTwoColumn(el.clientWidth >= TWO_COLUMN_MIN_WIDTH);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [treeChildren, setTreeChildren] = useState<Map<string, FileEntry[]>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const loadTree = useCallback(async (dir: string) => {
    try {
      const res = await fetchFileList(dir);
      setTreeChildren((m) => new Map(m).set(dir, res.entries));
    } catch {
      // 木が読めないだけ（右の一覧は別に出る）
    }
  }, []);
  useEffect(() => {
    if (!twoColumn) return;
    // プロジェクトのいちばん上と、今いる場所までの親を開いておく
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadTree("");
    const parts = currentPath ? currentPath.split("/") : [];
    const chain = parts.map((_, i) => parts.slice(0, i + 1).join("/"));
    for (const dir of chain) void loadTree(dir);
    setExpanded((old) => {
      const next = new Set(old);
      for (const dir of chain) next.add(dir);
      return next;
    });
  }, [twoColumn, currentPath, projectId, loadTree]);
  const toggleTree = (dir: string) => {
    setExpanded((old) => {
      const next = new Set(old);
      if (next.has(dir)) next.delete(dir);
      else {
        next.add(dir);
        void loadTree(dir);
      }
      return next;
    });
  };

  // --- 選択と、選択への追従（南京錠） -------------------------------------------------
  // ★Unity と同じく、南京錠を掛けていなければ、ほかで選ばれたアセットの場所へ移って印を付ける。
  //   Hierarchy で物を選んだときは動かない（Unity の Project も動かない）
  //   ホーム画面（プロジェクト管理）には Hierarchy が無いので、そこでは追従しない
  const hierarchy = useOptionalHierarchy();
  const selectedAssetPath = hierarchy?.selectedAssetPath ?? null;
  const selectionKind = hierarchy?.selectionKind ?? null;
  const [selected, setSelected] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [followed, setFollowed] = useState<string | null>(null);
  if (!locked && selectionKind === "asset" && selectedAssetPath && selectedAssetPath !== followed) {
    setFollowed(selectedAssetPath);
    if (selectedAssetPath !== selected) {
      setSelected(selectedAssetPath);
      const dir = parentOf(selectedAssetPath);
      if (dir !== currentPath) setCurrentPath(dir);
    }
  }
  const choose = (entry: FileEntry) => {
    setSelected(entry.path);
    if (isAssetPath(entry.path)) {
      setFollowed(entry.path);
      hierarchy?.selectAsset(entry.path);
    }
  };

  // --- サムネイル（アイコン表示のときだけ頼む。作っている途中のものは少し待って頼み直す） ---------
  const [previews, setPreviews] = useState<Record<string, string>>({});
  useEffect(() => {
    if (view !== "icons" || !entries) return;
    let alive = true;
    let timer: number | undefined;
    let want = entries
      .filter((e) => e.type === "file" && isAssetPath(e.path) && !e.name.endsWith(".meta"))
      .map((e) => e.path);
    let tries = 0;
    const ask = async () => {
      if (!alive || want.length === 0) return;
      try {
        const res = await fetchAssetPreviews(want);
        if (!alive) return;
        setPreviews((old) => ({ ...old, ...res.previews }));
        want = res.pending;
      } catch {
        return; // 絵が無いだけ（種類の目印のまま）
      }
      if (want.length > 0 && ++tries < 8) timer = window.setTimeout(() => void ask(), 1500);
    };
    void ask();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [view, entries]);

  // --- 操作のメニュー（アイコン表示の右クリック・長押し） -----------------------------------
  const [menu, setMenu] = useState<{ entry: FileEntry; x: number; y: number } | null>(null);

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
  /** 取り込みは、先に中身を選ぶ画面から（Unity の「Import Unity Package」と同じ） */
  const importPackage = (entry: FileEntry) => {
    setImportDone(null);
    setImportFailure(null);
    setImportTarget(entry);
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

  /**
   * ファイルパネルから落とされた（落としたもの・ほかのプロジェクトのもの）。落としたフォルダへ写し、
   * Unity に読み込ませる。.unitypackage・zip（落としたもの）は取り込む画面を出す（Unity と同じ）
   */
  const dropRef = useAssetDropTarget<HTMLDivElement>((d, target) => {
    const dest = target.closest("[data-drop-dir]")?.getAttribute("data-drop-dir") ?? currentPath;
    const { asset } = d;
    if (asset.from === "download" && /\.(unitypackage|zip)$/i.test(asset.name)) {
      setImportDownloadTarget({ path: asset.path, name: asset.name });
      return;
    }
    void (async () => {
      setImporting(t("files.adding", { name: asset.name }));
      setError(null);
      setImportFailure(null);
      setImportDone(null);
      try {
        const res =
          asset.from === "download"
            ? await placeDownload(asset.path, { project: projectId, dest })
            : await copyProjectFile(asset.project ?? "", asset.path, { project: projectId, dest });
        await load(currentPath);
        if (res.refreshJob) {
          setImporting(t("files.refreshing", { name: asset.name }));
          await awaitJobDone(res.refreshJob, "files.refresh_failed");
        }
        notifyAssetsChanged();
        toast(t("files.added", { name: asset.name, path: res.path }));
      } catch (e) {
        setError(e);
      } finally {
        setImporting(null);
      }
    })();
  });

  // .meta は出さない（Unity が1ファイルごとに作る管理用のファイルで、全部並ぶと一覧が倍になる）
  const shown = entries?.filter((e) => !(e.type === "file" && e.name.endsWith(".meta"))) ?? null;

  const actionsOf = (entry: FileEntry): PopupItem[] => {
    const items: PopupItem[] = [];
    if (entry.type !== "file") return items;
    if (/\.(unitypackage|zip)$/i.test(entry.name))
      items.push({ key: "import", label: t("files.import"), disabled: importing !== null, onSelect: () => void importPackage(entry) });
    if (entry.path.startsWith("Assets/"))
      items.push({ key: "dup", label: t("files.duplicate"), disabled: importing !== null, onSelect: () => void duplicate(entry) });
    items.push({ key: "dl", label: t("files.download"), onSelect: () => window.open(fileDownloadUrl(entry.path), "_blank") });
    return items;
  };

  /**
   * アイコン表示の絵。Unity のアセットは Unity が作ったサムネイル（AssetPreview）、Unity の外の画像は
   * そのまま出す。★画像ファイルをそのまま出すと1枚数 MB あり、フォルダを開くたびに重かった
   */
  const thumbnailOf = (entry: FileEntry): string | null => {
    if (entry.type !== "file") return null;
    if (isAssetPath(entry.path)) return previews[entry.path] ?? null;
    return IMAGE_EXT.test(entry.name) ? fileDownloadUrl(entry.path) : null;
  };

  const content = (
    <>
      {!entries && !error && <p className={styles.muted}>{t("common.loading")}</p>}

      {shown && shown.length === 0 && <p className={styles.muted}>{t("files.empty")}</p>}

      {shown && shown.length > 0 && view === "icons" && (
        <div className={styles.iconGrid}>
          {shown.map((entry) => (
            <IconTile
              key={entry.path}
              entry={entry}
              size={iconSize}
              selected={entry.path === selected}
              thumbnail={thumbnailOf(entry)}
              onActivate={() => (entry.type === "directory" ? openDirectory(entry) : choose(entry))}
              onMenu={(x, y) => {
                choose(entry);
                if (entry.type === "file") setMenu({ entry, x, y });
              }}
            />
          ))}
        </div>
      )}

      {shown && shown.length > 0 && view === "list" && (
        <ul className={styles.fileList}>
          {shown.map((entry) => (
            <li
              key={entry.path}
              className={entry.path === selected ? styles.fileRowOn : styles.fileRow}
              {...(entry.type === "directory" ? { ...FOLDER_DROP, "data-drop-dir": entry.path } : {})}
            >
              <button
                type="button"
                className={styles.fileRowButton}
                onPointerDown={(e) => startAssetDrag(e, draggableAsset(entry))}
                onClick={() => (entry.type === "directory" ? openDirectory(entry) : choose(entry))}
              >
                <FileIcon entry={entry} /> {entry.name}
              </button>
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
                    <a className={styles.fileDownloadLink} href={fileDownloadUrl(entry.path)}>
                      {t("files.download")}
                    </a>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );

  return (
    <div
      className={styles.fileBrowser}
      ref={(el) => {
        rootRef.current = el;
        dropRef(el);
      }}
      {...FOLDER_DROP}
      data-drop-dir={currentPath}
    >
      {importDownloadTarget && (
        <PackageImportDialog
          source="download"
          path={importDownloadTarget.path}
          name={importDownloadTarget.name}
          onClose={() => setImportDownloadTarget(null)}
          onImported={() => void load(currentPath)}
        />
      )}
      {importTarget && (
        <PackageImportDialog
          source="project"
          path={importTarget.path}
          name={importTarget.name}
          onClose={() => setImportTarget(null)}
          onImported={() => void load(currentPath)}
        />
      )}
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

        <span className={styles.fileViewControls}>
          {view === "icons" && (
            <input
              type="range"
              min={MIN_ICON}
              max={MAX_ICON}
              step={4}
              value={iconSize}
              aria-label={t("files.icon_size")}
              title={t("files.icon_size")}
              onChange={(e) => setIconSize(Number(e.target.value))}
            />
          )}
          <span className={styles.segmented} role="radiogroup" aria-label={t("files.view")}>
            <button
              type="button"
              role="radio"
              aria-checked={view === "list"}
              className={view === "list" ? styles.segmentOn : styles.segment}
              onClick={() => setView("list")}
            >
              {t("files.view_list")}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={view === "icons"}
              className={view === "icons" ? styles.segmentOn : styles.segment}
              onClick={() => setView("icons")}
            >
              {t("files.view_icons")}
            </button>
          </span>
          <label className={styles.uploadButton}>
            {t("files.upload")}
            <input type="file" onChange={(e) => void handleUpload(e.target.files)} disabled={uploading} hidden />
          </label>
          <LockButton locked={locked} onToggle={() => setLocked((v) => !v)} />
        </span>
      </div>

      {uploading && (
        <div className={styles.uploadProgress}>
          <div className={styles.uploadProgressBar} style={{ width: `${Math.round(uploadProgress * 100)}%` }} />
          <span>{Math.round(uploadProgress * 100)}%</span>
        </div>
      )}

      <PanelActivity running={importing !== null} runningLabel={importing ?? undefined} failure={importFailure} />
      {importDone && <p className={styles.structuralAddNotice}>{importDone}</p>}

      {error ? <ErrorNotice error={error} onRetry={() => void load(currentPath)} /> : null}

      {twoColumn ? (
        <div className={styles.fileColumns}>
          <div className={styles.fileTreePane}>
            <button
              type="button"
              className={currentPath === "" ? styles.folderTreeRowOn : styles.folderTreeRow}
              onClick={() => setCurrentPath("")}
            >
              {t("files.project_root")}
            </button>
            <FolderTree
              path=""
              depth={0}
              current={currentPath}
              expanded={expanded}
              childrenOf={treeChildren}
              onToggle={toggleTree}
              onOpen={(p) => setCurrentPath(p)}
            />
          </div>
          <div className={styles.fileContentPane}>{content}</div>
        </div>
      ) : (
        content
      )}

      {menu && <PopupMenu items={actionsOf(menu.entry)} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
    </div>
  );
}
