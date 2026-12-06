"use client";

import { useEffect, useState } from "react";
import type { FileEntry } from "@/lib/types";
import { fetchTextFile } from "@/lib/api";
import { isTextFile } from "@/lib/textEditor";
import { useLocale, useT } from "../context/LocaleContext";
import { FileIcon } from "./FileIcon";
import styles from "../ui.module.css";

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(1)} ${units[i]}`;
}

/** 種類の短い表記（フォルダ・拡張子） */
export function useKindLabel() {
  const t = useT();
  return (e: FileEntry) => {
    if (e.type === "directory") return t("files.kind_folder");
    const m = /\.([^.]+)$/.exec(e.name);
    return m ? m[1].toUpperCase() : t("files.kind_file");
  };
}

/** Quick Look と右のプレビューの中身（画像・テキストの先頭・それ以外は大きなアイコン）と、名前・種類・大きさ・更新日 */
export function FilePreview({ entry, thumbnail, large = false }: { entry: FileEntry; thumbnail: string | null; large?: boolean }) {
  const t = useT();
  const { locale } = useLocale();
  const kindLabel = useKindLabel();
  const [text, setText] = useState<{ path: string; body: string } | null>(null);
  const wantsText = entry.type === "file" && !thumbnail && isTextFile(entry.path) && (entry.size ?? 0) < 1_000_000;
  useEffect(() => {
    if (!wantsText) return;
    let alive = true;
    fetchTextFile(entry.path)
      .then((r) => alive && setText({ path: entry.path, body: r.content.slice(0, large ? 20000 : 3000) }))
      .catch(() => alive && setText({ path: entry.path, body: "" }));
    return () => {
      alive = false;
    };
  }, [entry.path, wantsText, large]);
  const modified = Date.parse(entry.lastModified)
    ? new Date(entry.lastModified).toLocaleString(locale === "ja" ? "ja-JP" : undefined)
    : "";
  return (
    <div className={large ? styles.filePreviewLarge : styles.filePreview}>
      <div className={styles.filePreviewBody}>
        {thumbnail ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={thumbnail} alt="" draggable={false} />
        ) : wantsText && text?.path === entry.path && text.body ? (
          <pre className={styles.filePreviewText}>{text.body}</pre>
        ) : (
          <span className={styles.filePreviewIcon}>
            <FileIcon entry={entry} size={large ? 96 : 64} />
          </span>
        )}
      </div>
      <dl className={styles.filePreviewInfo}>
        <dt>{t("files.info_name")}</dt>
        <dd>{entry.name}</dd>
        <dt>{t("files.info_kind")}</dt>
        <dd>{kindLabel(entry)}</dd>
        {entry.type === "file" && (
          <>
            <dt>{t("files.info_size")}</dt>
            <dd>{formatBytes(entry.size)}</dd>
          </>
        )}
        {modified && (
          <>
            <dt>{t("files.info_modified")}</dt>
            <dd>{modified}</dd>
          </>
        )}
      </dl>
    </div>
  );
}
