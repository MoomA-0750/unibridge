"use client";

import { setProjectScope } from "@/lib/project-scope";
import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  fetchProjects,
  openProjectInUnity,
  setCurrentProject,
} from "@/lib/api";
import type { Project } from "@/lib/types";
import { refreshUnityStatus } from "@/lib/unity-status-feed";
import { ProjectContext } from "../../context/ProjectContext";
import {
  AutoPreviewProvider,
  useAutoPreview,
} from "../../context/AutoPreviewContext";
import { ResumeRunningImports } from "../../components/ResumeRunningImports";
import { UploadProvider } from "../../context/UploadContext";
import { HistoryProvider } from "../../context/HistoryContext";
import { HierarchyProvider } from "../../context/HierarchyContext";
import { ProjectTitle } from "../../components/ProjectTitle";
import { MenuCatalogProvider } from "../../context/MenuCatalogContext";
import { AppHeader } from "../../components/AppHeader";
import { PlayControls } from "../../components/PlayControls";
import { MenuBar } from "../../components/MenuBar";
import { ErrorNotice } from "../../components/ErrorNotice";
import { UploadDialogHost } from "../../components/UploadDialogHost";
import { LayoutMenu } from "../../components/LayoutMenu";
import { PanelHostProvider } from "../../context/PanelHostContext";
import { EditorShortcuts } from "../../components/EditorShortcuts";
import { UnityLimitBanner } from "../../components/UnityLimitBanner";
import { UnityLimitGate } from "../../components/UnityLimitGate";
import { useViewingHeartbeat } from "@/lib/project-viewing";
import { EDITOR_PANELS, EDITOR_PRIMARY_PANELS } from "../../components/panels";
import { useT } from "../../context/LocaleContext";
import styles from "../../ui.module.css";

// dockviewは実ピクセルサイズを前提にレイアウト計算するため、SSRさせずクライアント専用でマウントする
const DockviewShell = dynamic(
  () => import("../../components/DockviewShell").then((m) => m.DockviewShell),
  { ssr: false },
);

/**
 * 「Unityで開く」の実務。providerの内側に置く必要があるので別コンポーネントにしてある。
 *
 * この画面に居ること自体が「このプロジェクトをUnityで開いている」状態なので、
 * 直リンクやリロードで来た場合もここで常駐を起こし直す。
 * ただし**そのプロジェクトの常駐が既に生きているなら撮り直さない**
 * （リロードのたびに無駄な撮影と通信が走るため）。
 */
function UnityOpener({ project }: { project: Project }) {
  const { followCapture } = useAutoPreview();
  const doneRef = useRef(false);

  useEffect(() => {
    // React Strict Modeの開発時二重実行で2回開かないようにする
    if (doneRef.current) return;
    doneRef.current = true;

    void (async () => {
      try {
        const status = await refreshUnityStatus();
        const alreadyOpen =
          status.state === "running" && status.projectName === project.name;
        if (alreadyOpen) return;
        const res = await openProjectInUnity();
        followCapture(res.jobId);
        void refreshUnityStatus().catch(() => {});
      } catch {
        // 起動の失敗はプレビューパネル側（followCapture経由）か、
        // 実際に操作したときのエラー表示で出る。ここでは黙って諦める
      }
    })();
  }, [project.name, followCapture]);

  return null;
}

/**
 * Unityで開いた画面（`/project/[id]`）の中身。
 *
 * 管理画面と同じ `DockviewShell` を、パネルの集合だけ差し替えて使っている。
 */
