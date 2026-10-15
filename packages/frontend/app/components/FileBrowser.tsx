"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLeaveWarning } from "@/lib/use-leave-warning";
import {
  fetchAssetPreviews,
  fetchFileList,
  fileDownloadUrl,
  submitAssetDuplicateJob,
  placeDownload,
  copyProjectFile,
  submitAssetOp,
  type AssetOp,
} from "@/lib/api";
import { awaitJobDone, awaitJobResult } from "@/lib/jobs";
import type { MessageKey } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { notifyAssetsChanged } from "@/lib/assets-changed";
import { uploadFile } from "@/lib/upload";
import type { FileEntry } from "@/lib/types";
import { ErrorNotice } from "./ErrorNotice";
import { PanelActivity } from "./PanelActivity";
import { useT } from "../context/LocaleContext";
import { useOptionalHierarchy } from "../context/HierarchyContext";
import { onUnityPing } from "@/lib/events";
import { LockButton } from "./UnityInspectorPanel";
import { PopupMenu, useContextMenuTrigger, type PopupItem } from "./PopupMenu";
import { FileIcon } from "./FileIcon";
import { startAssetDrag, useAssetDropTarget, type DraggedAsset } from "@/lib/asset-drag";
import { modsOf, useMultiSelect, useTwoFingerSelect, type ClickMods } from "@/lib/multi-select";
import { SelectionBar } from "./SelectionBar";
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

/** コピー・切り取りしたアセット（Project パネルどうしで共有。貼り付けで写す・動かす） */
let assetClipboard: { op: "copy" | "cut"; paths: string[] } | null = null;
function setAssetClipboard(v: typeof assetClipboard) {
  assetClipboard = v;
}

/** フォルダに付ける受け口の印（落としたもの・ほかのプロジェクトのものを、そのフォルダへ追加する） */
const FOLDER_DROP = { "data-asset-drop": "", "data-asset-from": "download,project,asset" } as const;

/** Hierarchy・Inspector へ運べるもの（Assets の下のファイル）。それ以外は null */
function draggableAsset(entry: FileEntry): DraggedAsset | null {
  // フォルダも運べる（Project の中のフォルダへ動かす）。Hierarchy は拡張子で断る
  return entry.path.startsWith("Assets/") && !entry.name.endsWith(".meta")
    ? { path: entry.path, name: entry.name, from: "asset" }
    : null;
}

/** 名前を変える欄（Unity と同じく、拡張子の前までを選んだ状態で出す。Enter・欄の外で決める、Esc でやめる） */
function RenameInput({ name, onCommit, onCancel }: { name: string; onCommit: (v: string) => void; onCancel: () => void }) {
  const done = useRef(false);
  return (
    <input
      className={`${styles.field} ${styles.fileRenameInput}`}
      defaultValue={name}
      autoFocus
      onFocus={(e) => {
        const dot = name.lastIndexOf(".");
        e.currentTarget.setSelectionRange(0, dot > 0 ? dot : name.length);
      }}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          done.current = true;
          onCommit(e.currentTarget.value.trim());
        } else if (e.key === "Escape") {
          done.current = true;
          onCancel();
        }
      }}
      onBlur={(e) => {
        if (!done.current) onCommit(e.currentTarget.value.trim());
      }}
    />
  );
}

/** リスト表示の行の頭の絵（サムネイルがあれば小さく、無ければ種類の目印） */
function RowIcon({ entry, thumbnail }: { entry: FileEntry; thumbnail: string | null }) {
  if (!thumbnail) return <FileIcon entry={entry} />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img className={styles.fileRowThumb} src={thumbnail} alt="" draggable={false} loading="lazy" />;
}

