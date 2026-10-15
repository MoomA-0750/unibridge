"use client";

import { useEffect, useRef, useState } from "react";
import { findRunningJob, submitUploadUpdateInfo, type MyAvatar } from "@/lib/api";
import { awaitJobResult } from "@/lib/jobs";
import type { PreviewPose, UploadInfo, UploadResult } from "@/lib/types";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";
import { Icon } from "./Icon";

// ---------------------------------------------------------------------------
// 名前・説明・タグ・公開範囲・サムネイルだけを更新する（ビルドしない）。
//
// VRChat SDK で上げ済みのアバターの情報を書き換えて保存するのと同じ。上の欄（送る内容）の値を
// 使い、空欄は今の値を引き継ぐ。VRChat 側を書き換えるので、押すとまず送る内容を見せ、もう一度
// 押させる。サムネイルが「Scene の絵」なら、送る直前に今の視点で撮る（アップロードと同じ）。
// ---------------------------------------------------------------------------

export function UploadInfoOnly({
  blueprintId,
  remote,
  info,
  thumbnailMode,
  scenePath,
  previewPose,
  previewSrc,
  disabled,
  done,
  onUpdated,
}: {
  /** 紐づいている Blueprint ID。無ければ出さない（新規はアップロードでしか作れない） */
  blueprintId: string;
  /** 自分のアバターの一覧から引いた今の値（一覧をまだ取っていなければ null） */
  remote: MyAvatar | null;
  info: UploadInfo;
  thumbnailMode: "preview" | "custom" | "keep";
  scenePath: string;
  previewPose: PreviewPose | null;
  /** 今の Scene の絵（送る直前に撮り直すので、これは目安） */
  previewSrc: string | null;
  disabled: boolean;
  /**
   * 直前の更新の結果。持ち主は Upload パネル（送ったあと Unity が起動し直す間に対象が一瞬
   * 決まらなくなり、この欄ごと消えて「更新しました」が消えていたため）
   */
  done: UploadResult | null;
  onUpdated: (result: UploadResult | null) => void;
}) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const sendsThumbnail = thumbnailMode === "preview" || (thumbnailMode === "custom" && !!info.thumbnailPath);
  const nothingToSend =
    !info.name && !info.description && !(info.tags && info.tags.length > 0) && !info.releaseStatus && !sendsThumbnail;

  const run = async () => {
    setRunning(true);
    setError(null);
    onUpdated(null);
    let jobId: string;
    try {
      // ★撮り直しは更新のジョブの中で行う（別のジョブで先に撮ると、その間に更新したとき追うものが無かった）
      const job = await submitUploadUpdateInfo({
        avatarId: blueprintId,
        info: {
          name: info.name,
          description: info.description,
          tags: info.tags,
          releaseStatus: info.releaseStatus,
          thumbnailPath: thumbnailMode === "custom" ? info.thumbnailPath : undefined,
        },
        usePreviewThumbnail: thumbnailMode === "preview",
        ...(thumbnailMode === "preview"
          ? { captureThumbnail: true, thumbnailPose: previewPose ?? undefined, scenePath: scenePath || undefined }
          : {}),
      });
      jobId = job.id;
    } catch (e) {
      setError(e);
      setRunning(false);
      return;
    }
    await follow(jobId);
  };

  /** 更新のジョブを最後まで追う（ページを更新したあとの追い直しにも使う） */
  const follow = async (jobId: string) => {
    setRunning(true);
    try {
      const r = await awaitJobResult<UploadResult>(jobId, "upload.info_only.failed");
      if (r && !r.ok) throw new Error(r.error || t("upload.info_only.failed"));
      setConfirming(false);
      onUpdated(r);
    } catch (e) {
      setError(e);
    } finally {
      setRunning(false);
    }
  };

  // ★開いたとき、このアバターの更新が走っていれば、その続きを出す（ページを更新すると「実行中」を忘れて
  //   また押せた。backend も同じアバターへの更新は二重に積まない）
  const followRef = useRef(follow);
  useEffect(() => {
    followRef.current = follow;
  });
  useEffect(() => {
    let alive = true;
    void findRunningJob("upload-update-info", blueprintId).then((job) => {
      if (alive && job) void followRef.current(job.id);
    });
    return () => {
      alive = false;
    };
  }, [blueprintId]);

  const keep = t("upload.info_only.keep");
  return (
    <div className={styles.blueprintSection}>
      <div className={styles.blueprintHead}>
        <strong>{t("upload.info_only.title")}</strong>
        {!confirming && (
          <button
            type="button"
            className={styles.inspectorMinorButton}
            disabled={disabled || running || nothingToSend}
            onClick={() => {
              onUpdated(null);
              setConfirming(true);
            }}
          >
            {t("upload.info_only.open")}
          </button>
        )}
      </div>
      <p className={styles.muted}>
        {nothingToSend ? t("upload.info_only.nothing") : t("upload.info_only.help")}
      </p>

      {confirming && (
        <>
          <dl className={styles.modalFacts}>
            <dt>{t("upload.dialog.name")}</dt>
            <dd>
              {info.name
                ? remote && remote.name !== info.name
                  ? <>{remote.name} <Icon name="arrowRight" size={12} /> {info.name}</>
                  : info.name
                : keep}
            </dd>
            <dt>{t("upload.description")}</dt>
            <dd>{info.description || keep}</dd>
            <dt>{t("upload.tags")}</dt>
            <dd>{info.tags && info.tags.length > 0 ? info.tags.join(", ") : keep}</dd>
            <dt>{t("upload.release_status")}</dt>
            <dd>
              {info.releaseStatus
                ? remote && remote.releaseStatus !== info.releaseStatus
                  ? <>{remote.releaseStatus} <Icon name="arrowRight" size={12} /> {info.releaseStatus}</>
                  : info.releaseStatus
                : keep}
            </dd>
            <dt>{t("upload.thumbnail")}</dt>
            <dd>
              {thumbnailMode === "preview"
                ? t("upload.info_only.thumb_preview")
                : sendsThumbnail
                  ? info.thumbnailPath
                  : keep}
            </dd>
          </dl>
          {thumbnailMode === "preview" && previewSrc && (
            // eslint-disable-next-line @next/next/no-img-element
            <img className={styles.blueprintThumb} src={previewSrc} alt="" />
          )}
          <p className={styles.muted}>
            {t("upload.info_only.target", { name: remote?.name ?? blueprintId, id: blueprintId })}
          </p>
          <div className={styles.blueprintHead}>
            <button type="button" className={styles.uploadButton} disabled={running} onClick={() => void run()}>
              {running ? t("upload.info_only.running") : t("upload.info_only.confirm")}
            </button>
            <button type="button" className={styles.retry} disabled={running} onClick={() => setConfirming(false)}>
              {t("common.cancel")}
            </button>
          </div>
        </>
      )}

      {done && (
        <p className={styles.muted}>
          {done.infoUpdated || done.imageUpdated ? t("upload.info_only.done") : t("upload.info_only.unchanged")}{" "}
          <a href={done.avatarUrl} target="_blank" rel="noreferrer">
            {t("upload.info_only.open_vrchat")}
          </a>
        </p>
      )}
      {error ? <ErrorNotice error={error} /> : null}
    </div>
  );
}
