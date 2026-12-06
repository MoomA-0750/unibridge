"use client";

import { useCallback, useEffect, useState } from "react";
import type { FileEntry } from "@/lib/types";
import { readStored, writeStored } from "./explorer-parts";

// Mac の Finder から輸入した表示の設定（並べ替え・情報・行の大きさ・右のプレビュー）。端末に覚える。

export type SortKey = "name" | "size" | "modified" | "kind";
export type SortDir = "asc" | "desc";

const KEY = "unibridge.files.options";
export const ROW_SCALES = [0.85, 1, 1.25, 1.5, 1.8] as const;

export type FileViewOptions = {
  sortKey: SortKey;
  sortDir: SortDir;
  /** アイコン表示で、名前の下に大きさ・種類を出す */
  showInfo: boolean;
  /** 右にプレビューを出す */
  previewPane: boolean;
  /** この色のタグが付いた物だけ出す（null は全部） */
  tagFilter: string | null;
  /** 一覧表示の行の大きさ（ROW_SCALES の何番目か） */
  rowScaleIndex: number;
};

const DEFAULTS: FileViewOptions = { sortKey: "name", sortDir: "asc", showInfo: true, previewPane: false, rowScaleIndex: 1, tagFilter: null };

function parse(v: string): FileViewOptions | null {
  try {
    const o = JSON.parse(v) as Partial<FileViewOptions>;
    return {
      sortKey: ["name", "size", "modified", "kind"].includes(o.sortKey as string) ? (o.sortKey as SortKey) : DEFAULTS.sortKey,
      sortDir: o.sortDir === "desc" ? "desc" : "asc",
      showInfo: o.showInfo !== false,
      previewPane: !!o.previewPane,
      tagFilter: typeof o.tagFilter === "string" ? o.tagFilter : null,
      rowScaleIndex:
        typeof o.rowScaleIndex === "number" && o.rowScaleIndex >= 0 && o.rowScaleIndex < ROW_SCALES.length
          ? Math.floor(o.rowScaleIndex)
          : DEFAULTS.rowScaleIndex,
    };
  } catch {
    return null;
  }
}

export function useFileViewOptions() {
  const [opts, setOpts] = useState<FileViewOptions>(DEFAULTS);
  useEffect(() => {
    // 覚えた設定はマウント後に読む（サーバーの描画と食い違わないように）
    const timer = window.setTimeout(() => setOpts(readStored(KEY, DEFAULTS, parse)), 0);
    return () => window.clearTimeout(timer);
  }, []);
  const update = useCallback((patch: Partial<FileViewOptions>) => {
    setOpts((old) => {
      const next = { ...old, ...patch };
      writeStored(KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  return [opts, update] as const;
}

/** 種類（拡張子。フォルダは先頭に出す） */
export function kindOf(e: FileEntry): string {
  if (e.type === "directory") return "";
  const m = /\.([^.]+)$/.exec(e.name);
  return m ? m[1].toLowerCase() : "~";
}

/** Finder と同じく、フォルダを先に出してから並べ替える */
export function sortEntries(list: FileEntry[], key: SortKey, dir: SortDir): FileEntry[] {
  const sign = dir === "asc" ? 1 : -1;
  const byName = (a: FileEntry, b: FileEntry) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  const cmp = (a: FileEntry, b: FileEntry): number => {
    if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
    let r = 0;
    if (key === "size") r = (a.size ?? 0) - (b.size ?? 0);
    else if (key === "modified") r = (Date.parse(a.lastModified) || 0) - (Date.parse(b.lastModified) || 0);
    else if (key === "kind") r = kindOf(a).localeCompare(kindOf(b));
    return r !== 0 ? r * sign : byName(a, b) * (key === "name" ? sign : 1);
  };
  return [...list].sort(cmp);
}