/** 一覧表示の1行（右クリック・長押しで操作のメニュー） */
function FileRow({
  entry,
  selected,
  renaming,
  drag,
  thumbnail,
  onActivate,
  onMenu,
  onRename,
  onRenameCancel,
  children,
}: {
  entry: FileEntry;
  selected: boolean;
  renaming: boolean;
  /** 小さなサムネイル（Unity の Project のリスト表示と同じ）。無ければ種類の目印 */
  thumbnail: string | null;
  /** 運ぶもの（選んでいる物をまとめて運ぶ） */
  drag: DraggedAsset | null;
  onActivate: (mods: ClickMods) => void;
  onMenu: (x: number, y: number) => void;
  onRename: (name: string) => void;
  onRenameCancel: () => void;
  children?: React.ReactNode;
}) {
  const trigger = useContextMenuTrigger(onMenu);
  return (
    <li
      className={selected ? styles.fileRowOn : styles.fileRow}
      data-entry-path={entry.path}
      {...(entry.type === "directory" ? { ...FOLDER_DROP, "data-drop-dir": entry.path } : {})}
      onContextMenu={trigger.onContextMenu}
      onPointerMove={trigger.onPointerMove}
      onPointerUp={trigger.onPointerUp}
      onPointerCancel={trigger.onPointerCancel}
    >
      {renaming ? (
        <span className={`${styles.fileRowButton} ${styles.fileRowInner}`}>
          <RowIcon entry={entry} thumbnail={thumbnail} />{" "}
          <RenameInput name={entry.name} onCommit={onRename} onCancel={onRenameCancel} />
        </span>
      ) : (
        <button
          type="button"
          className={`${styles.fileRowButton} ${styles.fileRowInner}`}
          onPointerDown={(e) => {
            trigger.onPointerDown(e);
            startAssetDrag(e, drag);
          }}
          onClick={(e) => {
            if (trigger.consumedLongPress()) return;
            onActivate(modsOf(e));
          }}
        >
          <RowIcon entry={entry} thumbnail={thumbnail} />
          {/* 長くて切れた名前は、ホバーで全文が出る（アイコン表示と同じ） */}
          <span className={styles.fileRowName} title={entry.name}>
            {entry.name}
          </span>
        </button>
      )}
      {children}
    </li>
  );
}

