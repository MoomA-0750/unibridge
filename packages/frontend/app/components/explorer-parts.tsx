"use client";

import { useEffect, useRef, useState } from "react";
import type { FileEntry } from "@/lib/types";
import { startAssetDrag, type DraggedAsset } from "@/lib/asset-drag";
import { modsOf, type ClickMods } from "@/lib/multi-select";
import { useContextMenuTrigger } from "./PopupMenu";
import { FileIcon } from "./FileIcon";
import { Icon } from "./Icon";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Project パネル（今のプロジェクト・ダウンロード・ほかのプロジェクト）で共通に使う、
// エクスプローラーの部品: リスト / アイコン表示と大きさ（端末に覚えさせる）、2 カラムの
// フォルダの木、行の頭の絵、アイコンの1つ、名前を変える欄
// ---------------------------------------------------------------------------

export type ViewMode = "list" | "icons";
export const VIEW_KEY = "unibridge.files.view";
export const SIZE_KEY = "unibridge.files.iconSize";
export const MIN_ICON = 48;
export const MAX_ICON = 160;
/** これより広いパネルでは 2 カラム（左にフォルダの木）。狭いときは中身だけ（Unity の 1 カラム表示） */
export const TWO_COLUMN_MIN_WIDTH = 560;

export function readStored<T>(key: string, fallback: T, parse: (v: string) => T | null): T {
  try {
    const v = window.localStorage.getItem(key);
    if (v === null) return fallback;
    return parse(v) ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeStored(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 覚えられないだけ
  }
}

/** フォルダに付ける受け口の印（落としたもの・ほかのプロジェクトのものを、そのフォルダへ追加する） */
export const FOLDER_DROP = { "data-asset-drop": "", "data-asset-from": "download,project,asset" } as const;

/** 名前を変える欄（Unity と同じく、拡張子の前までを選んだ状態で出す。Enter・欄の外で決める、Esc でやめる） */
export function RenameInput({ name, onCommit, onCancel }: { name: string; onCommit: (v: string) => void; onCancel: () => void }) {
  const done = useRef(false);
  return (
    <input
      className={`${styles.field} ${styles.fileRenameInput}`}
      spellCheck={false}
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
export function RowIcon({ entry, thumbnail }: { entry: FileEntry; thumbnail: string | null }) {
  if (!thumbnail) return <FileIcon entry={entry} />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img className={styles.fileRowThumb} src={thumbnail} alt="" draggable={false} loading="lazy" />;
}

/** 左のフォルダの木（開いたところだけ読む） */
export function FolderTree({
  path,
  depth,
  current,
  expanded,
  childrenOf,
  onToggle,
  onOpen,
  dropTargets = true,
  onMenu,
}: {
  /** 行の右クリック・長押し */
  onMenu?: (entry: FileEntry, x: number, y: number) => void;
  path: string;
  depth: number;
  current: string;
  expanded: Set<string>;
  childrenOf: Map<string, FileEntry[]>;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
  /** フォルダを、運んできたものの受け口にする（今のプロジェクトの中だけ） */
  dropTargets?: boolean;
}) {
  const dirs = childrenOf.get(path)?.filter((e) => e.type === "directory") ?? [];
  return (
    <ul className={styles.folderTree}>
      {dirs.map((d) => {
        const open = expanded.has(d.path);
        return (
          <li key={d.path}>
            <FolderTreeRow
              entry={d}
              depth={depth}
              open={open}
              current={d.path === current}
              dropTargets={dropTargets}
              onToggle={onToggle}
              onOpen={onOpen}
              onMenu={onMenu}
            />
            {open && (
              <FolderTree
                path={d.path}
                depth={depth + 1}
                current={current}
                expanded={expanded}
                childrenOf={childrenOf}
                onToggle={onToggle}
                onOpen={onOpen}
                dropTargets={dropTargets}
                onMenu={onMenu}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

function FolderTreeRow({
  entry,
  depth,
  open,
  current,
  dropTargets,
  onToggle,
  onOpen,
  onMenu,
}: {
  entry: FileEntry;
  depth: number;
  open: boolean;
  current: boolean;
  dropTargets: boolean;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
  onMenu?: (entry: FileEntry, x: number, y: number) => void;
}) {
  const trigger = useContextMenuTrigger((x, y) => onMenu?.(entry, x, y));
  const { consumedLongPress, ...handlers } = trigger;
  return (
    <div
      className={current ? styles.folderTreeRowOn : styles.folderTreeRow}
      style={{ paddingLeft: 4 + depth * 12 }}
      {...(dropTargets ? { ...FOLDER_DROP, "data-drop-dir": entry.path } : {})}
      {...(onMenu ? handlers : {})}
    >
      <button type="button" className={styles.folderTreeArrow} onClick={() => onToggle(entry.path)} aria-label={entry.name}>
        <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
      </button>
      <button
        type="button"
        className={styles.folderTreeName}
        onClick={() => {
          if (!consumedLongPress()) onOpen(entry.path);
        }}
      >
        <FileIcon entry={entry} /> {entry.name}
      </button>
    </div>
  );
}

/** タグの色の点 */
export function TagDots({ colors }: { colors: string[] }) {
  return (
    <span className={styles.tagDots} aria-hidden>
      {colors.map((c) => (
        <span key={c} className={styles.tagDot} style={{ background: c }} />
      ))}
    </span>
  );
}

/** アイコン表示の1つ（右クリック・長押しで操作のメニュー） */
export function IconTile({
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
  dropTarget = true,
  info,
  tagColors,
}: {
  /** 付いているタグの色（CSS の色） */
  tagColors?: string[];
  /** 名前の下に出す小さな情報（大きさ・種類） */
  info?: string;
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
  /** フォルダを、運んできたものの受け口にする（今のプロジェクトの中だけ） */
  dropTarget?: boolean;
}) {
  const trigger = useContextMenuTrigger(onMenu);
  return (
    <button
      type="button"
      className={selected ? styles.iconTileOn : styles.iconTile}
      style={{ width: size + 16 }}
      title={entry.name}
      data-entry-path={entry.path}
      {...(dropTarget && entry.type === "directory" ? { ...FOLDER_DROP, "data-drop-dir": entry.path } : {})}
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
      {tagColors && tagColors.length > 0 && <TagDots colors={tagColors} />}
      {info && !renaming && <span className={styles.iconTileInfo}>{info}</span>}
    </button>
  );
}


/** リスト / アイコン表示とアイコンの大きさ（どの場所を見ていても同じものを使う。端末に覚えさせる） */
export function useExplorerView() {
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
  return { view, setView, iconSize, setIconSize };
}

/** パネルが広いときだけ 2 カラム（左にフォルダの木） */
export function useTwoColumn() {
  const ref = useRef<HTMLDivElement>(null);
  const [twoColumn, setTwoColumn] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setTwoColumn(el.clientWidth >= TWO_COLUMN_MIN_WIDTH);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, twoColumn };
}

/**
 * 名前で探す（検索欄に打った語で、見ているフォルダの下を全部探す。Unity の Project の検索と同じ）。
 * 打ち終えて少し待ってから探す。空なら結果は null（いつもの一覧に戻る）
 */
export function useNameSearch(
  query: string,
  base: string,
  search: (base: string, q: string, signal: AbortSignal) => Promise<{ entries: FileEntry[]; truncated: boolean }>,
) {
  const q = query.trim();
  const [found, setFound] = useState<{ key: string; entries: FileEntry[]; truncated: boolean } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const key = `${base}\n${q}`;
  const searchRef = useRef(search);
  useEffect(() => {
    searchRef.current = search;
  });
  useEffect(() => {
    if (!q) return;
    const ctl = new AbortController();
    const timer = window.setTimeout(() => {
      searchRef.current(base, q, ctl.signal).then(
        (res) => {
          setError(null);
          setFound({ key, ...res });
        },
        (e) => {
          if (!ctl.signal.aborted) setError(e);
        },
      );
    }, 250);
    return () => {
      window.clearTimeout(timer);
      ctl.abort();
    };
  }, [q, base, key]);
  if (!q) return { searching: false, results: null, truncated: false, error: null };
  // 打ち直した直後は前の結果を出さない（探している途中は null）
  const fresh = found?.key === key ? found : null;
  return { searching: true, results: fresh?.entries ?? null, truncated: fresh?.truncated ?? false, error };
}

/** 検索欄（Ctrl+F・⌘F で入れる。Esc で消す） */
export function SearchField({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <input
      type="search"
      data-search
      // ファイル名は辞書の語ではない（赤い波線が付いた）
      spellCheck={false}
      className={styles.fileSearch}
      placeholder={placeholder}
      aria-label={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        // 一覧のキー操作（Enter で開く・Ctrl+A など）へ流さない
        e.stopPropagation();
        if (e.key === "Escape") onChange("");
      }}
    />
  );
}

/** 探した結果の行に出す、どのフォルダにあるか（base より下の部分） */
export function foundIn(entry: FileEntry, base: string): string {
  const dir = entry.path.includes("/") ? entry.path.slice(0, entry.path.lastIndexOf("/")) : "";
  const rel = base && dir.startsWith(base) ? dir.slice(base.length).replace(/^\/+/, "") : dir;
  return rel;
}
