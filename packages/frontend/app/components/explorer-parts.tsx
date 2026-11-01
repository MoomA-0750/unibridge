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
}: {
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
            <div
              className={d.path === current ? styles.folderTreeRowOn : styles.folderTreeRow}
              style={{ paddingLeft: 4 + depth * 12 }}
              {...(dropTargets ? { ...FOLDER_DROP, "data-drop-dir": d.path } : {})}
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
                dropTargets={dropTargets}
              />
            )}
          </li>
        );
      })}
    </ul>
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