/** アイコン表示の1つ（右クリック・長押しで操作のメニュー） */
function IconTile({
  entry,
  size,
  selected,
  thumbnail,
  drag,
  onActivate,
  onMenu,
  renaming = false,
  onRename,
  onRenameCancel,
}: {
  entry: FileEntry;
  size: number;
  selected: boolean;
  thumbnail: string | null;
  drag: DraggedAsset | null;
  onActivate: (mods: ClickMods) => void;
  onMenu: (x: number, y: number) => void;
  renaming?: boolean;
  onRename?: (name: string) => void;
  onRenameCancel?: () => void;
}) {
  const trigger = useContextMenuTrigger(onMenu);
  return (
    <button
      type="button"
      className={selected ? styles.iconTileOn : styles.iconTile}
      style={{ width: size + 16 }}
      title={entry.name}
      data-entry-path={entry.path}
      {...(entry.type === "directory" ? { ...FOLDER_DROP, "data-drop-dir": entry.path } : {})}
      onContextMenu={trigger.onContextMenu}
      onPointerDown={(e) => {
        trigger.onPointerDown(e);
        startAssetDrag(e, drag);
      }}
      onPointerMove={trigger.onPointerMove}
      onPointerUp={trigger.onPointerUp}
      onPointerCancel={trigger.onPointerCancel}
      onClick={(e) => {
        if (trigger.consumedLongPress()) return;
        onActivate(modsOf(e));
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
      {renaming && onRename && onRenameCancel ? (
        <RenameInput name={entry.name} onCommit={onRename} onCancel={onRenameCancel} />
      ) : (
        <span className={styles.iconTileName}>{entry.name}</span>
      )}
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
  // 送っている途中で更新すると、選んだファイルが消えて続きを送れない。離れる前に確かめる
  useLeaveWarning(uploading);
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
  // ★複数選べる（Shift・Ctrl・スマホは2本指でなぞる）。1つだけのもの（名前を変える・Inspector）は最後に押したもの
  const order = (entries ?? []).filter((e) => !(e.type === "file" && e.name.endsWith(".meta"))).map((e) => e.path);
  const ms = useMultiSelect(order);
  const selected = ms.primary;
  const setSelected = ms.only;
  // フォルダを移ったら選択を外す（見えない物を選んだまま操作しない）
  const [selectedIn, setSelectedIn] = useState(currentPath);
  if (selectedIn !== currentPath) {
    setSelectedIn(currentPath);
    // 移った先にある物だけ残す（入ったフォルダ自身が選ばれたまま残り、件数に入っていた）
    const keep = ms.primary && parentOf(ms.primary) === currentPath ? ms.primary : null;
    if (ms.selected.length > 0 || ms.picking) {
      ms.clear();
      if (keep) ms.only(keep);
    }
  }
  const twoFingerRef = useTwoFingerSelect("data-entry-path", ms.range);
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
  // ★Unity の Inspector で物を入れる欄の真ん中を押すと、その物を指し示す（PingObject）。Unity と同じく、
  //   南京錠を掛けていなければ、その場所へ移って一瞬光らせる（選びはしない）
  const [pinged, setPinged] = useState<{ path: string; seq: number } | null>(null);
  const lockedRef = useRef(locked);
  useEffect(() => {
    lockedRef.current = locked;
  }, [locked]);
  const following = !!hierarchy;
  useEffect(() => {
    if (!following) return;
    let seq = 0;
    return onUnityPing((ping) => {
      if (!ping.assetPath || lockedRef.current) return;
      setPinged({ path: ping.assetPath, seq: ++seq });
      setCurrentPath(parentOf(ping.assetPath));
    });
  }, [following]);
  /** 押した。Shift・Ctrl・「選ぶ」状態なら選択だけ変え、そうでなければ開く・選ぶ */
  const activate = (entry: FileEntry, mods: ClickMods) => {
    if (ms.click(entry.path, mods)) return;
    if (entry.type === "directory") openDirectory(entry);
    else choose(entry);
  };
  /** 選んでいるもの（右クリック・長押しした物が選択に入っていればまとめて、でなければその物だけ） */
  const targetsOf = (entry: FileEntry): FileEntry[] => {
    if (!ms.has(entry.path) || ms.selected.length < 2) return [entry];
    return (shown ?? []).filter((e) => ms.has(e.path));
  };
  /** 運ぶもの。選んでいる物の1つから運び始めたら、選んでいる物をまとめて運ぶ */
  const dragOf = (entry: FileEntry): DraggedAsset | null => {
    const first = draggableAsset(entry);
    if (!first || !ms.has(entry.path) || ms.selected.length < 2) return first;
    const more = (shown ?? [])
      .filter((e) => e.path !== entry.path && ms.has(e.path))
      .map(draggableAsset)
      .filter((a): a is DraggedAsset => a !== null);
    return { ...first, more };
  };
  const choose = (entry: FileEntry) => {
    setSelected(entry.path);
    if (isAssetPath(entry.path)) {
      setFollowed(entry.path);
      hierarchy?.selectAsset(entry.path);
    }
  };

  // --- サムネイル（リスト表示でも小さく出す。作っている途中のものは少し待って頼み直す） ---------
  const [previews, setPreviews] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!entries) return;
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
  }, [entries]);

  // --- 操作のメニュー（アイコン表示の右クリック・長押し） -----------------------------------
  const [menu, setMenu] = useState<{ entry: FileEntry | null; x: number; y: number } | null>(null);
  /** 名前を変えているもの（パス） */
  const [renaming, setRenaming] = useState<string | null>(null);
  /** 消す前の確認を出しているもの */
  const [confirmDelete, setConfirmDelete] = useState<FileEntry[] | null>(null);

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

  // .meta は出さない（Unity が1ファイルごとに作る管理用のファイルで、全部並ぶと一覧が倍になる）
  const shown = entries?.filter((e) => !(e.type === "file" && e.name.endsWith(".meta"))) ?? null;
  // 指し示されたものが一覧に出たら、見える所まで送って光らせる（光りは CSS のアニメーションで消える）
  useEffect(() => {
    if (!pinged || !shown?.some((e) => e.path === pinged.path)) return;
    const el = [...(rootRef.current?.querySelectorAll<HTMLElement>("[data-entry-path]") ?? [])].find(
      (x) => x.dataset.entryPath === pinged.path,
    );
    if (!el) return;
    el.scrollIntoView({ block: "nearest" });
    el.removeAttribute("data-pinged");
    void el.offsetWidth; // アニメーションをやり直す
    el.setAttribute("data-pinged", "");
    const timer = window.setTimeout(() => el.removeAttribute("data-pinged"), 1600);
    setPinged(null);
    return () => window.clearTimeout(timer);
  }, [pinged, shown]);

  // --- アセットの操作（Unity の Project 窓の右クリックと同じ） -----------------------------
  const inAssets = (p: string) => p === "Assets" || p.startsWith("Assets/");

  /** Unity の中で操作して、できたもの（動かした先）のパスを返す。終わったら一覧と Unity の表示を取り直す */
  const runOp = async (label: string, body: AssetOp, failKey: MessageKey): Promise<string | null> => {
    if (importing) return null;
    setImporting(label);
    setError(null);
    setImportFailure(null);
    setImportDone(null);
    try {
      const job = await submitAssetOp(body);
      const res = await awaitJobResult<{ path: string }>(job.id, failKey);
      notifyAssetsChanged();
      await load(currentPath);
      return res?.path ?? null;
    } catch (e) {
      setError(e);
      return null;
    } finally {
      setImporting(null);
    }
  };

  /** 新しく作って、すぐ名前を変えられるようにする（Unity と同じ） */
  const create = async (dir: string, kind: AssetOp["kind"] | "folder") => {
    const label = t("files.creating");
    const made =
      kind === "folder"
        ? await runOp(label, { op: "create-folder", path: dir, newName: t("files.new_folder_name") }, "files.op_failed")
        : await runOp(label, { op: "create", path: dir, kind, newName: kind === "script" ? "NewBehaviourScript" : t("files.new_asset_name") }, "files.op_failed");
    if (made) {
      if (dir !== currentPath) setCurrentPath(dir);
      setSelected(made);
      // スクリプトはクラス名と揃っている必要があるので、作ったあとに名前を変えさせない
      if (kind !== "script") setRenaming(made);
    }
  };

  const rename = async (entry: FileEntry, name: string) => {
    setRenaming(null);
    if (!name || name === entry.name) return;
    const made = await runOp(t("files.renaming", { name: entry.name }), { op: "rename", path: entry.path, newName: name }, "files.op_failed");
    if (made) setSelected(made);
  };

  const moveOrCopy = async (op: "move" | "copy", from: string, dest: string) => {
    if (op === "move" && (parentOf(from) === dest || dest === from || dest.startsWith(from + "/"))) return;
    const name = from.split("/").pop() ?? from;
    const made = await runOp(
      t(op === "move" ? "files.moving" : "files.copying", { name }),
      { op, path: from, dest },
      "files.op_failed",
    );
    if (made) {
      setSelected(made);
      toast(t(op === "move" ? "files.moved" : "files.copied", { name, path: made }));
    }
  };

  const paste = async (dest: string) => {
    const clip = assetClipboard;
    if (!clip) return;
    for (const path of clip.paths) await moveOrCopy(clip.op === "cut" ? "move" : "copy", path, dest);
    if (clip.op === "cut") setAssetClipboard(null);
  };

  /** 選んでいる物をまとめて写す・切り取る（Assets の中の物だけ） */
  const clipOf = (op: "copy" | "cut", entries: FileEntry[]) => {
    const paths = entries.filter((e) => e.path.startsWith("Assets/")).map((e) => e.path);
    if (paths.length) setAssetClipboard({ op, paths });
  };

  const remove = async (list: FileEntry[]) => {
    setConfirmDelete(null);
    let n = 0;
    for (const entry of list) {
      const done = await runOp(t("files.deleting", { name: entry.name }), { op: "delete", path: entry.path }, "files.op_failed");
      if (!done) break;
      n++;
    }
    if (n > 0) {
      ms.clear();
      toast(list.length === 1 ? t("files.deleted", { name: list[0].name }) : t("files.deleted", { name: t("select.items", { count: n }) }));
    }
  };

  const copyPath = (entry: FileEntry) => {
    void navigator.clipboard?.writeText(entry.path).then(
      () => toast(t("files.path_copied", { path: entry.path })),
      () => toast(entry.path, "info"),
    );
  };

  /** 右クリック・長押しのメニュー。entry が null なら空いた所（今のフォルダ） */
  const actionsOf = (entry: FileEntry | null): PopupItem[] => {
    const busy = importing !== null;
    const dir = entry?.type === "directory" ? entry.path : currentPath;
    const items: PopupItem[] = [];
    if (entry) {
      items.push({
        key: "open",
        label: t("files.menu.open"),
        disabled: targetsOf(entry).length > 1,
        onSelect: () => (entry.type === "directory" ? openDirectory(entry) : choose(entry)),
      });
    }
    if (inAssets(dir)) {
      items.push({
        key: "create",
        label: t("files.menu.create"),
        separator: !!entry,
        disabled: busy,
        children: [
          { key: "folder", label: t("files.create.folder"), onSelect: () => void create(dir, "folder") },
          { key: "script", label: t("files.create.script"), separator: true, onSelect: () => void create(dir, "script") },
          { key: "material", label: t("files.create.material"), separator: true, onSelect: () => void create(dir, "material") },
          { key: "anim", label: t("files.create.animation_clip"), onSelect: () => void create(dir, "animation-clip") },
          { key: "ctrl", label: t("files.create.animator_controller"), onSelect: () => void create(dir, "animator-controller") },
          { key: "mask", label: t("files.create.avatar_mask"), onSelect: () => void create(dir, "avatar-mask") },
        ],
      });
    }
    const asset = entry && entry.path.startsWith("Assets/");
    const targets = entry ? targetsOf(entry) : [];
    const many = targets.length > 1;
    if (entry && !ms.picking) {
      // スマホで複数選ぶ入り口（2本指でなぞっても入れる）
      items.push({ key: "select", label: t("select.start"), onSelect: () => { ms.click(entry.path, { ctrl: !ms.has(entry.path) }); ms.setPicking(true); } });
    }
    if (asset) {
      items.push(
        { key: "rename", label: t("files.menu.rename"), separator: true, disabled: busy || many, onSelect: () => setRenaming(entry.path) },
        ...(entry.type === "file" && !many
          ? [{ key: "dup", label: t("files.menu.duplicate"), disabled: busy, onSelect: () => void duplicate(entry) }]
          : []),
        { key: "copy", label: t("files.menu.copy"), separator: true, onSelect: () => clipOf("copy", targets) },
        { key: "cut", label: t("files.menu.cut"), onSelect: () => clipOf("cut", targets) },
      );
    }
    if (inAssets(dir)) {
      items.push({
        key: "paste",
        label: t("files.menu.paste"),
        separator: !asset,
        disabled: busy || !assetClipboard,
        onSelect: () => void paste(dir),
      });
    }
    if (entry) {
      items.push({ key: "path", label: t("files.menu.copy_path"), separator: true, onSelect: () => copyPath(entry) });
      if (entry.type === "file" && /\.(unitypackage|zip)$/i.test(entry.name))
        items.push({ key: "import", label: t("files.import"), disabled: busy, onSelect: () => void importPackage(entry) });
      if (entry.type === "file")
        items.push({ key: "dl", label: t("files.download"), onSelect: () => window.open(fileDownloadUrl(entry.path), "_blank") });
      if (asset)
        items.push({
          key: "delete",
          label: t("files.menu.delete"),
          separator: true,
          disabled: busy,
          onSelect: () => setConfirmDelete(targets.filter((e) => e.path.startsWith("Assets/"))),
        });
    }
    return items;
  };

  /**
   * ファイルパネルから落とされた（落としたもの・ほかのプロジェクトのもの）。落としたフォルダへ写し、
   * Unity に読み込ませる。.unitypackage・zip（落としたもの）は取り込む画面を出す（Unity と同じ）
   */
  const dropRef = useAssetDropTarget<HTMLDivElement>((d, target) => {
    const dest = target.closest("[data-drop-dir]")?.getAttribute("data-drop-dir") ?? currentPath;
    const { asset } = d;
    // Project の中で運んだもの: そのフォルダへ動かす（Unity の中で動かすので参照は切れない）
    if (asset.from === "asset") {
      if (inAssets(dest))
        void (async () => {
          for (const a of [asset, ...(asset.more ?? [])]) await moveOrCopy("move", a.path, dest);
        })();
      return;
    }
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

  // 空いた所の右クリック・長押し（新規作成・貼り付け）。行・アイコンの上では、その行のメニューに任せる
  const bgTrigger = useContextMenuTrigger((x, y) => setMenu({ entry: null, x, y }));
  const onBackground =
    <E extends React.SyntheticEvent>(h: (e: E) => void) =>
    (e: E) => {
      if ((e.target as Element).closest("[data-entry-path]")) return;
      h(e);
    };
  const backgroundMenu = {
    onContextMenu: onBackground(bgTrigger.onContextMenu),
    onPointerDown: onBackground(bgTrigger.onPointerDown),
    onPointerMove: bgTrigger.onPointerMove,
    onPointerUp: bgTrigger.onPointerUp,
    onPointerCancel: bgTrigger.onPointerCancel,
  };

  /** キー操作（Unity と同じ）。名前を変えている間・文字を打つ欄では使わない */
  const onKeyDown = (e: React.KeyboardEvent) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || renaming) return;
    const entry = shown?.find((x) => x.path === selected) ?? null;
    const mod = e.ctrlKey || e.metaKey;
    const asset = entry && entry.path.startsWith("Assets/");
    const targets = entry ? targetsOf(entry) : [];
    if (mod && e.key.toLowerCase() === "a") ms.selectAll();
    else if (e.key === "Escape" && !menu && (ms.selected.length > 1 || ms.picking)) ms.clear();
    else if (e.key === "F2" && asset && targets.length === 1) setRenaming(entry.path);
    else if ((e.key === "Delete" || (e.key === "Backspace" && e.metaKey)) && asset)
      setConfirmDelete(targets.filter((x) => x.path.startsWith("Assets/")));
    else if (mod && e.key.toLowerCase() === "d" && asset && entry.type === "file" && targets.length === 1) void duplicate(entry);
    else if (mod && e.key.toLowerCase() === "c" && asset) clipOf("copy", targets);
    else if (mod && e.key.toLowerCase() === "x" && asset) clipOf("cut", targets);
    else if (mod && e.key.toLowerCase() === "v" && inAssets(currentPath)) void paste(currentPath);
    else if (e.key === "Enter" && entry?.type === "directory") openDirectory(entry);
    else return;
    e.preventDefault();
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
    <div ref={twoFingerRef} className={styles.fileContentInner}>
      {!entries && !error && <p className={styles.muted}>{t("common.loading")}</p>}

      {shown && shown.length === 0 && <p className={styles.muted}>{t("files.empty")}</p>}

      {shown && shown.length > 0 && view === "icons" && (
        <div className={styles.iconGrid}>
          {shown.map((entry) => (
            <IconTile
              key={entry.path}
              entry={entry}
              size={iconSize}
              selected={ms.has(entry.path)}
              thumbnail={thumbnailOf(entry)}
              drag={dragOf(entry)}
              onActivate={(mods) => activate(entry, mods)}
              onMenu={(x, y) => {
                // 選んでいる物の上ならそのまま（まとめて操作する）。でなければその物を選ぶ
                if (!ms.has(entry.path)) choose(entry);
                setMenu({ entry, x, y });
              }}
              renaming={renaming === entry.path}
              onRename={(name) => void rename(entry, name)}
              onRenameCancel={() => setRenaming(null)}
            />
          ))}
        </div>
      )}

      {shown && shown.length > 0 && view === "list" && (
        <ul className={styles.fileList}>
          {shown.map((entry) => (
            <FileRow
              key={entry.path}
              entry={entry}
              selected={ms.has(entry.path)}
              renaming={renaming === entry.path}
              drag={dragOf(entry)}
              thumbnail={thumbnailOf(entry)}
              onActivate={(mods) => activate(entry, mods)}
              onMenu={(x, y) => {
                if (!ms.has(entry.path)) choose(entry);
                setMenu({ entry, x, y });
              }}
              onRename={(name) => void rename(entry, name)}
              onRenameCancel={() => setRenaming(null)}
            >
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
                    {/* 複製・ダウンロードは右クリック・長押しのメニューにある（行に常に出すと名前の幅が狭くなる） */}
                  </>
                )}
              </span>
            </FileRow>
          ))}
        </ul>
      )}
      <SelectionBar ms={ms} total={order.length} />
    </div>
  );

  return (
    <div
      className={styles.fileBrowser}
      data-shortcut-scope="project"
      ref={(el) => {
        rootRef.current = el;
        dropRef(el);
      }}
      {...FOLDER_DROP}
      data-drop-dir={currentPath}
      onKeyDown={onKeyDown}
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
          <div className={styles.fileContentPane} {...backgroundMenu}>
            {content}
          </div>
        </div>
      ) : (
        <div className={styles.fileContentFill} {...backgroundMenu}>
          {content}
        </div>
      )}

      {menu && <PopupMenu items={actionsOf(menu.entry)} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
      {confirmDelete && (
        <div className={styles.modalOverlay} onClick={() => setConfirmDelete(null)}>
          <div className={styles.modal} role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h2 className={styles.modalTitle}>
              {t("files.delete_title", {
                name: confirmDelete.length === 1 ? confirmDelete[0].name : t("select.items", { count: confirmDelete.length }),
              })}
            </h2>
            <p>{t("files.delete_note")}</p>
            <div className={styles.modalActions}>
              <button type="button" className={styles.button} autoFocus onClick={() => setConfirmDelete(null)}>
                {t("downloads.cancel")}
              </button>
              <button type="button" className={`${styles.button} ${styles.buttonDanger}`} onClick={() => void remove(confirmDelete)}>
                {t("files.menu.delete")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
