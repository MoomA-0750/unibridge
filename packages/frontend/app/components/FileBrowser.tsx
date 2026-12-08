"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLeaveWarning } from "@/lib/use-leave-warning";
import { latestGate } from "@/lib/latest-gate";
import {
  fetchAssetPreviews,
  fetchFileList,
  searchFiles,
  fileDownloadUrl,
  submitAssetDuplicateJob,
  placeDownload,
  copyProjectFile,
  submitAssetOp,
  fetchCreatableAssets,
  type CreatableAsset,
  ApiError,
  type AssetOp,
} from "@/lib/api";
import { awaitJobDone, awaitJobResult } from "@/lib/jobs";
import { UiError, type MessageKey } from "@/lib/i18n";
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
import { useReferenceTools } from "./ReferenceTools";
import { isTextFile, requestOpenText } from "@/lib/textEditor";
import { usePanelHost } from "../context/PanelHostContext";
import { startAssetDrag, useAssetDropTarget, type DraggedAsset } from "@/lib/asset-drag";

/** 開いているプロジェクトのフォルダは、Hierarchy の物も受ける（落とすと Prefab にする。Unity と同じ） */
const PROJECT_FOLDER_FROM = { "data-asset-from": "download,project,asset,gameobject" } as const;
import { modsOf, useMultiSelect, useTwoFingerSelect, type ClickMods } from "@/lib/multi-select";
import { SelectionBar } from "./SelectionBar";
import { Icon } from "./Icon";
import { useFileViewOptions, sortEntries, ROW_SCALES } from "./file-view-options";
import { useFileTags, TAG_COLORS, TAG_CSS } from "./file-tags";
import { FilePreview, formatBytes, useKindLabel } from "./FilePreview";
import { PackageImportDialog } from "./PackageImportDialog";
import { useSearchShortcut } from "./useSearchShortcut";
import styles from "../ui.module.css";
import {
  FOLDER_DROP,
  FolderTree,
  IconTile,
  MAX_ICON,
  MIN_ICON,
  RenameInput,
  RowIcon,
  SIZE_KEY,
  SearchField,
  TagDots,
  foundIn,
  useNameSearch,
  TWO_COLUMN_MIN_WIDTH,
  VIEW_KEY,
  readStored,
  writeStored,
  type ViewMode,
} from "./explorer-parts";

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


const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i;

/** Unity のアセット（Inspector に出せる）か */
function isAssetPath(path: string): boolean {
  return path.startsWith("Assets/") || path.startsWith("Packages/");
}

function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

/** コピー・切り取りしたアセット（Project パネルどうしで共有。貼り付けで写す・動かす） */
let assetClipboard: { op: "copy" | "cut"; paths: string[] } | null = null;
function setAssetClipboard(v: typeof assetClipboard) {
  assetClipboard = v;
}

/** Hierarchy・Inspector へ運べるもの（Assets の下のファイル）。それ以外は null */
function draggableAsset(entry: FileEntry): DraggedAsset | null {
  // フォルダも運べる（Project の中のフォルダへ動かす）。Hierarchy は拡張子で断る
  return entry.path.startsWith("Assets/") && !entry.name.endsWith(".meta")
    ? { path: entry.path, name: entry.name, from: "asset" }
    : null;
}

/** 一覧表示の1行（右クリック・長押しで操作のメニュー） */
function FileRow({
  entry,
  depth = 0,
  open = null,
  onToggleOpen,
  selected,
  renaming,
  drag,
  thumbnail,
  onActivate,
  onMenu,
  onRename,
  onRenameCancel,
  tagColors,
  children,
}: {
  /** 付いているタグの色 */
  tagColors?: string[];
  entry: FileEntry;
  /** 木の深さ（開いたフォルダの中は1段ずつ下げる） */
  depth?: number;
  /** フォルダなら開いているか（ファイルは null） */
  open?: boolean | null;
  onToggleOpen?: () => void;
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
      {...(entry.type === "directory" ? { ...FOLDER_DROP, ...PROJECT_FOLDER_FROM, "data-drop-dir": entry.path } : {})}
      onContextMenu={trigger.onContextMenu}
      onPointerMove={trigger.onPointerMove}
      onPointerUp={trigger.onPointerUp}
      onPointerCancel={trigger.onPointerCancel}
      style={depth > 0 ? { paddingLeft: depth * 16 } : undefined}
    >
      {open !== null ? (
        <button type="button" className={styles.folderTreeArrow} onClick={onToggleOpen} aria-label={entry.name} aria-expanded={open}>
          <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
        </button>
      ) : (
        <span className={styles.fileRowArrowSpace} aria-hidden />
      )}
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
          {tagColors && tagColors.length > 0 && <TagDots colors={tagColors} />}
        </button>
      )}
      {children}
    </li>
  );
}

