"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { fetchProjects, setCurrentProject } from "@/lib/api";
import { onProjectsChanged } from "@/lib/events";
import type { Project } from "@/lib/types";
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

  // Gitパネルから `git init` すると、このカードの「git無し」の印はその場で嘘になる
  useEffect(() => onProjectsChanged(() => void load()), [load]);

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

  // 他のパネル（ファイル・VPM・Git）と同じ「ツールバー＋中身」の形にそろえる。
  // ここだけ枠付きのPanelを被せていたため、dockviewのタブに「プロジェクト」と
  // 出ているうえに中でもう一度枠とタイトルが出ていた（Phase 1の名残）
  return (
    <div className={styles.fileBrowser}>
      <div className={styles.fileBrowserToolbar}>
        <span className={styles.muted}>
          {projects ? `${projects.length}件` : ""}
        </span>
        <div className={styles.vpmToolbarActions}>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => void load()}
          >
            再読み込み
          </button>
        </div>
      </div>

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
                    {/*
                      Unity側スクリプトがまだ揃っていない（または古い）。
                      選べばbackendが自動で揃えるので、警告ではなく予告として出す
                    */}
                    {!p.toolsReady && (
                      <span className={styles.badge}>選ぶと準備されます</span>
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
                  選択済みなのに揃っていない＝**自動配置に失敗した**ということ。
                  押せば20〜30秒待たされた末に必ず失敗するので「Unityで開く」は出さず、
                  失敗していることと手で置く方法を出す
                */}
                {isCurrent && !p.toolsReady && (
                  <p className={styles.projectSetupNotice}>
                    Unity側スクリプトを自動で配置できませんでした。このままではUnityで開けません。
                    backendのログで理由を確認するか、unibridgeの{" "}
                    <code>unity-editor/UnibridgeTools.cs</code> を{" "}
                    <code>{p.path}/Assets/Editor/</code> へ手でコピーしてください。
                  </p>
                )}

                {/* Unityの起動はここまで遅らせている。VPM操作やgit pullを
                    済ませてから開けば、常駐を起こし直さずに済む */}
                {isCurrent && p.toolsReady && (
                  <Link href={`/project/${p.id}`} className={styles.openInUnity}>
                    Unityで開く
                  </Link>
                )}

                {/* アップロードだけができない状態。Unityは開けるので注意書きに留める */}
                {isCurrent && p.toolsReady && !p.uploadToolsReady && (
                  <p className={styles.projectSetupNotice}>
                    <code>UnibridgeUpload.cs</code>{" "}
                    を配置できなかったため、VRChatへのアップロードはできません（他の操作は使えます）。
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