export function ProjectWorkspace({ projectId }: { projectId: string }) {
  // ★このタブの要求は、このプロジェクトを名乗る（lib/project-scope.ts）。子の取得より先に決めるので、
  //   描く時点で決める（effect では子の effect が先に走る）
  setProjectScope(projectId);
  const t = useT();
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState<unknown>(null);
  /** 一覧（上限で閉じる Unity の名前を出すため） */
  const [names, setNames] = useState<Record<string, string>>({});
  // このタブがこのプロジェクトを開いていると backend に名乗る（一覧の「開いています」と、上限で閉じる前の知らせ）
  useViewingHeartbeat(projectId);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetchProjects();
      const found = res.projects.find((p) => p.id === projectId);
      if (!found) {
        throw new Error(`Project not found: ${projectId}`);
      }
      // URLが正。backendの選択状態をこのプロジェクトに合わせる
      // （リロード・直リンク・別タブからの復元がこれで効く）
      if (res.currentId !== projectId) await setCurrentProject(projectId);
      setNames(Object.fromEntries(res.projects.map((p) => [p.id, p.name])));
      setProject(found);
    } catch (e) {
      setError(e);
    }
  }, [projectId]);

  useEffect(() => {
    // マウント時のデータ取得。eslint-config-nextの`set-state-in-effect`は
    // 標準的なfetch-on-mountパターンも一律で検知するため無効化する
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const setCurrentNoop = useCallback(() => {
    // この画面ではプロジェクトはURLが決める。contextのsetterは使わない
  }, []);

  return (
    <ProjectContext.Provider
      value={{ current: project, setCurrent: setCurrentNoop }}
    >
      <AutoPreviewProvider>
        {/* アップロードの状態はパネルの外に置く。executeは3分近くかかり、
            dockviewのタブを切り替えるとパネルはアンマウントされるため */}
        <UploadProvider projectId={projectId}>
          {/* ページを更新する前に始めた取り込みが走っていれば、終わるまで追って知らせる */}
          <ResumeRunningImports />
          {/* 履歴の「取り直しの合図」もパネルの外に置く（履歴タブを開いていない
              間に操作しても、開いたときには最新が出るように） */}
          <HistoryProvider>
            {/* ツリーと選択とInspectorの未保存の編集。**パネルの外に置く。**
                Inspectorは独立したパネルなので、タブを切り替えると
                dockviewがアンマウントする（中に置くと編集が黙って消える）。
                `key` はここに振る（プロジェクトが変われば選択もツリーも作り直す） */}
            <HierarchyProvider key={projectId}>
            {/* メニューの一覧と実行（上部のメニューバーと Menus パネルで共有） */}
            <MenuCatalogProvider>
            {/* ヘッダの「パネル」「レイアウト」メニューから、この画面のdockviewを触れるようにする */}
            <PanelHostProvider panels={EDITOR_PANELS} scope="editor">
            <div className={styles.shell}>
              <AppHeader leading={project && <MenuBar />} center={project && <PlayControls />} currentName={project?.name}>
                {/* パネルを開くのはメニューバーの Window から（Unity と同じ） */}
                <LayoutMenu />
                {/* プロジェクト一覧へ戻るのは、左端のメニューの一番上から */}
                <span className={styles.headerCurrent}>
                  {project ? (
                    <ProjectTitle name={project.name} />
                  ) : (
                    t("common.loading")
                  )}
                </span>
              </AppHeader>
              {project && <EditorShortcuts />}

              {error ? (
                <div className={styles.dockPanelBody}>
                  <ErrorNotice error={error} onRetry={() => void load()} />
                </div>
              ) : project ? (
                <UnityLimitGate projectId={projectId} projectName={(id) => names[id] ?? id}>
                  <UnityOpener project={project} />
                  {/* PC幅では左にHierarchyとInspectorを縦に積み、右にプレビューを並べる。
                      編集対象を選びながら結果を見られる方が自然なため
                      （スマホ幅では管理画面と同じくタブに畳まれる）。
                      **Inspectorをタブの裏に置かない**のは、選んだ結果が
                      その場で見えないと選べたのかどうか分からないため（Q32） */}
                  <DockviewShell
                    panels={EDITOR_PANELS}
                    scope="editor"
                    primaryIds={EDITOR_PRIMARY_PANELS}
                  />
                  {/* 著作権同意の確認ダイアログ。パネルではなく画面全体に出す */}
                  <UploadDialogHost />
                  {/* 上限で、このプロジェクトの Unity を閉じる（閉じた）知らせ */}
                  <UnityLimitBanner />
                </UnityLimitGate>
              ) : (
                <div className={styles.dockPanelBody}>
                  <p className={styles.muted}>{t("common.loading")}</p>
                </div>
              )}
            </div>
            </PanelHostProvider>
            </MenuCatalogProvider>
            </HierarchyProvider>
          </HistoryProvider>
        </UploadProvider>
      </AutoPreviewProvider>
    </ProjectContext.Provider>
  );
}
