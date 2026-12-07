"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLeaveWarning } from "@/lib/use-leave-warning";
import {
  cancelBrowserDownload,
  extractDownload,
  fetchDownloadFiles,
  fetchProjectFiles,
  searchBrowserFiles,
  fetchProjects,
  placeDownload,
  setCurrentProject,
  submitAssetOp,
  fsOp,
  type AssetOp,
  type BackgroundTasks,
  type FsLoc,
} from "@/lib/api";
import { awaitJobResult } from "@/lib/jobs";
import { latestGate } from "@/lib/latest-gate";
import { refreshBackgroundTasks, useBackgroundTasksFeed } from "@/lib/background-tasks-feed";
import { useUnityStatusFeed } from "@/lib/unity-status-feed";
import { toast } from "@/lib/toast";
import { formatBytes } from "@/lib/format";
import { PopupMenu, useContextMenuTrigger, type PopupItem } from "./PopupMenu";
import { ASSETS_CHANGED_EVENT, notifyAssetsChanged } from "@/lib/assets-changed";
import { awaitJobDone } from "@/lib/jobs";
import type { FileEntry, Project } from "@/lib/types";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import { FileIcon } from "./FileIcon";
import { Icon } from "./Icon";
import {
  FolderTree,
  IconTile,
  MAX_ICON,
  MIN_ICON,
  RowIcon,
  SearchField,
  foundIn,
  useExplorerView,
  useNameSearch,
  useTwoColumn,
} from "./explorer-parts";
import { useSearchShortcut } from "./useSearchShortcut";
import { PackageImportDialog } from "./PackageImportDialog";
import { startAssetDrag, type DraggedAsset } from "@/lib/asset-drag";
import { modsOf, useMultiSelect, useTwoFingerSelect, type ClickMods } from "@/lib/multi-select";
import { SelectionBar } from "./SelectionBar";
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

function formatSize(n: number | null): string {
  return n === null ? "" : formatBytes(n);
}

const isZip = (e: FileEntry) => e.type === "file" && /\.zip$/i.test(e.name);
const isPackage = (e: FileEntry) => e.type === "file" && /\.unitypackage$/i.test(e.name);
/** 中を見られる書庫（zip と .unitypackage。どちらも取り出さずに読む） */
const isArchive = (e: FileEntry) => isZip(e) || isPackage(e);

/**
 * `a/b.zip!/c/d` → 区切りの一覧（パンくず）。
 * zip の中の .unitypackage にも入れるので、`a.zip!/b.unitypackage!/Assets/x` のように重なる
 */
function crumbsOf(path: string): { label: string; path: string }[] {
  const out: { label: string; path: string }[] = [];
  const segments = path.split("!/");
  let prefix = "";
  segments.forEach((seg, i) => {
    let acc = "";
    for (const part of seg.split("/").filter(Boolean)) {
      acc = acc ? `${acc}/${part}` : part;
      // 中に入っている書庫（zip・.unitypackage）は、押すとその中の一番上へ
      const entered = i < segments.length - 1 && acc === seg.replace(/\/+$/, "");
      out.push({ label: part, path: `${prefix}${acc}${entered ? "!/" : ""}` });
    }
    prefix += `${seg}!/`;
  });
  return out;
}

/** ファイルパネルのコピー・切り取り（場所をまたいで貼り付けられる） */
type FileClip = { op: "copy" | "cut"; root: string; items: { path: string; name: string }[] };
let fileClipboard: FileClip | null = null;
function setFileClipboard(v: FileClip | null) {
  fileClipboard = v;
}

