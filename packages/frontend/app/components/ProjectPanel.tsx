"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { fetchProjects, setCurrentProject } from "@/lib/api";
import type { Project } from "@/lib/types";
import { Panel } from "./Panel";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

/** ISO 8601 を「2026/07/27 14:07」の形に整える */
function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function ProjectPanel({
  currentId,
  onCurrentChange,
}: {
  currentId: string | null;
  onCurrentChange: (project: Project | null) => void;
}) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  /** 切り替え中のプロジェクトID（多重クリック防止と表示に使う） */
  const [switching, setSwitching] = useState<string | null>(null);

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

  const select = async (project: Project) => {
    if (project.id === currentId || switching) return;
    setSwitching(project.id);
    setError(null);
    try {
      const res = await setCurrentProject(project.id);
      onCurrentChange(res.current);
    } catch (e) {
      setError(e);
    } finally {
      setSwitching(null);
    }
  };

  return (
    <Panel
      title="プロジェクト"
      actions={
        <button
          type="button"
          className={styles.uploadButton}
          onClick={() => void load()}
        >
          再読み込み
        </button>
      }
    >
      {error ? <ErrorNotice error={error} onRetry={() => void load()} /> : null}

      {!projects && !error && <p className={styles.muted}>読み込み中…</p>}

      {projects?.length === 0 && (
        <p className={styles.muted}>
          PROJECTS_ROOT配下にUnityプロジェクトが見つかりませんでした。
          backendの <code>PROJECTS_ROOT</code> 設定を確認してください
          （<code>Assets/</code> を持つディレクトリのみ対象です）。
        </p>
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
                        選択中
                      </span>
                    )}
                    {switching === p.id && (
                      <span className={styles.badge}>切り替え中…</span>
                    )}
                    {/* Unityを使う操作が1つもできない状態。選ぶ前に分かるようにする */}
                    {!p.toolsInstalled && (
                      <span className={`${styles.badge} ${styles.badgeBroken}`}>
                        準備が必要
                      </span>
                    )}
                    <span className={styles.badge}>
                      {p.hasGit ? "git" : "git無し"}
                    </span>
                    <span>更新 {formatDate(p.lastModified)}</span>
                  </span>
                  {p.remoteUrl && (
                    <span className={styles.remoteUrl}>{p.remoteUrl}</span>
                  )}
                </button>

                {/*
                  スクリプトが無いプロジェクトに「Unityで開く」を出さない。
                  押しても20〜30秒待たされた末に必ず失敗するので、
                  導線を出すこと自体が嘘になる（実際にこれで詰まった）。
                  代わりに、何をどこへ置けばよいかを出す
                */}
                {isCurrent && !p.toolsInstalled && (
                  <p className={styles.projectSetupNotice}>
                    このプロジェクトはまだUnityで開けません。unibridgeの{" "}
                    <code>unity-editor/UnibridgeTools.cs</code> を{" "}
                    <code>{p.path}/Assets/Editor/</code>{" "}
                    へコピーしてください（VRChatへのアップロードも使う場合は{" "}
                    <code>UnibridgeUpload.cs</code> も同じ場所へ）。
                  </p>
                )}

                {/* Unityの起動はここまで遅らせている。VPM操作やgit pullを
                    済ませてから開けば、常駐を起こし直さずに済む */}
                {isCurrent && p.toolsInstalled && (
                  <Link href={`/project/${p.id}`} className={styles.openInUnity}>
                    Unityで開く
                  </Link>
                )}

                {/* アップロードだけができない状態。Unityは開けるので注意書きに留める */}
                {isCurrent && p.toolsInstalled && !p.uploadToolsInstalled && (
                  <p className={styles.projectSetupNotice}>
                    <code>UnibridgeUpload.cs</code>{" "}
                    が置かれていないため、VRChatへのアップロードはできません（他の操作は使えます）。
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
