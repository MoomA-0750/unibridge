"use client";

import { useCallback, useEffect, useState } from "react";

// Finder のタグ（色ごと）。ファイルの外（この端末のブラウザ）に、プロジェクトごとに覚える。
// 名前を変える・動かすと印は付いたまま残らない（パスで覚えているため）。

export const TAG_COLORS = ["red", "orange", "yellow", "green", "blue", "purple", "gray"] as const;
export type TagColor = (typeof TAG_COLORS)[number];
export const TAG_CSS: Record<TagColor, string> = {
  red: "#e5484d",
  orange: "#f76b15",
  yellow: "#e5b800",
  green: "#30a46c",
  blue: "#3b82f6",
  purple: "#8e4ec6",
  gray: "#8b8d98",
};

export function useFileTags(projectId: string) {
  const key = `unibridge.files.tags.${projectId}`;
  const [tags, setTags] = useState<Record<string, TagColor[]>>({});
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const v = JSON.parse(window.localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
        const out: Record<string, TagColor[]> = {};
        for (const [p, list] of Object.entries(v))
          if (Array.isArray(list)) out[p] = list.filter((c): c is TagColor => TAG_COLORS.includes(c as TagColor));
        setTags(out);
      } catch {
        setTags({});
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [key]);
  /** paths のすべてに color が付いていれば外し、そうでなければ全部に付ける */
  const toggle = useCallback(
    (paths: string[], color: TagColor) => {
      setTags((old) => {
        const all = paths.every((p) => old[p]?.includes(color));
        const next = { ...old };
        for (const p of paths) {
          const cur = (old[p] ?? []).filter((c) => c !== color);
          const list = all ? cur : [...cur, color];
          if (list.length) next[p] = list;
          else delete next[p];
        }
        try {
          window.localStorage.setItem(key, JSON.stringify(next));
        } catch {
          // 覚えられなくても、この画面の間は使える
        }
        return next;
      });
    },
    [key],
  );
  return { tags, toggle };
}
