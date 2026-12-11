"use client";

import { GitCloneForm } from "./GitCloneForm";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { fetchClosePreview, fetchProjects, setCurrentProject, type ClosePreview } from "@/lib/api";
import { streamSSE } from "@/lib/sse";
import { findRunningOperation, operationStreamPath } from "@/lib/operations";
import { notifyProjectsChanged, onProjectsChanged, requestMigrationTab } from "@/lib/events";
import { usePanelHost } from "../context/PanelHostContext";
import type { Project } from "@/lib/types";
import { ErrorNotice } from "./ErrorNotice";
import { PanelActivity } from "./PanelActivity";
import { ProjectActivityLine, useProjectActivity } from "./ProjectActivityLine";
import { useLocale } from "../context/LocaleContext";
import { intlTag, type Locale } from "@/lib/i18n/locale";
import type { MessageKey } from "@/lib/i18n";
import { projectProgressText } from "@/lib/project-progress";
import styles from "../ui.module.css";

/** ISO 8601 を「2026/07/27 14:07」の形に整える */
/** 表示言語で組む（`ja-JP` を決め打ちにしない） */
function formatDate(iso: string, locale: Locale): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(intlTag(locale), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function ProjectPanel({
  currentId,
  onCurrentChange,
}: {
  currentId: string | null;
  onCurrentChange: (project: Project | null) => void;
}) {
  const { t, tCode, tReason, locale } = useLocale();
  const panelHost = usePanelHost();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  /** 切り替え中のプロジェクトID（多重クリック防止と表示に使う） */
  const [switching, setSwitching] = useState<string | null>(null);

  // --- 新規作成（p.22-23） -------------------------------------------------
  /** フォームを開いているか。常時出しておくものではないので畳んでおく */
  const [creating, setCreating] = useState(false);
  /** 「リポジトリから取り込む」を開いているか */
  const [cloning, setCloning] = useState(false);
  const [newName, setNewName] = useState("");
  const [newKind, setNewKind] = useState<"avatar" | "world">("avatar");
  const [busy, setBusy] = useState(false);
  /** いま何をしているか（Unityとvrc-getの最後の1行）。全部はログパネルに出る */
  const [progress, setProgress] = useState<string | null>(null);
  /** 作成に失敗した理由。APIの到達不能とは別物なのでErrorNoticeには流さない */
  const [createFailure, setCreateFailure] = useState<string | null>(null);
  const [createDone, setCreateDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetchProjects();
      setProjects(res.projects);
      // backendが保持している選択状態を正とする（リロード後の復元もこれで効く）
      onCurrentChange(
        res.projects.find((p) => p.id === res.currentId) ?? null,
      );
    } catch (e) {
      setError(e);
      setProjects(null);
    }
  }, [onCurrentChange]);

  useEffect(() => {
    // マウント時のデータ取得。eslint-config-nextの`set-state-in-effect`は
    // このごく標準的な「fetch on mount」パターンも一律で検知するため無効化する
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // Gitパネルから `git init` すると、このカードの「git無し」の印はその場で嘘になる
  useEffect(() => onProjectsChanged(() => void load()), [load]);

  /**
   * 新しいプロジェクトを作る。
   *
   * **数分かかる。** Unityが空のプロジェクトを作り（初回はパッケージの
   * 取り込みで特に長い）、そのあと vrc-get がSDKを取ってくる。
   * 途中経過はSSEで来るが、全部の行はログパネルに出る。
   */
  const create = async () => {
    const name = newName.trim();
    if (!name || busy) return;
    await followCreate(name, "/api/projects/create", { method: "POST", body: { name, kind: newKind } });
  };

  /**
   * 作成の進み具合と結果を受け取る。押したとき（POST）と、ページを更新したあとに記録を
   * 流し直すとき（GET `/api/operations/:id/stream`）で同じ受け取り方をする
   */
  const followCreate = async (
    name: string,
    path: string,
    init: { method: "POST" | "GET"; body?: unknown },
    doneKey: MessageKey = "project.create.done",
  ) => {
    setBusy(true);
    setProgress(null);
    setCreateFailure(null);
    setCreateDone(null);
    try {
      for await (const evt of streamSSE(path, init)) {
        if (evt.event === "progress") {
          setProgress(evt.data);
        } else if (evt.event === "done") {
          const result = JSON.parse(evt.data) as {
            success: boolean;
            error?: string;
            code?: string;
            params?: Record<string, string | number>;
          };
          if (result.success) {
            setNewName("");
            setCreating(false);
            // 一覧が増えた。他のパネルにも知らせる（Gitパネル等が見ている）
            notifyProjectsChanged();
            // ★作ったものをそのまま選ぶ（以前は「一覧から選べます」と言うだけで、選び直させていた）
            try {
              const list = await fetchProjects();
              const made = list.projects.find((p) => p.name === name || p.id === name);
              if (made) {
                const res = await setCurrentProject(made.id);
                onCurrentChange(res.current);
              }
              setCreateDone(t(doneKey, { name }));
            } catch (e) {
              setError(e);
            }
          } else {
            // backendはコードで返す。訳せないものだけ英語の文章にする
            setCreateFailure(
              (result.code ? tCode(result.code, result.params) : null) ??
                (result.error ? tReason(result.error) : null) ??
                t("project.create.failed"),
            );
          }
        }
      }
      await load();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  // ★開いたとき、ページを更新する前に始めたプロジェクトの作成が走っていれば、その続きを出す
  //   （数分かかり、更新すると進み具合も結果も消え、作ったものも選ばれなかった）
  const followCreateRef = useRef(followCreate);
  useEffect(() => {
    followCreateRef.current = followCreate;
  });
  useEffect(() => {
    let alive = true;
    void findRunningOperation("project-create").then((op) => {
      if (!alive || !op || !op.label.startsWith("create ")) return;
      setCreating(true);
      void followCreateRef.current(op.label.slice("create ".length), operationStreamPath(op.id), { method: "GET" });
    });
    return () => {
      alive = false;
    };
  }, []);

  // 各プロジェクトの今の様子（Unity・開いている画面・仕事）
  const activity = useProjectActivity((projects ?? []).map((p) => p.id));
  const nameOf = (id: string) => projects?.find((p) => p.id === id)?.name ?? id;
  // 選んでいるプロジェクトを開くと、上限で閉じることになる Unity（開いても収まるなら null）
  const [closePreview, setClosePreview] = useState<ClosePreview>(null);
  const currentRunning = !!currentId && (activity?.projects[currentId]?.unity?.state ?? "stopped") !== "stopped";
  const atLimit = !!activity && activity.running >= activity.maxDaemons;
  useEffect(() => {
    if (!currentId || currentRunning || !atLimit) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setClosePreview(null);
      return;
    }
    let alive = true;
    void fetchClosePreview(currentId)
      .then((r) => alive && setClosePreview(r.preview))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [currentId, currentRunning, atLimit, activity]);

  const select = async (project: Project) => {
    if (project.id === currentId || switching) return;
    setSwitching(project.id);
    setError(null);
    try {
      const res = await setCurrentProject(project.id);
      // 選んだ時点でbackendがスクリプトを配置するので、一覧に持っている
      // 選ぶ前の toolsReady は古い。そのままだと配置に成功していても
      // 「自動で配置できなかった」と出てしまう
      setProjects((list) =>
        list?.map((p) =>
          p.id === res.current.id
            ? { ...p, toolsReady: res.current.toolsReady, uploadToolsReady: res.current.uploadToolsReady }
            : p
        ) ?? list
      );
      onCurrentChange(res.current);
    } catch (e) {
      setError(e);
    } finally {
      setSwitching(null);
    }
  };

  // 他のパネル（ファイル・VPM・Git）と同じ「ツールバー＋中身」の形にそろえる。
  // ここだけ枠付きのPanelを被せていたため、dockviewのタブに「プロジェクト」と
  // 出ているうえに中でもう一度枠とタイトルが出ていた（Phase 1の名残）
  return (
    <div className={`${styles.fileBrowser} ${styles.projectPanelBody}`}>
      <div className={styles.fileBrowserToolbar}>
        <span className={styles.muted}>
          {projects ? t("project.count", { count: projects.length }) : ""}
          {activity ? ` · ${t("project.activity.unity_count", { running: activity.running, max: activity.maxDaemons })}` : ""}
        </span>
        <div className={styles.vpmToolbarActions}>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => setCreating((v) => !v)}
            disabled={busy}
          >
            {t("project.create.button")}
          </button>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => setCloning((v) => !v)}
            disabled={busy}
          >
            {t("project.clone.button")}
          </button>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => {
              requestMigrationTab("safety");
              panelHost?.showPanel("migration");
            }}
          >
            {t("project.migration_check")}
          </button>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => void load()}
          >
            {t("project.reload")}
          </button>
        </div>
      </div>

      {error ? <ErrorNotice error={error} onRetry={() => void load()} /> : null}

      {/* ------------------------------------------------------------------
          新規作成（p.22-23）。

          **雛形は抱えていない。** Unityに空で作らせて vrc-get でSDKを入れるので、
          数分かかる。押した直後から何が起きているかを出す
      ------------------------------------------------------------------ */}
      {creating && (
        <div className={styles.settingsAddForm}>
          <input className={styles.field}
            type="text"
            placeholder={t("project.create.name_placeholder")}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            disabled={busy}
          />
          <div className={styles.settingsChoices}>
            {(["avatar", "world"] as const).map((k) => (
              <label key={k} className={styles.settingsChoice}>
                <input
                  type="radio"
                  name="new-project-kind"
                  checked={newKind === k}
                  onChange={() => setNewKind(k)}
                  disabled={busy}
                />
                {t(`project.create.kind_${k}` as MessageKey)}
              </label>
            ))}
          </div>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => void create()}
            disabled={busy || newName.trim() === ""}
          >
            {busy ? t("project.create.creating") : t("project.create.submit")}
          </button>
          <p className={styles.settingsNote}>{t("project.create.note")}</p>
        </div>
      )}

      {/* リポジトリから取り込む（設定で登録した Git アカウント。作成と同じく進み具合を出し、終わったら選ぶ） */}
      {cloning && (
        <GitCloneForm
          busy={busy}
          existingRemotes={(projects ?? []).map((p) => p.remoteUrl ?? "").filter(Boolean)}
          onClone={(url, name, accountId) =>
            void followCreate(name, "/api/projects/clone", { method: "POST", body: { url, name, ...(accountId ? { accountId } : {}) } }, "project.clone.done").then(() => setCloning(false))
          }
        />
      )}

      {/* 押した反応。ログ行の羅列はログパネルに寄せてあるので最後の1行だけ */}
      <PanelActivity
        running={busy}
        runningLabel={progress ? projectProgressText(progress, t) : t("project.create.creating")}
        failure={createFailure}
      />
      {createDone && <p className={styles.structuralAddNotice}>{createDone}</p>}

      {!projects && !error && <p className={styles.muted}>{t("common.loading")}</p>}

      {projects?.length === 0 && (
        <p className={styles.muted}>{t("project.none")}</p>
      )}

      {projects && projects.length > 0 && (
        <ul className={styles.projectList}>
          {projects.map((p) => {
            const isCurrent = p.id === currentId;
            return (
              <li key={p.id}>
                <button
                  type="button"
                  className={`${styles.projectItem} ${isCurrent ? styles.projectItemCurrent : ""}`}
                  onClick={() => void select(p)}
                  disabled={isCurrent || switching !== null}
                  aria-current={isCurrent || undefined}
                >
                  <span className={styles.projectName}>{p.name}</span>
                  <span className={styles.projectMeta}>
                    {isCurrent && (
                      <span className={`${styles.badge} ${styles.badgeCurrent}`}>
                        {t("project.current")}
                      </span>
                    )}
                    {switching === p.id && (
                      <span className={styles.badge}>
                        {t("project.switching")}
                      </span>
                    )}
                    <span className={styles.badge}>
                      {p.hasGit ? t("project.has_git") : t("project.no_git")}
                    </span>
                    <span>
                      {t("project.updated", { date: formatDate(p.lastModified, locale) })}
                    </span>
                  </span>
                  {p.remoteUrl && (
                    <span className={styles.remoteUrl}>{p.remoteUrl}</span>
                  )}
                  <ProjectActivityLine activity={activity?.projects[p.id]} />
                </button>

                {/*
                  選択済みなのに揃っていない＝**自動配置に失敗した**ということ。
                  押せば20〜30秒待たされた末に必ず失敗するので「Unityで開く」は出さず、
                  失敗していることと手で置く方法を出す
                */}
                {isCurrent && !p.toolsReady && (
                  <p className={styles.projectSetupNotice}>
                    {t("project.tools_failed.before")}{" "}
                    <code>unity-editor/UnibridgeTools.cs</code>{" "}
                    {t("project.tools_failed.middle")}{" "}
                    <code>{p.path}/Assets/Editor/</code>{" "}
                    {t("project.tools_failed.after")}
                  </p>
                )}

                {/* Unityの起動はここまで遅らせている。VPM操作やgit pullを
                    済ませてから開けば、常駐を起こし直さずに済む */}
                {isCurrent && p.toolsReady && (
                  <Link
                    href={closePreview?.key ? `/project/${p.id}?close=${encodeURIComponent(closePreview.key)}` : `/project/${p.id}`}
                    className={styles.openInUnity}
                  >
                    {/* ほかの画面で開いていることは、上の印（「N つの画面で開いています」）で伝える */}
                    {t("project.open_in_unity")}
                  </Link>
                )}

                {/* 開くと上限を超えるとき、どの Unity を閉じることになるかを押す前に出す */}
                {isCurrent && p.toolsReady && closePreview && (
                  <p className={styles.projectSetupNotice}>
                    {closePreview.key
                      ? t("project.open_will_close", { max: closePreview.max, name: nameOf(closePreview.key) })
                      : t("project.open_over_limit", { max: closePreview.max, count: closePreview.running + 1 })}
                  </p>
                )}

                {/* アップロードだけができない状態。Unityは開けるので注意書きに留める */}
                {isCurrent && p.toolsReady && !p.uploadToolsReady && (
                  <p className={styles.projectSetupNotice}>
                    <code>UnibridgeUpload.cs</code>{" "}
                    {t("project.upload_tools_missing")}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
