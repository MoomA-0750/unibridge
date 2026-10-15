"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  findRunningJob,
  fetchBlueprint,
  fetchMyAvatars,
  myAvatarThumbnailUrl,
  submitApplyEditJob,
  submitMyAvatarsRefresh,
  type BlueprintInfo,
  type MyAvatar,
  type MyAvatarList,
} from "@/lib/api";
import { awaitJobDone } from "@/lib/jobs";
import { notifyUnityContentChanged } from "@/lib/events";
import { useHistory } from "../context/HistoryContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Blueprint ID（VRChat SDK の Builder の Attach / Detach と、Content Manager の一覧）。
//
// 対象のアバターの PipelineManager が持つ blueprintId を出し、写す・外す・自分が上げた
// アバターの一覧から紐づける。紐づけると次のアップロードはそのアバターの上書きになる。
// 書き換えは apply-edit（操作履歴に残る）。一覧は VRChat から取る（ログインが要る）。
// ---------------------------------------------------------------------------

const PLATFORM_LABEL: Record<string, string> = {
  standalonewindows: "PC",
  android: "Quest",
  ios: "iOS",
};

export function UploadBlueprint({
  targetId,
  targetName,
  scenePath,
  disabled,
  listVersion,
  onBlueprint,
}: {
  /** 対象のアバター（GlobalObjectId）。決まっていなければ null */
  targetId: string | null;
  targetName: string;
  scenePath: string;
  disabled: boolean;
  /** 変わったら一覧の控えを読み直す（情報だけ更新したあと） */
  listVersion: number;
  /** 今の Blueprint ID と、一覧から引いたその値（無ければ ""・null） */
  onBlueprint: (id: string, remote: MyAvatar | null) => void;
}) {
  const t = useT();
  const { bumpHistory } = useHistory();
  const [info, setInfo] = useState<BlueprintInfo | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [list, setList] = useState<MyAvatarList | null>(null);
  const [listBust, setListBust] = useState("0");
  const [fetching, setFetching] = useState(false);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const loadInfo = useCallback(async () => {
    if (!targetId) {
      setInfo(null);
      return;
    }
    setLoadingInfo(true);
    try {
      setInfo(await fetchBlueprint(targetId, scenePath || undefined));
    } catch (e) {
      setError(e);
    } finally {
      setLoadingInfo(false);
    }
  }, [targetId, scenePath]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadInfo(), 0);
    return () => window.clearTimeout(timer);
  }, [loadInfo]);

  // 前に取った一覧があれば出しておく（取り直すのは押したときだけ。数十秒かかる）
  useEffect(() => {
    let alive = true;
    void fetchMyAvatars()
      .then((l) => {
        if (alive) {
          setList(l);
          setListBust(String(listVersion));
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [listVersion]);

  const refreshList = async () => {
    setFetching(true);
    setError(null);
    let jobId: string;
    try {
      jobId = (await submitMyAvatarsRefresh()).id;
    } catch (e) {
      setError(e);
      setFetching(false);
      return;
    }
    await followRefresh(jobId);
  };

  /** 一覧の取り直しを最後まで追う（ページを更新したあとの追い直しにも使う） */
  const followRefresh = async (jobId: string) => {
    setFetching(true);
    try {
      await awaitJobDone(jobId, "upload.blueprint.list_failed");
      setList(await fetchMyAvatars());
      setListBust(String(Date.now()));
      setOpen(true);
    } catch (e) {
      setError(e);
    } finally {
      setFetching(false);
    }
  };

  // 開いたとき、一覧の取り直しが走っていれば、その続きを出す（ページを更新すると「取得中」を忘れていた）
  const followRefreshRef = useRef(followRefresh);
  useEffect(() => {
    followRefreshRef.current = followRefresh;
  });
  useEffect(() => {
    let alive = true;
    void findRunningJob("upload-list-avatars").then((job) => {
      if (alive && job) void followRefreshRef.current(job.id);
    });
    return () => {
      alive = false;
    };
  }, []);

  /** blueprintId を書き換える（"" で外す）。操作履歴に残る */
  const writeId = async (id: string) => {
    if (!targetId || !info?.found) return;
    setWriting(true);
    setError(null);
    try {
      const job = await submitApplyEditJob(
        targetId,
        [{ componentIndex: info.componentIndex, expectedTypeId: info.typeId, path: "blueprintId", type: "String", value: id }],
        scenePath || undefined,
        undefined,
        id
          ? t("upload.blueprint.attach_label", { name: targetName, id })
          : t("upload.blueprint.detach_label", { name: targetName }),
      );
      await awaitJobDone(job.id, "hierarchy.job.save_failed");
      bumpHistory();
      notifyUnityContentChanged();
      await loadInfo();
    } catch (e) {
      setError(e);
    } finally {
      setWriting(false);
    }
  };

  const copy = (id: string) => {
    void navigator.clipboard?.writeText(id).then(() => {
      setCopied(id);
      window.setTimeout(() => setCopied((c) => (c === id ? null : c)), 1500);
    });
  };

  const current = info?.blueprintId ?? "";
  const currentRemote = list?.avatars.find((a) => a.id === current);
  const busy = disabled || writing || fetching;

  useEffect(() => {
    onBlueprint(info?.found ? current : "", currentRemote ?? null);
  }, [onBlueprint, info?.found, current, currentRemote]);

  return (
    <div className={styles.blueprintSection}>
      <div className={styles.blueprintHead}>
        <strong>{t("upload.blueprint.title")}</strong>
        {!targetId ? (
          <span className={styles.muted}>{t("upload.blueprint.no_target")}</span>
        ) : loadingInfo ? (
          <span className={styles.muted}>{t("common.loading")}</span>
        ) : info && !info.found ? (
          <span className={styles.muted}>{t("upload.blueprint.no_pipeline")}</span>
        ) : current ? (
          <>
            <code className={styles.blueprintId}>{current}</code>
            {currentRemote && (
              <span className={styles.muted}>{t("upload.blueprint.remote_name", { name: currentRemote.name })}</span>
            )}
            <button type="button" className={styles.inspectorMinorButton} onClick={() => copy(current)}>
              {copied === current ? t("upload.blueprint.copied") : t("upload.blueprint.copy")}
            </button>
            <button type="button" className={styles.inspectorMinorButton} disabled={busy} onClick={() => void writeId("")}>
              {t("upload.blueprint.detach")}
            </button>
          </>
        ) : (
          <span className={styles.muted}>{t("upload.blueprint.none")}</span>
        )}
      </div>
      <p className={styles.muted}>{current ? t("upload.blueprint.help_attached") : t("upload.blueprint.help_new")}</p>

      <div className={styles.blueprintHead}>
        <button type="button" className={styles.uploadButton} disabled={busy} onClick={() => void refreshList()}>
          {fetching ? t("upload.blueprint.fetching") : list ? t("upload.blueprint.refresh") : t("upload.blueprint.fetch")}
        </button>
        {list && (
          <button type="button" className={styles.fileDownloadLink} onClick={() => setOpen((v) => !v)}>
            {open
              ? t("upload.blueprint.hide_list")
              : t("upload.blueprint.show_list", { count: list.avatars.length })}
          </button>
        )}
      </div>
      {error ? <ErrorNotice error={error} /> : null}
      {list && !list.ok && list.error && <p className={styles.menuResultBad}>{list.error}</p>}

      {open && list && list.avatars.length > 0 && (
        <ul className={styles.blueprintList}>
          {list.avatars.map((a) => {
            const linked = a.id === current;
            return (
              <li key={a.id} className={linked ? styles.blueprintItemLinked : styles.blueprintItem}>
                {a.thumbnail ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img className={styles.blueprintThumb} src={myAvatarThumbnailUrl(a.id, listBust)} alt="" />
                ) : (
                  <span className={styles.blueprintThumb} />
                )}
                <span className={styles.blueprintBody}>
                  <span className={styles.blueprintName}>{a.name}</span>
                  <span className={styles.muted}>
                    {a.releaseStatus} / {a.platforms.map((p) => PLATFORM_LABEL[p] ?? p).join("・")} /{" "}
                    {new Date(a.updatedAt).toLocaleDateString()}
                  </span>
                  <code className={styles.blueprintId}>{a.id}</code>
                </span>
                <span className={styles.blueprintActions}>
                  {linked ? (
                    <span className={styles.menuBadge}>{t("upload.blueprint.linked")}</span>
                  ) : (
                    <button
                      type="button"
                      className={styles.inspectorMinorButton}
                      disabled={busy || !targetId || !info?.found}
                      onClick={() => void writeId(a.id)}
                    >
                      {t("upload.blueprint.use")}
                    </button>
                  )}
                  <button type="button" className={styles.inspectorMinorButton} onClick={() => copy(a.id)}>
                    {copied === a.id ? t("upload.blueprint.copied") : t("upload.blueprint.copy")}
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