/** 1行（右クリック・長押しで操作のメニュー。名前を変えている間は欄を出す） */
function DownloadRow({
  entry,
  selected,
  renaming,
  onActivate,
  onMenu,
  onRename,
  onRenameCancel,
  onPointerDown,
  thumbnail = null,
  depth = 0,
  open = null,
  onToggleOpen,
  children,
}: {
  entry: FileEntry;
  /** 木の深さ（開いたフォルダの中は1段ずつ下げる） */
  depth?: number;
  /** フォルダなら開いているか（ファイルは null） */
  open?: boolean | null;
  onToggleOpen?: () => void;
  /** 画像なら小さな絵（Project パネルと同じ） */
  thumbnail?: string | null;
  selected: boolean;
  renaming: boolean;
  onActivate: (mods: ClickMods) => void;
  onMenu: (x: number, y: number) => void;
  onRename: (name: string) => void;
  onRenameCancel: () => void;
  onPointerDown: (e: React.PointerEvent) => void;
  children?: React.ReactNode;
}) {
  const trigger = useContextMenuTrigger(onMenu);
  const done = useRef(false);
  return (
    <li
      className={selected ? styles.downloadsRowOn : styles.downloadsRow}
      data-entry-path={entry.path}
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
        <span className={styles.downloadsName}>
          <FileIcon entry={entry} />
          <input
            className={`${styles.field} ${styles.fileRenameInput}`}
            defaultValue={entry.name}
            autoFocus
            onFocus={(e) => {
              const dot = entry.name.lastIndexOf(".");
              e.currentTarget.setSelectionRange(0, dot > 0 && entry.type === "file" ? dot : entry.name.length);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                done.current = true;
                onRename(e.currentTarget.value.trim());
              } else if (e.key === "Escape") {
                done.current = true;
                onRenameCancel();
              }
            }}
            onBlur={(e) => {
              if (!done.current) onRename(e.currentTarget.value.trim());
            }}
          />
        </span>
      ) : (
        <button
          type="button"
          className={styles.downloadsName}
          // ★disabled にしない。押せない部品には指・マウスの合図が届かず、運べず長押しのメニューも出なかった
          onPointerDown={(e) => {
            trigger.onPointerDown(e);
            onPointerDown(e);
          }}
          onClick={(e) => {
            if (trigger.consumedLongPress()) return;
            onActivate(modsOf(e));
          }}
          title={entry.name}
        >
          <RowIcon entry={entry} thumbnail={thumbnail} />
          <span>{entry.name}</span>
        </button>
      )}
      {children}
    </li>
  );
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
  fixedRoot,
  locationPicker,
}: {
  /**
   * 見る場所（"" はダウンロード、ほかはプロジェクトの id）。Project パネルの「見る場所」から
   * 渡される。行き先を選んでいる間だけは、ここでプロジェクトを選び直せる
   */
  fixedRoot?: string;
  /** Project パネルの「見る場所」の選択（渡されたら、自前の選択の代わりに出す） */
  locationPicker?: React.ReactNode;
  /** editor: 開いているプロジェクトにだけ取り込む。manage: 取り込む先のプロジェクトを選ぶ（選んだものが「選択中」になる） */
  scope: "editor" | "manage";
  /** 開いている（選択中の）プロジェクト */
  current: Project | null;
  onCurrentChange?: (p: Project) => void;
}) {
  const t = useT();
  const [root, setRoot] = useState<Root>(fixedRoot ?? DOWNLOADS);
  const [path, setPath] = useState("");
  // 「見る場所」を選び直したら、その一番上へ（props が変わったら state を合わせる React の型）
  const [prevFixedRoot, setPrevFixedRoot] = useState(fixedRoot);
  if (fixedRoot !== prevFixedRoot) {
    setPrevFixedRoot(fixedRoot);
    if (fixedRoot !== undefined) {
      setRoot(fixedRoot);
      setPath("");
    }
  }
  // --- 表示（リスト / アイコン・大きさ）と 2 カラム。Project パネルと同じもの -----------------
  const { view, setView, iconSize, setIconSize } = useExplorerView();
  const { ref: columnsRef, twoColumn } = useTwoColumn();
  useSearchShortcut(columnsRef);
  const [treeChildren, setTreeChildren] = useState<Map<string, FileEntry[]>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loadedEntries, setEntries] = useState<FileEntry[] | null>(null);
  // ★検索欄に打っている間は、見ているフォルダの下を名前で探した結果を一覧の代わりに出す（zip の中は探さない）
  const [query, setQuery] = useState("");
  const found = useNameSearch(query, path, (base, q, signal) =>
    searchBrowserFiles(base, q, root === DOWNLOADS ? undefined : root, signal),
  );
  const entries = found.searching ? found.results : loadedEntries;
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState<unknown>(null);
  /** 操作（置く・展開など）の失敗。★一覧の読み込みの失敗（error）と分ける。操作のあとの読み直しが error を消すので、理由が一瞬で消えていた */
  const [actionError, setActionError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // 展開・配置の途中で更新すると、終わったかが分からなくなり押し直してしまう。離れる前に確かめる
  useLeaveWarning(busy !== null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  /** 取り込む画面を出しているもの */
  const [importTarget, setImportTarget] = useState<FileEntry | null>(null);
  // ★複数選べる（Project パネルと同じ）
  const ms = useMultiSelect((entries ?? []).map((e) => e.path));
  const selected = ms.primary;
  const setSelected = ms.only;
  const [selectedAt, setSelectedAt] = useState(`${root}\n${path}`);
  if (selectedAt !== `${root}\n${path}`) {
    setSelectedAt(`${root}\n${path}`);
    if (ms.selected.length > 0 || ms.picking) ms.clear();
  }
  const twoFingerRef = useTwoFingerSelect("data-entry-path", ms.range);
  /** 右クリック・長押しした物が選択に入っていればまとめて、でなければその物だけ */
  const targetsOf = (e: FileEntry): FileEntry[] =>
    ms.has(e.path) && ms.selected.length > 1 ? (entries ?? []).filter((x) => ms.has(x.path)) : [e];
  const [menu, setMenu] = useState<{ entry: FileEntry | null; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<FileEntry[] | null>(null);
  const inZip = root === DOWNLOADS && path.includes("!/");
  // 一番外が zip のときだけ展開できる（.unitypackage は取り込むもの）
  const zipPath = inZip && /\.zip$/i.test(path.split("!/")[0]) ? path.split("!/")[0] : null;
  /** .unitypackage の中を見ている */
  const inPackage = inZip && /\.unitypackage!\//i.test(path);

  useEffect(() => {
    fetchProjects()
      .then((r) => setProjects(r.projects))
      .catch(setError);
  }, []);

  // --- 落としている・展開しているもの（ファイルタブの上に出す） ----------------------------
  // 終わったものは、下の一覧の読み直し（落とし物の場所は3秒おき）と、展開を押したときの読み直しで増える
  // ★一覧は画面全体で1本（lib/background-tasks-feed）。以前は何も動いていなくても5秒おきに読み、
  //   届くたびに描き直していた。裏の仕事の数（Unity の状態に相乗り）が 0 で、ここにも何も出ていなければ
  //   読まない。中身が変わらなければ同じオブジェクトが届くので描き直さない（2026-11-15）
  const [tasks, setTasks] = useState<BackgroundTasks | null>(null);
  const activity = useMemo(
    () =>
      tasks
        ? {
            downloads: tasks.downloads.filter((d) => d.state === "inProgress"),
            extracts: tasks.tasks.filter((x) => x.kind === "extract" && x.state === "running"),
          }
        : null,
    [tasks],
  );
  const activeCount = (activity?.downloads.length ?? 0) + (activity?.extracts.length ?? 0);
  const refreshActivity = useCallback(async () => {
    try {
      setTasks(await refreshBackgroundTasks());
    } catch {
      // 見えないだけ（一覧はそのまま使える）
    }
  }, []);
  const [backgroundCount, setBackgroundCount] = useState(0);
  useUnityStatusFeed((st) => setBackgroundCount(st?.background ?? 0));
  useBackgroundTasksFeed(setTasks, { intervalMs: 1500, enabled: backgroundCount > 0 || activeCount > 0 });

  // ★場所を移った後に前の場所の返事が届くと、今の一覧を上書きしていた。いちばん新しい読み込みの
  //   返事だけを使う（2026-11-15）
  const [loadGate] = useState(latestGate);
  const load = useCallback(async (r: Root, p: string) => {
    const seq = loadGate.next();
    try {
      const res = r === DOWNLOADS ? await fetchDownloadFiles(p) : await fetchProjectFiles(r, p);
      if (!loadGate.isLatest(seq)) return;
      setEntries(res.entries);
      setError(null);
    } catch (e) {
      if (!loadGate.isLatest(seq)) return;
      setError(e);
    }
  }, [loadGate]);

  // 落としている間に増えるので、落とし物の場所は見えている間だけ数秒おきに読み直す（zip の中は
  // 変わらない）。プロジェクトの中は、ファイルが変わった合図（ASSETS_CHANGED_EVENT）で読み直す
  useEffect(() => {
    const first = window.setTimeout(() => void load(root, path), 0);
    // プロジェクトの中も、合図の届かない変更（Claude の取り込みなど）のためにゆっくり読み直す
    const id = inZip
      ? undefined
      : window.setInterval(
          () => {
            if (document.visibilityState === "visible") void load(root, path);
          },
          root === DOWNLOADS ? 3000 : 15000,
        );
    const onChanged = () => void load(root, path);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load(root, path);
    };
    window.addEventListener(ASSETS_CHANGED_EVENT, onChanged);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(first);
      if (id) window.clearInterval(id);
      window.removeEventListener(ASSETS_CHANGED_EVENT, onChanged);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [root, path, inZip, load]);

  /** 画像の小さな絵（書庫の中は読めないので出さない） */
  const thumbOf = (e: FileEntry): string | null => {
    if (e.type !== "file" || e.path.includes("!/") || !/\.(png|jpe?g|gif|webp)$/i.test(e.name)) return null;
    const q = new URLSearchParams({ path: e.path });
    if (root !== DOWNLOADS) q.set("project", root);
    return `/api/browser/files/thumb?${q}`;
  };
  // 左のフォルダの木（開いたところだけ読む）。場所が変わったら読み直す
  const loadTree = useCallback(
    async (dir: string) => {
      try {
        const res = root === DOWNLOADS ? await fetchDownloadFiles(dir) : await fetchProjectFiles(root, dir);
        setTreeChildren((m) => new Map(m).set(dir, res.entries));
      } catch {
        // 木が読めないだけ（右の一覧は別に出る）
      }
    },
    [root],
  );
  useEffect(() => {
    if (!twoColumn) return;
    const timer = window.setTimeout(() => {
      setTreeChildren(new Map());
      setExpanded(new Set());
      void loadTree("");
    }, 0);
    return () => window.clearTimeout(timer);
  }, [twoColumn, loadTree]);
  const toggleTree = (dir: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else {
        next.add(dir);
        if (!treeChildren.has(dir)) void loadTree(dir);
      }
      return next;
    });
  };

  const [rowOpen, setRowOpen] = useState<Set<string>>(new Set());
  const [rowOpenAt, setRowOpenAt] = useState(`${root}\n${path}`);
  if (rowOpenAt !== `${root}\n${path}`) {
    setRowOpenAt(`${root}\n${path}`);
    setRowOpen(new Set());
  }
  const toggleRow = (dir: string) => {
    setRowOpen((old) => {
      const next = new Set(old);
      if (next.has(dir)) next.delete(dir);
      else {
        next.add(dir);
        if (!treeChildren.has(dir)) void loadTree(dir);
      }
      return next;
    });
  };

  const go = (r: Root, p: string) => {
    if (r !== root) {
      setEntries(null);
      setNotice(null);
      setActionError(null);
      setQuery("");
    }
    setRoot(r);
    setPath(p);
  };

  const open = (e: FileEntry) => {
    setSelected(e.path);
    // 探した結果からフォルダ・書庫を開いたら、検索をやめてそこを出す
    if (e.type === "directory" || isArchive(e)) setQuery("");
    if (e.type === "directory") go(root, e.path);
    // zip の中の .unitypackage にも入れる（.unitypackage の中にはもう書庫は無い）
    else if (isArchive(e) && root === DOWNLOADS && !inPackage) go(root, `${e.path}!/`);
  };

  const run = async (key: string, work: () => Promise<string | null>) => {
    setBusy(key);
    setActionError(null);
    setNotice(null);
    try {
      setNotice(await work());
    } catch (e) {
      setActionError(e);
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
        setActionError(e);
        return;
      }
    }
    go(DOWNLOADS, "");
    importInto(entry);
  };

  // ★展開は裏で進める（パネルを止めない・できたフォルダへ移らない。以前は終わるまで全部のボタンが
  //   押せず、終わると展開したフォルダへ勝手に移っていた）。進み具合は上の一覧と、右上の Unity の
  //   状態から開く「裏の仕事」に出る。終わったら知らせて、今見ている場所を読み直す
  const extract = (zip: string, name: string) => {
    setActionError(null);
    setNotice(null);
    void extractDownload(zip)
      .then(() => toast(t("downloads.extracted", { name })))
      .catch((e) => {
        setActionError(e);
        toast(t("downloads.extract_failed", { name }), "error");
      })
      .finally(() => void load(root, path));
    // 展開が始まったことを、上の一覧にすぐ出す
    window.setTimeout(() => void refreshActivity(), 300);
  };



  // --- 操作（新規フォルダ・名前を変更・削除・コピー／切り取り／貼り付け） -------------------------
  // 開いているプロジェクトの Assets の中は Unity の中で操作する（参照を保つ）。それ以外はファイルとして
  const locOf = (r: string): FsLoc => (r === DOWNLOADS ? { kind: "download" } : { kind: "project", project: r });
  const openAssets = (r: string, p: string) => r === current?.id && (p === "Assets" || p.startsWith("Assets/"));
  const canEdit = !inZip && !pick;

  /** Unity の操作を待って、できたもののパスを返す */
  const assetOp = async (body: AssetOp) => {
    const job = await submitAssetOp(body);
    const res = await awaitJobResult<{ path: string }>(job.id, "files.op_failed");
    notifyAssetsChanged();
    return res?.path ?? null;
  };

  const newFolder = (dir: string) =>
    run(dir || "/", async () => {
      const made = openAssets(root, dir)
        ? await assetOp({ op: "create-folder", path: dir, newName: t("files.new_folder_name") })
        : (await fsOp({ op: "mkdir", loc: locOf(root), path: dir, newName: t("files.new_folder_name") })).path;
      if (made) {
        setSelected(made);
        setRenaming(made);
      }
      return null;
    });

  const renameEntry = (e: FileEntry, name: string) => {
    setRenaming(null);
    if (!name || name === e.name) return;
    void run(e.path, async () => {
      const made = openAssets(root, e.path)
        ? await assetOp({ op: "rename", path: e.path, newName: name })
        : (await fsOp({ op: "rename", loc: locOf(root), path: e.path, newName: name })).path;
      if (made) setSelected(made);
      return null;
    });
  };

  const deleteEntries = (list: FileEntry[]) => {
    setConfirmDelete(null);
    void run(list[0]?.path ?? "/", async () => {
      for (const e of list) {
        if (openAssets(root, e.path)) await assetOp({ op: "delete", path: e.path });
        else await fsOp({ op: "delete", loc: locOf(root), path: e.path });
      }
      ms.clear();
      toast(t("files.deleted", { name: list.length === 1 ? list[0].name : t("select.items", { count: list.length }) }));
      return null;
    });
  };

  const clipOf = (op: "copy" | "cut", list: FileEntry[]) =>
    setFileClipboard({ op, root, items: list.map((x) => ({ path: x.path, name: x.name })) });

  const paste = (dir: string) => {
    const clip = fileClipboard;
    if (!clip) return;
    void run(dir || "/", async () => {
      let made: string | null = null;
      for (const item of clip.items) {
        if (openAssets(clip.root, item.path) && openAssets(root, dir)) {
          made = await assetOp({ op: clip.op === "cut" ? "move" : "copy", path: item.path, dest: dir });
        } else {
          const res = await fsOp({
            op: clip.op === "cut" ? "move" : "copy",
            loc: locOf(clip.root),
            path: item.path,
            to: { loc: locOf(root), dir },
          });
          if (res.refreshJob) {
            setNotice(t("files.refreshing", { name: item.name }));
            await awaitJobDone(res.refreshJob, "files.refresh_failed");
            notifyAssetsChanged();
          }
          made = res.path;
        }
      }
      if (clip.op === "cut") setFileClipboard(null);
      if (made && clip.items.length === 1) setSelected(made);
      const name = clip.items.length === 1 ? clip.items[0].name : t("select.items", { count: clip.items.length });
      toast(t(clip.op === "cut" ? "files.moved" : "files.copied", { name, path: made && clip.items.length === 1 ? made : dir || "/" }));
      return null;
    });
  };

  const copyPathOf = (e: FileEntry) => {
    void navigator.clipboard?.writeText(e.path).then(
      () => toast(t("files.path_copied", { path: e.path })),
      () => toast(e.path, "info"),
    );
  };

  /** 右クリック・長押しのメニュー。entry が null なら空いた所（今のフォルダ） */
  const menuOf = (e: FileEntry | null): PopupItem[] => {
    const dir = e?.type === "directory" ? e.path : path;
    const items: PopupItem[] = [];
    const isBusy = busy !== null;
    const targets = e ? targetsOf(e).filter((x) => !(openAssets(root, x.path) && x.path === "Assets")) : [];
    const many = targets.length > 1;
    if (e) items.push({ key: "open", label: t("files.menu.open"), disabled: many, onSelect: () => open(e) });
    if (e && !ms.picking)
      items.push({ key: "select", label: t("select.start"), onSelect: () => { ms.click(e.path, { ctrl: !ms.has(e.path) }); ms.setPicking(true); } });
    if (canEdit) {
      items.push({ key: "mkdir", label: t("files.create.folder_new"), separator: !!e, disabled: isBusy, onSelect: () => void newFolder(dir) });
      if (e && targets.length > 0) {
        items.push(
          { key: "rename", label: t("files.menu.rename"), disabled: isBusy || many, onSelect: () => setRenaming(e.path) },
          { key: "copy", label: t("files.menu.copy"), separator: true, onSelect: () => clipOf("copy", targets) },
          { key: "cut", label: t("files.menu.cut"), onSelect: () => clipOf("cut", targets) },
        );
      }
      items.push({ key: "paste", label: t("files.menu.paste"), separator: !e, disabled: isBusy || !fileClipboard, onSelect: () => paste(dir) });
    }
    if (e) {
      items.push({ key: "path", label: t("files.menu.copy_path"), separator: true, onSelect: () => copyPathOf(e) });
      if (root === DOWNLOADS && canEdit && (isPackage(e) || isZip(e)))
        items.push({
          key: "import",
          label: scope === "editor" ? t("browser.import") : t("downloads.import_to"),
          disabled: isBusy || (scope === "editor" && !current),
          onSelect: () => (scope === "editor" ? importInto(e) : startPick("import", e)),
        });
      if (root === DOWNLOADS && canEdit && isZip(e))
        items.push({ key: "extract", label: t("downloads.extract"), disabled: isBusy, onSelect: () => void extract(e.path, e.name) });
      if (root === DOWNLOADS && canEdit)
        items.push({ key: "add", label: t("downloads.add_to"), disabled: isBusy || projects.length === 0, onSelect: () => startPick("place", e) });
      if (canEdit && targets.length > 0)
        items.push({ key: "delete", label: t("files.menu.delete"), separator: true, disabled: isBusy, onSelect: () => setConfirmDelete(targets) });
    }
    return items;
  };

  /** キー操作（Project パネルと同じ）。名前を変えている間・文字を打つ欄では使わない */
  const onKeyDown = (ev: React.KeyboardEvent) => {
    const tag = (ev.target as HTMLElement).tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || renaming || !canEdit) return;
    const e = (entries ?? []).find((x) => x.path === selected) ?? null;
    const mod = ev.ctrlKey || ev.metaKey;
    const k = ev.key.toLowerCase();
    const targets = e ? targetsOf(e) : [];
    if (mod && k === "a") ms.selectAll();
    else if (ev.key === "Escape" && !menu && (ms.selected.length > 1 || ms.picking)) ms.clear();
    else if (ev.key === "F2" && e && targets.length === 1) setRenaming(e.path);
    else if (ev.key === "Delete" && e) setConfirmDelete(targets);
    else if (mod && k === "c" && e) clipOf("copy", targets);
    else if (mod && k === "x" && e) clipOf("cut", targets);
    else if (mod && k === "v") paste(path);
    else if (ev.key === "Enter" && e) open(e);
    else return;
    ev.preventDefault();
  };

  const bgTrigger = useContextMenuTrigger((x, y) => setMenu({ entry: null, x, y }));
  const onBackground =
    <E extends React.SyntheticEvent>(h: (e: E) => void) =>
    (e: E) => {
      if ((e.target as Element).closest("[data-entry-path], select, input, button")) return;
      h(e);
    };

  /**
   * 運べるもの。開いているプロジェクトのアセットは Hierarchy・Inspector へ、落としたもの・ほかの
   * プロジェクトのものは Project パネルのフォルダへ（追加・取り込み）。zip の中はまだ運べない
   */
  const dragOf = (e: FileEntry): DraggedAsset | null => {
    const first = dragOne(e);
    if (!first || !ms.has(e.path) || ms.selected.length < 2) return first;
    const more = (entries ?? [])
      .filter((x) => x.path !== e.path && ms.has(x.path))
      .map(dragOne)
      .filter((a): a is DraggedAsset => a !== null);
    return { ...first, more };
  };
  const dragOne = (e: FileEntry): DraggedAsset | null => {
    if (inZip || pick) return null;
    if (root === DOWNLOADS) return { path: e.path, name: e.name, from: "download" };
    if (root === current?.id)
      return e.type === "file" && e.path.startsWith("Assets/") ? { path: e.path, name: e.name, from: "asset" } : null;
    return { path: e.path, name: e.name, from: "project", project: root };
  };

  const btn = `${styles.button} ${styles.buttonSm}`;
  const rootName = root === DOWNLOADS ? t("downloads.root") : (projects.find((p) => p.id === root)?.name ?? root);
  // 行き先を選んでいる間はフォルダだけ
  const shownEntries = (entries ?? []).filter((e) => !pick || e.type === "directory");
  // ★リスト表示では、フォルダをその場で開いて中も並べられる（Project を見ているときと同じ木）
  const listRows: { entry: FileEntry; depth: number }[] = [];
  const pushRows = (list: FileEntry[], depth: number) => {
    for (const e of list.filter((x) => !pick || x.type === "directory")) {
      listRows.push({ entry: e, depth });
      if (e.type === "directory" && rowOpen.has(e.path) && !found.searching)
        pushRows(treeChildren.get(e.path) ?? [], depth + 1);
    }
  };
  pushRows(entries ?? [], 0);
  const fileList = view === "icons" && !pick ? (
      <div className={styles.iconGrid} ref={twoFingerRef}>
        {shownEntries.map((e) => (
          <IconTile
            key={e.path}
            entry={e}
            size={iconSize}
            selected={ms.has(e.path)}
            thumbnail={thumbOf(e)}
            drag={dragOf(e)}
            dropTarget={false}
            renaming={renaming === e.path}
            onRename={(name) => renameEntry(e, name)}
            onRenameCancel={() => setRenaming(null)}
            onActivate={(mods) => {
              if (!ms.click(e.path, mods)) open(e);
            }}
            onMenu={(x, y) => {
              if (!ms.has(e.path)) setSelected(e.path);
              setMenu({ entry: e, x, y });
            }}
          />
        ))}
      </div>
  ) : (
      <ul className={styles.downloadsList} ref={twoFingerRef}>
          {listRows.map(({ entry: e, depth }) => (
              <DownloadRow
                key={e.path}
                entry={e}
                depth={depth}
                open={e.type === "directory" ? rowOpen.has(e.path) : null}
                onToggleOpen={() => toggleRow(e.path)}
                selected={ms.has(e.path)}
                renaming={renaming === e.path}
                onActivate={(mods) => {
                  if (!ms.click(e.path, mods)) open(e);
                }}
                onMenu={(x, y) => {
                  if (!ms.has(e.path)) setSelected(e.path);
                  setMenu({ entry: e, x, y });
                }}
                onRename={(name) => renameEntry(e, name)}
                onRenameCancel={() => setRenaming(null)}
                onPointerDown={(ev) => startAssetDrag(ev, dragOf(e))}
                thumbnail={thumbOf(e)}
              >
                {found.searching && <span className={styles.fileFoundIn}>{foundIn(e, path)}</span>}
                <span className={styles.downloadsSize}>{formatSize(e.size)}</span>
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
                    <button type="button" className={btn} disabled={busy !== null} onClick={() => setConfirmDelete([e])}>
                      {t("browser.delete")}
                    </button>
                  </span>
                )}
              </DownloadRow>
            ))}
        </ul>
    );

  const pickProject = pick && root !== DOWNLOADS ? projects.find((p) => p.id === root) : null;

  return (
    <div
      ref={columnsRef}
      className={styles.downloadsPanel}
      data-shortcut-scope="files"
      onKeyDown={onKeyDown}
      onContextMenu={onBackground(bgTrigger.onContextMenu)}
      onPointerDown={onBackground(bgTrigger.onPointerDown)}
      onPointerMove={bgTrigger.onPointerMove}
      onPointerUp={bgTrigger.onPointerUp}
      onPointerCancel={bgTrigger.onPointerCancel}
    >
      {menu && <PopupMenu items={menuOf(menu.entry)} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
      {confirmDelete && (
        <div className={styles.modalOverlay} onClick={() => setConfirmDelete(null)}>
          <div className={styles.modal} role="alertdialog" aria-modal="true" onClick={(ev) => ev.stopPropagation()}>
            <h2 className={styles.modalTitle}>
              {t("files.delete_title", {
                name: confirmDelete.length === 1 ? confirmDelete[0].name : t("select.items", { count: confirmDelete.length }),
              })}
            </h2>
            <p>{t("downloads.delete_note")}</p>
            <div className={styles.modalActions}>
              <button type="button" className={styles.button} autoFocus onClick={() => setConfirmDelete(null)}>
                {t("downloads.cancel")}
              </button>
              <button type="button" className={`${styles.button} ${styles.buttonDanger}`} onClick={() => deleteEntries(confirmDelete)}>
                {t("files.menu.delete")}
              </button>
            </div>
          </div>
        </div>
      )}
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
      {activeCount > 0 && activity && (
        <ul className={styles.downloadsActivity} aria-label={t("downloads.activity")}>
          {activity.downloads.map((d) => (
            <li key={`dl-${d.id ?? d.name}`} className={styles.taskRow}>
              <div className={styles.taskRowHead}>
                <span className={styles.taskKind}>{t("tasks.download")}</span>
                <span className={styles.taskName} title={d.name}>{d.name}</span>
                <span className={styles.taskMeta}>
                  {d.totalBytes > 0 ? `${formatBytes(d.receivedBytes)} / ${formatBytes(d.totalBytes)}` : formatBytes(d.receivedBytes)}
                </span>
                {d.id && (
                  <button
                    type="button"
                    className={`${styles.button} ${styles.buttonSm}`}
                    onClick={() => void cancelBrowserDownload(d.id!).then(() => refreshActivity(), setActionError)}
                  >
                    {t("tasks.cancel")}
                  </button>
                )}
              </div>
              <span className={styles.browserDownloadProgress}>
                <span
                  style={{ width: d.totalBytes > 0 ? `${Math.floor((d.receivedBytes / d.totalBytes) * 100)}%` : "100%" }}
                  className={d.totalBytes > 0 ? undefined : styles.browserDownloadProgressUnknown}
                />
              </span>
            </li>
          ))}
          {activity.extracts.map((x) => (
            <li key={x.id} className={styles.taskRow}>
              <div className={styles.taskRowHead}>
                <span className={styles.taskKind}>{t("tasks.extract")}</span>
                <span className={styles.taskName} title={x.label}>{x.label}</span>
                <span className={styles.taskMeta}>{x.total ? t("tasks.items", { done: x.done ?? 0, total: x.total }) : ""}</span>
              </div>
              <span className={styles.browserDownloadProgress}>
                <span
                  style={{ width: x.progress !== null ? `${Math.floor(x.progress * 100)}%` : "100%" }}
                  className={x.progress !== null ? undefined : styles.browserDownloadProgressUnknown}
                />
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className={styles.downloadsBar}>
        {locationPicker && !pick ? (
          locationPicker
        ) : (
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
        )}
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
        {!inZip && <SearchField value={query} onChange={setQuery} placeholder={t("files.search")} />}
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
        </span>
      </div>
      {inZip && <p className={styles.muted}>{t(inPackage ? "downloads.in_package" : "downloads.in_zip")}</p>}
      {error !== null && <ErrorNotice error={error} />}
      {actionError !== null && <ErrorNotice error={actionError} onDismiss={() => setActionError(null)} />}
      {notice && <p className={styles.muted}>{notice}</p>}
      {entries !== null && entries.length === 0 && !error && (
        <p className={styles.muted}>
          {found.searching
            ? t("files.search_none")
            : path || root !== DOWNLOADS
              ? t("downloads.empty_folder")
              : t("downloads.empty")}
        </p>
      )}
      {found.error ? <ErrorNotice error={found.error} /> : null}
      {found.truncated && <p className={styles.muted}>{t("files.search_truncated")}</p>}
      {twoColumn && !pick ? (
        <div className={styles.fileColumns}>
          <div className={styles.fileTreePane}>
            <button
              type="button"
              className={path === "" ? styles.folderTreeRowOn : styles.folderTreeRow}
              onClick={() => go(root, "")}
            >
              {rootName}
            </button>
            <FolderTree
              path=""
              depth={0}
              current={path}
              expanded={expanded}
              childrenOf={treeChildren}
              onToggle={toggleTree}
              onOpen={(p) => go(root, p)}
              dropTargets={false}
            />
          </div>
          <div className={styles.fileContentPane}>{fileList}</div>
        </div>
      ) : (
        fileList
      )}
      <SelectionBar ms={ms} total={(entries ?? []).length} />
    </div>
  );
}