/** プロジェクトの現在のディレクトリを一覧表示・アップロード・ダウンロードするパネル本体 */
export function FileBrowser({
  projectId,
  initialPath = "",
  highlightPath,
  onPathChange,
  locationPicker,
}: {
  projectId: string;
  /** Project パネルの「見る場所」の選択（今のプロジェクト・ダウンロード・ほかのプロジェクト） */
  locationPicker?: React.ReactNode;
  /**
   * 最初に開く場所（プロジェクトルートからの相対パス）。
   * 保存したレイアウトを呼び出した時に、**そのパネルが見ていた場所**まで戻すために使う
   * （複数枚開ける以上、全部ルートに戻ると同じ名前のタブが並ぶ）。
   */
  initialPath?: string;
  /** 開いたときに一瞬光らせる物（品ごとの見え方から飛んできたとき） */
  highlightPath?: string;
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
  const [loadedEntries, setEntries] = useState<FileEntry[] | null>(null);
  // ★検索欄に打っている間は、見ているフォルダの下を名前で探した結果を一覧の代わりに出す
  const [query, setQuery] = useState("");
  const found = useNameSearch(query, currentPath, (base, q, signal) => searchFiles(base, q, signal));
  const entries = found.searching ? found.results : loadedEntries;
  const [error, setError] = useState<unknown>(null);
  const [uploading, setUploading] = useState(false);
  // 送っている途中で更新すると、選んだファイルが消えて続きを送れない。離れる前に確かめる
  useLeaveWarning(uploading);
  const [uploadProgress, setUploadProgress] = useState(0);
  /** 何個目を送っているか */
  const [uploadCount, setUploadCount] = useState({ n: 1, of: 1 });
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

  // --- Finder から輸入した表示（並べ替え・情報・行の大きさ・右のプレビュー・Space のクイックルック） ---
  const [viewOpts, setViewOpts] = useFileViewOptions();
  const kindLabel = useKindLabel();
  const { tags: fileTags, toggle: toggleTag } = useFileTags(projectId);
  const [quickLook, setQuickLook] = useState(false);
  const [optionsMenu, setOptionsMenu] = useState<{ x: number; y: number } | null>(null);

  // --- 2 カラム（パネルが広いときだけ左にフォルダの木） -----------------------------------
  const rootRef = useRef<HTMLDivElement>(null);
  useSearchShortcut(rootRef);
  const [twoColumn, setTwoColumn] = useState(false);
  /**
   * お気に入りのフォルダ（Unity の Project の Favorites と同じく、よく行くフォルダへすぐ飛ぶ）。
   * プロジェクトごと・端末ごとに覚える
   */
  const favKey = `unibridge.files.favorites.${projectId}`;
  const [favorites, setFavorites] = useState<string[]>([]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const raw = window.localStorage.getItem(favKey);
        const v = raw ? (JSON.parse(raw) as unknown) : [];
        setFavorites(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
      } catch {
        setFavorites([]);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [favKey]);
  const [favMenu, setFavMenu] = useState<{ path: string; x: number; y: number } | null>(null);
  const toggleFavorite = (dir: string) => {
    setFavorites((prev) => {
      const next = prev.includes(dir) ? prev.filter((x) => x !== dir) : [...prev, dir];
      try {
        window.localStorage.setItem(favKey, JSON.stringify(next));
      } catch {
        // 覚えられなくても、この画面の間は使える
      }
      return next;
    });
  };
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
  /** Hierarchy から落とされた物（Prefab にする前に、元の Prefab か Variant かを選ぶ） */
  const [prefabDrop, setPrefabDrop] = useState<{ ids: string[]; names: string[]; dest: string; x: number; y: number } | null>(
    null,
  );
  const makePrefabs = (action: "make-prefab" | "make-variant") => {
    const drop = prefabDrop;
    setPrefabDrop(null);
    if (!drop || !hierarchy) return;
    const name = drop.names.length === 1 ? drop.names[0] : t("hierarchy.gameobject_op.many", { count: drop.names.length });
    void (async () => {
      const done = await hierarchy.gameObjectOp(
        action,
        { targetIds: drop.ids, folder: drop.dest },
        t(action === "make-prefab" ? "hierarchy.gameobject_op.make_prefab" : "hierarchy.gameobject_op.make_variant", { name }),
      );
      if (done) {
        await load(currentPath);
        notifyAssetsChanged();
      }
    })();
  };
  const selectedAssetPath = hierarchy?.selectedAssetPath ?? null;
  const selectionKind = hierarchy?.selectionKind ?? null;
  // ★複数選べる（Shift・Ctrl・スマホは2本指でなぞる）。1つだけのもの（名前を変える・Inspector）は最後に押したもの
  // ★リスト表示では、フォルダをその場で開いて中も並べられる（Unity の Project の1カラム表示と同じ木）。
  //   開いたフォルダの中身は左の木と同じものを読む
  const [rowOpen, setRowOpen] = useState<Set<string>>(new Set());
  const [rowOpenAt, setRowOpenAt] = useState(currentPath);
  if (rowOpenAt !== currentPath) {
    setRowOpenAt(currentPath);
    setRowOpen(new Set());
  }
  const tagOk = (e: FileEntry) => !viewOpts.tagFilter || e.type === "directory" || !!fileTags[e.path]?.includes(viewOpts.tagFilter as never);
  const notMeta = (e: FileEntry) => !(e.type === "file" && e.name.endsWith(".meta"));
  const listRows: { entry: FileEntry; depth: number }[] = [];
  const pushRows = (list: FileEntry[], depth: number) => {
    for (const e of sortEntries(list.filter(notMeta).filter(tagOk), viewOpts.sortKey, viewOpts.sortDir)) {
      listRows.push({ entry: e, depth });
      if (e.type === "directory" && rowOpen.has(e.path) && !found.searching)
        pushRows(treeChildren.get(e.path) ?? [], depth + 1);
    }
  };
  pushRows(entries ?? [], 0);
  /** 中身を出しているフォルダ（左の木・一覧のその場の展開）。一覧を読み直すときは一緒に読み直す */
  const openDirsRef = useRef<string[]>([]);
  useEffect(() => {
    openDirsRef.current = [...new Set([...(twoColumn ? ["", ...expanded] : []), ...rowOpen])];
  }, [twoColumn, expanded, rowOpen]);
  const toggleRow = (dir: string) => {
    setRowOpen((old) => {
      const next = new Set(old);
      if (next.has(dir)) next.delete(dir);
      else {
        next.add(dir);
        // 読んであっても読み直す（閉じている間に足した・消したものがある）
        void loadTree(dir);
      }
      return next;
    });
  };
  const order = listRows.map((r) => r.entry.path);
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
  const [pinged, setPinged] = useState<{ path: string; seq: number } | null>(() => (highlightPath ? { path: highlightPath, seq: 0 } : null));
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
    return listRows.map((r) => r.entry).filter((e) => ms.has(e.path));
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
  // Project で2つ以上のアセットを選んでいれば、Inspector はまとめて直す表示にする（Unity と同じ）
  const selectedKey = ms.selected.join("\n");
  useEffect(() => {
    if (!hierarchy) return;
    const paths = ms.selected.filter((p) => isAssetPath(p));
    if (paths.length < 2 || paths.length !== ms.selected.length) return;
    const last = followed && paths.includes(followed) ? followed : paths[paths.length - 1];
    hierarchy.selectAssets(paths, last);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKey]);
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
        // Unity が止まっている（作ってある絵だけ返った）。起こさないので頼み直さない
        if ((res as { unityStopped?: boolean }).unityStopped) return;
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
  const [menu, setMenu] = useState<{ entry: FileEntry | null; x: number; y: number; fromTree?: boolean } | null>(null);
  /** 名前を変えているもの（パス） */
  const [renaming, setRenaming] = useState<string | null>(null);
  /** 消す前の確認を出しているもの */
  const [confirmDelete, setConfirmDelete] = useState<FileEntry[] | null>(null);
  /**
   * 操作のあと、一覧が出たら焦点を戻す先（行のパス。null はパネル）。名前の変更・複製・削除で一覧を
   * 読み直すと焦点がページに落ち、続けてキーが効かなかった
   */
  const [focusWanted, setFocusWanted] = useState<{ path: string | null } | null>(null);
  const entryButton = (path: string): HTMLElement | null => {
    const el = [...(rootRef.current?.querySelectorAll<HTMLElement>("[data-entry-path]") ?? [])].find(
      (x) => x.dataset.entryPath === path,
    );
    if (!el) return null;
    // リストの行は li で、中の名前のボタン（開閉の矢印ではない方）に焦点を置く
    return el.tagName === "BUTTON" ? el : el.querySelector<HTMLElement>(`button.${styles.fileRowInner}`);
  };

  // ★速く移ると、前のフォルダの返事が後から届いて今のフォルダの一覧を上書きしていた。
  //   いちばん新しい読み込みの返事だけを使う（2026-11-15）
  const [loadGate] = useState(latestGate);
  const load = useCallback(async (path: string) => {
    const seq = loadGate.next();
    setError(null);
    setEntries(null);
    // ★開いて出しているフォルダも読み直す。アップロード・名前の変更・削除のあと、そこだけ古いままだった
    for (const dir of openDirsRef.current) void loadTree(dir);
    try {
      const res = await fetchFileList(path);
      if (!loadGate.isLatest(seq)) return;
      setEntries(res.entries);
    } catch (e) {
      if (!loadGate.isLatest(seq)) return;
      // ★無いフォルダなら、ある所まで遡る。見ていたフォルダはレイアウトに残り、別のプロジェクトでも
      //   同じ場所から開こうとしていた（chiffon の Assets/scene を salt で開いて「API error」）。
      //   外から消された・名前が変わったときも同じ
      if (e instanceof ApiError && e.status === 404 && path) {
        setCurrentPath(parentOf(path));
        return;
      }
      setError(e);
    }
  }, [loadGate, loadTree]);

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
    // 探した結果からフォルダを開いたら、検索をやめてそのフォルダを出す
    setQuery("");
    setCurrentPath(entry.path);
  };

  const breadcrumbs = currentPath === "" ? [] : currentPath.split("/");

  const goToBreadcrumb = (index: number) => {
    setCurrentPath(breadcrumbs.slice(0, index + 1).join("/"));
  };

  /** 同じ名前があるので、置き換えてよいか聞いている送りもの */
  const [confirmUpload, setConfirmUpload] = useState<{ files: File[]; dest: string; names: string[] } | null>(null);

  /** 選んだ・落としたファイルを順に送る。行き先に同じ名前があれば、先に聞く */
  const handleUpload = async (fileList: Iterable<File> | null, dest = currentPath) => {
    const files = [...(fileList ?? [])];
    if (files.length === 0 || uploading) return;
    try {
      // Windows は大文字と小文字を区別しないので、区別せずに比べる（Foo.PNG が foo.png を黙って置き換えた）
      const existing = new Set((await fetchFileList(dest)).entries.map((e) => e.name.toLowerCase()));
      const names = files.map((f) => f.name).filter((n) => existing.has(n.toLowerCase()));
      if (names.length > 0) return setConfirmUpload({ files, dest, names });
    } catch (e) {
      return setError(e);
    }
    await uploadAll(files, dest);
  };

  const uploadAll = async (files: File[], dest: string) => {
    setConfirmUpload(null);
    setUploading(true);
    setUploadProgress(0);
    setError(null);
    let failure: unknown = null;
    try {
      for (const [i, file] of files.entries()) {
        setUploadCount({ n: i + 1, of: files.length });
        await uploadFile(dest ? `${dest}/${file.name}` : file.name, file, (r) => setUploadProgress((i + r) / files.length));
      }
    } catch (e) {
      failure = e;
    }
    // 途中で失敗しても、送れた分は一覧に出す（読み直しは失敗の表示を消すので、あとで出す）
    await load(currentPath);
    if (failure) setError(failure);
    setUploading(false);
  };

  // ★OS から運んだファイル。受け口の無い所に落とすと、ブラウザがそのファイルを開いて画面が替わった
  useEffect(() => {
    const refuse = (e: DragEvent) => {
      if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", refuse);
    window.addEventListener("drop", refuse);
    return () => {
      window.removeEventListener("dragover", refuse);
      window.removeEventListener("drop", refuse);
    };
  }, []);
  const osOverRef = useRef<Element | null>(null);
  const markOsOver = (el: Element | null) => {
    if (osOverRef.current === el) return;
    osOverRef.current?.removeAttribute("data-asset-over");
    el?.setAttribute("data-asset-over", "");
    osOverRef.current = el;
  };
  const osDrop = {
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      markOsOver((e.target as Element).closest("[data-drop-dir]"));
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) markOsOver(null);
    },
    onDrop: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      markOsOver(null);
      const dest = (e.target as Element).closest("[data-drop-dir]")?.getAttribute("data-drop-dir") ?? currentPath;
      // フォルダは中身が読めないので送らない（空のファイルになる）
      if ([...e.dataTransfer.items].some((it) => it.webkitGetAsEntry?.()?.isDirectory))
        return setError(new UiError("files.upload_folder"));
      void handleUpload([...e.dataTransfer.files], dest);
    },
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
      if (res?.path) setSelected(res.path);
      setFocusWanted({ path: res?.path ?? entry.path });
    } catch (e) {
      setError(e);
      setFocusWanted({ path: entry.path });
    } finally {
      setImporting(null);
    }
  };

  // .meta は出さない（Unity が1ファイルごとに作る管理用のファイルで、全部並ぶと一覧が倍になる）
  const shown = entries ? sortEntries(entries.filter((e) => !(e.type === "file" && e.name.endsWith(".meta"))).filter(tagOk), viewOpts.sortKey, viewOpts.sortDir) : null;
  useEffect(() => {
    if (!focusWanted || !loadedEntries || importing) return;
    // ほかの所へ移っていたら、焦点は奪わない。字の欄（作った直後の名前の欄など）からも奪わない
    // ★新規作成の直後に出た名前の欄から行へ焦点が移り、欄の blur で名前が決まって閉じていた
    const now = document.activeElement;
    const typing = now instanceof HTMLInputElement || now instanceof HTMLTextAreaElement;
    if (!typing && (!now || now === document.body || rootRef.current?.contains(now)))
      ((focusWanted.path && entryButton(focusWanted.path)) || rootRef.current)?.focus();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFocusWanted(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusWanted, loadedEntries, importing]);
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
      setFocusWanted({ path: res?.path ?? null });
      return res?.path ?? null;
    } catch (e) {
      setError(e);
      setFocusWanted({ path: selected });
      return null;
    } finally {
      setImporting(null);
    }
  };

  // テキストのパネルで開く（スクリプト・シェーダー・JSON など）
  const panelHost = usePanelHost();
  const openText = (path: string) => {
    requestOpenText(path);
    panelHost?.showPanel("textEditor");
  };
  // 参照をたどる（シーンで参照を探す・依存しているもの）。見つかった物は Hierarchy で選ぶ
  const refs = useReferenceTools((ids) => void hierarchy?.selectNodesByIds(ids, "replace"));
  // 拡張が登録した作れるもの（VRChat の Expressions Menu など）。開いているプロジェクトを見ているときだけ読む
  const [creatable, setCreatable] = useState<CreatableAsset[]>([]);
  const wantsCreatable = !!hierarchy;
  useEffect(() => {
    if (!wantsCreatable) return;
    let alive = true;
    fetchCreatableAssets()
      .then((items) => {
        if (alive) setCreatable(items);
      })
      .catch(() => {
        // 取れなくても決まった種類は作れる
      });
    return () => {
      alive = false;
    };
  }, [wantsCreatable]);

  /** 新しく作って、すぐ名前を変えられるようにする（Unity と同じ） */
  const create = async (dir: string, kind: AssetOp["kind"] | "folder", typeName?: string) => {
    const label = t("files.creating");
    const made =
      kind === "folder"
        ? await runOp(label, { op: "create-folder", path: dir, newName: t("files.new_folder_name") }, "files.op_failed")
        : kind === "scriptable"
          ? await runOp(label, { op: "create", path: dir, kind, typeName }, "files.op_failed")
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

  /** 選んでいる物を複製する（Unity と同じくフォルダも・まとめても）。フォルダは同じ場所へ写す（重ならない名前になる） */
  const duplicateAll = async (list: FileEntry[]) => {
    for (const entry of list.filter((e) => e.path.startsWith("Assets/"))) {
      if (entry.type === "file") await duplicate(entry);
      else await moveOrCopy("copy", entry.path, parentOf(entry.path));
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
    // Unity と同じく、消した物は選択から外す（Inspector が「アセットが見つかりません」の箱を出したままになった）
    const gone = list.slice(0, n).map((e) => e.path);
    const picked = [selectedAssetPath, ...(hierarchy?.selectedAssetPaths ?? [])];
    if (picked.some((p) => p && gone.some((g) => p === g || p.startsWith(`${g}/`)))) hierarchy?.selectAsset(null);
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
      if (entry.type === "file" && isTextFile(entry.path) && panelHost && targetsOf(entry).length <= 1)
        items.push({ key: "open-text", label: t("text.open"), onSelect: () => openText(entry.path) });
    }
    if (entry) {
      const paths = targetsOf(entry).map((x) => x.path);
      items.push({
        key: "tags",
        label: t("files.menu.tags"),
        children: TAG_COLORS.map((c) => ({
          key: `tag-${c}`,
          label: t(`files.tag.${c}` as MessageKey),
          checked: paths.every((p) => fileTags[p]?.includes(c)),
          icon: <span className={styles.tagDot} style={{ background: TAG_CSS[c] }} />,
          onSelect: () => toggleTag(paths, c),
        })),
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
          ...creatableMenu(creatable, (type) => void create(dir, "scriptable", type)),
        ],
      });
    }
    if (entry?.type === "directory" && targetsOf(entry).length <= 1) {
      items.push({
        key: "favorite",
        label: favorites.includes(entry.path) ? t("files.menu.unfavorite") : t("files.menu.favorite"),
        onSelect: () => toggleFavorite(entry.path),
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
        { key: "dup", label: t("files.menu.duplicate"), disabled: busy, onSelect: () => void duplicateAll(targets) },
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
    if (asset && !many && entry.type === "file" && hierarchy) {
      items.push(
        { key: "refs", label: t("refs.find"), separator: true, onSelect: () => void refs.findReferences({ assetPath: entry.path }, entry.name) },
        { key: "deps", label: t("refs.deps"), onSelect: () => void refs.showDependencies({ assetPath: entry.path }, entry.name) },
      );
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
   * 左の木の行のメニュー。名前の欄は一覧に出るので、親のフォルダを開いてから変える。
   * 消すときも先に親を開く（見ているフォルダが消えると、読み直しが失敗になる）
   */
  const treeActionsOf = (entry: FileEntry): PopupItem[] =>
    actionsOf(entry)
      .filter((it) => it.key !== "select")
      .map((it) =>
        it.key === "rename"
          ? {
              ...it,
              onSelect: () => {
                setCurrentPath(parentOf(entry.path));
                setSelected(entry.path);
                setRenaming(entry.path);
              },
            }
          : it.key === "delete"
            ? {
                ...it,
                onSelect: () => {
                  if (currentPath === entry.path || currentPath.startsWith(`${entry.path}/`)) setCurrentPath(parentOf(entry.path));
                  it.onSelect?.();
                },
              }
            : it,
      );

  /**
   * ファイルパネルから落とされた（落としたもの・ほかのプロジェクトのもの）。落としたフォルダへ写し、
   * Unity に読み込ませる。.unitypackage・zip（落としたもの）は取り込む画面を出す（Unity と同じ）
   */
  const dropRef = useAssetDropTarget<HTMLDivElement>((d, target) => {
    const dest = target.closest("[data-drop-dir]")?.getAttribute("data-drop-dir") ?? currentPath;
    const { asset } = d;
    // Hierarchy の物を落とした: そのフォルダに Prefab を作る（Unity と同じ。元の Prefab か Variant かを選ぶ）
    if (asset.from === "gameobject") {
      if (inAssets(dest) && hierarchy)
        setPrefabDrop({ ids: [asset, ...(asset.more ?? [])].map((a) => a.path), names: [asset, ...(asset.more ?? [])].map((a) => a.name), dest, x: d.clientX, y: d.clientY });
      return;
    }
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

  /**
   * 矢印キーで選択を移す（Finder・Unity と同じ）。リストの ←→ はフォルダを閉じる・開く。
   * アイコン表示の ↑↓ は1段ぶん移る
   */
  const moveByArrow = (key: string, shift: boolean) => {
    const at = listRows.findIndex((r) => r.entry.path === selected);
    const row = listRows[at];
    let next = -1;
    if (at < 0) next = 0;
    else if (view === "icons") {
      const tiles = [...(rootRef.current?.querySelectorAll<HTMLElement>("button[data-entry-path]") ?? [])];
      const columns = Math.max(1, tiles.filter((x) => x.offsetTop === tiles[0]?.offsetTop).length);
      next = at + (key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : key === "ArrowUp" ? -columns : columns);
    } else if (key === "ArrowUp") next = at - 1;
    else if (key === "ArrowDown") next = at + 1;
    else if (key === "ArrowRight" && row.entry.type === "directory" && !found.searching) {
      if (rowOpen.has(row.entry.path)) next = at + 1;
      else toggleRow(row.entry.path);
    } else if (key === "ArrowLeft") {
      if (rowOpen.has(row.entry.path)) toggleRow(row.entry.path);
      else if (row.depth > 0) next = listRows.findIndex((r) => r.entry.path === parentOf(row.entry.path));
    }
    const target = listRows[next]?.entry;
    if (!target) return;
    if (!ms.click(target.path, { shift })) choose(target);
    entryButton(target.path)?.focus();
  };

  /** キー操作（Unity と同じ）。名前を変えている間・文字を打つ欄では使わない */
  const onKeyDown = (e: React.KeyboardEvent) => {
    const tag = (e.target as HTMLElement).tagName;
    // ★body に出すメニュー・確認の小窓のキーも React の親として届く。受けると、右クリックのメニューで
    //   Enter を押しても項目でなくフォルダが開いた
    if (!e.currentTarget.contains(e.target as Node)) return;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || renaming) return;
    const entry = listRows.find((r) => r.entry.path === selected)?.entry ?? null;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key.startsWith("Arrow") && !mod && !e.altKey) {
      e.preventDefault();
      moveByArrow(e.key, e.shiftKey);
      return;
    }
    const asset = entry && entry.path.startsWith("Assets/");
    const targets = entry ? targetsOf(entry) : [];
    if (mod && e.key.toLowerCase() === "a") ms.selectAll();
    else if (e.key === "Escape" && !menu && (ms.selected.length > 1 || ms.picking)) ms.clear();
    else if (e.key === "F2" && asset && targets.length === 1) setRenaming(entry.path);
    else if ((e.key === "Delete" || (e.key === "Backspace" && e.metaKey)) && asset)
      setConfirmDelete(targets.filter((x) => x.path.startsWith("Assets/")));
    else if (mod && e.key.toLowerCase() === "d" && asset) void duplicateAll(targets);
    else if (mod && e.key.toLowerCase() === "c" && asset) clipOf("copy", targets);
    else if (mod && e.key.toLowerCase() === "x" && asset) clipOf("cut", targets);
    else if (mod && e.key.toLowerCase() === "v" && inAssets(currentPath)) void paste(currentPath);
    else if (e.key === " " && !mod && (entry || quickLook)) setQuickLook((v) => !v);
    else if (e.key === "Escape" && quickLook) setQuickLook(false);
    else if (e.key === "Enter" && entry?.type === "directory") openDirectory(entry);
    else if (e.key === "Enter" && entry?.type === "file" && isTextFile(entry.path) && panelHost) openText(entry.path);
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

  const paneEntry = listRows.find((r) => r.entry.path === selected)?.entry ?? null;
  const previewPaneEl = viewOpts.previewPane ? (
    <aside className={styles.filePreviewPane} aria-label={t("files.show_preview")}>
      {paneEntry ? (
        <FilePreview entry={paneEntry} thumbnail={thumbnailOf(paneEntry)} />
      ) : (
        <p className={styles.muted}>{t("files.preview_none")}</p>
      )}
    </aside>
  ) : null;

  const content = (
    <div ref={twoFingerRef} className={styles.fileContentInner}>
      {!entries && !error && <p className={styles.muted}>{t("common.loading")}</p>}

      {shown && shown.length === 0 && (
        <p className={styles.muted}>{found.searching ? t("files.search_none") : t("files.empty")}</p>
      )}
      {found.error ? <ErrorNotice error={found.error} /> : null}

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
              tagColors={(fileTags[entry.path] ?? []).map((c) => TAG_CSS[c])}
              info={viewOpts.showInfo ? [kindLabel(entry), entry.type === "file" ? formatBytes(entry.size) : ""].filter(Boolean).join(" · ") : undefined}
              onActivate={(mods) => activate(entry, mods)}
              onMenu={(x, y) => {
                // 選んでいる物の上ならそのまま（まとめて操作する）。でなければその物を選ぶ
                if (!ms.has(entry.path)) choose(entry);
                setMenu({ entry, x, y });
              }}
              renaming={renaming === entry.path}
              onRename={(name) => void rename(entry, name)}
              onRenameCancel={() => {
                  setRenaming(null);
                  setFocusWanted({ path: entry.path });
                }}
            />
          ))}
        </div>
      )}

      {shown && shown.length > 0 && view === "list" && (
        <ul className={styles.fileList} style={{ "--file-row-scale": ROW_SCALES[viewOpts.rowScaleIndex] } as React.CSSProperties}>
          {listRows.map(({ entry, depth }) => (
            <FileRow
              key={entry.path}
              entry={entry}
              depth={depth}
              open={entry.type === "directory" ? rowOpen.has(entry.path) : null}
              onToggleOpen={() => toggleRow(entry.path)}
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
              onRenameCancel={() => {
                  setRenaming(null);
                  setFocusWanted({ path: entry.path });
                }}
            >
              {found.searching && <span className={styles.fileFoundIn}>{foundIn(entry, currentPath)}</span>}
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
      {found.truncated && <p className={styles.muted}>{t("files.search_truncated")}</p>}
      <SelectionBar ms={ms} total={order.length} />
    </div>
  );

  /** お気に入りのフォルダ（押すとそこを開く。長押し・右クリックで外す） */
  const favoriteBar = favorites.length > 0 && (
    <div className={twoColumn ? styles.fileFavoritesTree : styles.fileFavoritesBar} aria-label={t("files.favorites")}>
      {twoColumn && <span className={styles.fileFavoritesHead}>{t("files.favorites")}</span>}
      {favorites.map((f) => (
        <button
          key={f}
          type="button"
          className={currentPath === f ? styles.fileFavoriteOn : styles.fileFavorite}
          title={f}
          onClick={() => setCurrentPath(f)}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu(null);
            setFavMenu({ path: f, x: e.clientX, y: e.clientY });
          }}
        >
          ★ {f.split("/").pop() || f}
        </button>
      ))}
    </div>
  );

  return (
    <div
      className={styles.fileBrowser}
      data-shortcut-scope="project"
      tabIndex={-1}
      ref={(el) => {
        rootRef.current = el;
        dropRef(el);
      }}
      {...FOLDER_DROP}
      {...PROJECT_FOLDER_FROM}
      data-drop-dir={currentPath}
      {...osDrop}
      onKeyDown={onKeyDown}
    >
      {refs.dialog}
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
        {locationPicker}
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
        <SearchField value={query} onChange={setQuery} placeholder={t("files.search")} />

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
          <button
            type="button"
            className={styles.previewIconButton}
            aria-label={t("files.options")}
            title={t("files.options")}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setOptionsMenu({ x: r.right, y: r.bottom + 2 });
            }}
          >
            <Icon name="more" />
          </button>
          <label className={styles.uploadButton}>
            {t("files.upload")}
            <input
              type="file"
              multiple
              onChange={(e) => {
                void handleUpload(e.target.files ? [...e.target.files] : null);
                // 同じファイルをもう一度選べるようにする
                e.target.value = "";
              }}
              disabled={uploading}
              hidden
            />
          </label>
          <LockButton locked={locked} onToggle={() => setLocked((v) => !v)} />
        </span>
      </div>

      {uploading && (
        <div className={styles.uploadProgress}>
          <div className={styles.uploadProgressBar} style={{ width: `${Math.round(uploadProgress * 100)}%` }} />
          <span>
            {uploadCount.of > 1 && `${uploadCount.n}/${uploadCount.of}　`}
            {Math.round(uploadProgress * 100)}%
          </span>
        </div>
      )}

      <PanelActivity running={importing !== null} runningLabel={importing ?? undefined} failure={importFailure} />
      {importDone && <p className={styles.structuralAddNotice}>{importDone}</p>}

      {error ? <ErrorNotice error={error} onRetry={() => void load(currentPath)} /> : null}

      {twoColumn ? (
        <div className={styles.fileColumns}>
          <div className={styles.fileTreePane}>
            {favoriteBar}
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
              onMenu={(entry, x, y) => setMenu({ entry, x, y, fromTree: true })}
            />
          </div>
          <div className={styles.fileContentPane} {...backgroundMenu}>
            {content}
          </div>
          {previewPaneEl}
        </div>
      ) : (
        <div className={styles.fileSplit}>
          <div className={styles.fileContentFill} {...backgroundMenu}>
            {favoriteBar}
            {content}
          </div>
          {previewPaneEl}
        </div>
      )}

      {optionsMenu && (
        <PopupMenu
          alignRight
          x={optionsMenu.x}
          y={optionsMenu.y}
          onClose={() => setOptionsMenu(null)}
          items={[
            ...(["name", "size", "modified", "kind"] as const).map((k, i) => ({
              key: `sort-${k}`,
              label: `${i === 0 ? `${t("files.sort_by")}: ` : ""}${t(`files.sort_${k}` as MessageKey)}`,
              checked: viewOpts.sortKey === k,
              keepOpen: true,
              onSelect: () => setViewOpts({ sortKey: k }),
            })),
            { key: "sort-desc", label: t("files.sort_desc"), checked: viewOpts.sortDir === "desc", keepOpen: true, onSelect: () => setViewOpts({ sortDir: viewOpts.sortDir === "desc" ? "asc" : "desc" }) },
            {
              key: "tagfilter",
              label: t("files.tag_filter"),
              separator: true,
              children: [
                { key: "tf-all", label: t("files.tag_all"), checked: !viewOpts.tagFilter, onSelect: () => setViewOpts({ tagFilter: null }) },
                ...TAG_COLORS.map((c) => ({
                  key: `tf-${c}`,
                  label: t(`files.tag.${c}` as MessageKey),
                  checked: viewOpts.tagFilter === c,
                  icon: <span className={styles.tagDot} style={{ background: TAG_CSS[c] }} />,
                  onSelect: () => setViewOpts({ tagFilter: c }),
                })),
              ],
            },
            { key: "info", label: t("files.show_info"), checked: viewOpts.showInfo, onSelect: () => setViewOpts({ showInfo: !viewOpts.showInfo }) },
            { key: "pane", label: t("files.show_preview"), checked: viewOpts.previewPane, onSelect: () => setViewOpts({ previewPane: !viewOpts.previewPane }) },
            {
              key: "rows",
              label: t("files.row_size"),
              separator: true,
              inline: [
                { key: "smaller", label: t("files.row_smaller"), content: "−", disabled: viewOpts.rowScaleIndex === 0, onSelect: () => setViewOpts({ rowScaleIndex: Math.max(0, viewOpts.rowScaleIndex - 1) }) },
                { key: "value", label: t("files.row_size"), content: `${Math.round(ROW_SCALES[viewOpts.rowScaleIndex] * 100)}%`, value: true, onSelect: () => setViewOpts({ rowScaleIndex: 1 }) },
                { key: "larger", label: t("files.row_larger"), content: "+", disabled: viewOpts.rowScaleIndex === ROW_SCALES.length - 1, onSelect: () => setViewOpts({ rowScaleIndex: Math.min(ROW_SCALES.length - 1, viewOpts.rowScaleIndex + 1) }) },
              ],
            },
          ]}
        />
      )}
      {quickLook && (() => {
        const ql = shown?.find((x) => x.path === selected);
        return ql ? (
          <div className={styles.modalOverlay} onClick={() => setQuickLook(false)}>
            <div className={styles.quickLook} role="dialog" aria-modal="true" aria-label={t("files.quick_look")} onClick={(e) => e.stopPropagation()}>
              <FilePreview entry={ql} thumbnail={thumbnailOf(ql)} large />
            </div>
          </div>
        ) : null;
      })()}
      {menu && <PopupMenu items={menu.fromTree && menu.entry ? treeActionsOf(menu.entry) : actionsOf(menu.entry)} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
      {favMenu && (
        <PopupMenu
          items={[{ key: "unfav", label: t("files.menu.unfavorite"), onSelect: () => toggleFavorite(favMenu.path) }]}
          x={favMenu.x}
          y={favMenu.y}
          onClose={() => setFavMenu(null)}
        />
      )}
      {prefabDrop && (
        <PopupMenu
          items={[
            { key: "prefab", label: t("files.prefab_drop.original"), onSelect: () => makePrefabs("make-prefab") },
            { key: "variant", label: t("files.prefab_drop.variant"), onSelect: () => makePrefabs("make-variant") },
          ]}
          x={prefabDrop.x}
          y={prefabDrop.y}
          onClose={() => setPrefabDrop(null)}
        />
      )}
      {confirmUpload && (
        <div className={styles.modalOverlay} onClick={() => setConfirmUpload(null)}>
          <div className={styles.modal} role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h2 className={styles.modalTitle}>{t("files.replace_title", { count: confirmUpload.names.length })}</h2>
            <p>
              {confirmUpload.names.map((n) => (
                <span key={n} style={{ display: "block" }}>
                  {n}
                </span>
              ))}
            </p>
            <div className={styles.modalActions}>
              <button type="button" className={styles.button} autoFocus onClick={() => setConfirmUpload(null)}>
                {t("downloads.cancel")}
              </button>
              <button
                type="button"
                className={`${styles.button} ${styles.buttonDanger}`}
                onClick={() => void uploadAll(confirmUpload.files, confirmUpload.dest)}
              >
                {t("files.replace")}
              </button>
            </div>
          </div>
        </div>
      )}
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


/** 拡張が登録した作れるものを、メニューの名前（「VRChat/Avatars/Expressions Menu」）の階層で並べる */
function creatableMenu(items: CreatableAsset[], onPick: (type: string) => void): PopupItem[] {
  type Node = { label: string; children: Map<string, Node>; type?: string };
  const root: Node = { label: "", children: new Map() };
  for (const it of items) {
    const parts = it.menu.split("/").filter(Boolean);
    let n = root;
    parts.forEach((part, i) => {
      let next = n.children.get(part);
      if (!next) {
        next = { label: part, children: new Map() };
        n.children.set(part, next);
      }
      if (i === parts.length - 1) next.type = it.type;
      n = next;
    });
  }
  const toItems = (n: Node, prefix: string): PopupItem[] =>
    [...n.children.values()].map((c, i) =>
      c.children.size > 0
        ? { key: `${prefix}/${c.label}`, label: c.label, children: toItems(c, `${prefix}/${c.label}`), separator: prefix === "" && i === 0 }
        : { key: `${prefix}/${c.label}`, label: c.label, onSelect: () => onPick(c.type!), separator: prefix === "" && i === 0 },
    );
  return toItems(root, "");
}
