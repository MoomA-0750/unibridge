"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import {
  fetchProjects,
  fetchUnityStatus,
  openProjectInUnity,
  setCurrentProject,
} from "@/lib/api";
import type { Project } from "@/lib/types";
import { ProjectContext } from "../../context/ProjectContext";
import {
  AutoPreviewProvider,
  useAutoPreview,
} from "../../context/AutoPreviewContext";
import { ResumeRunningImports } from "../../components/ResumeRunningImports";
import { UploadProvider } from "../../context/UploadContext";
import { HistoryProvider } from "../../context/HistoryContext";
import { HierarchyProvider } from "../../context/HierarchyContext";
import { MenuCatalogProvider } from "../../context/MenuCatalogContext";
import { AppHeader } from "../../components/AppHeader";
import { PlayControls } from "../../components/PlayControls";
import { MenuBar } from "../../components/MenuBar";
import { ErrorNotice } from "../../components/ErrorNotice";
import { UploadDialogHost } from "../../components/UploadDialogHost";
import { LayoutMenu } from "../../components/LayoutMenu";
import { PanelHostProvider } from "../../context/PanelHostContext";
import { EditorShortcuts } from "../../components/EditorShortcuts";
import { EDITOR_PANELS, EDITOR_PRIMARY_PANELS } from "../../components/panels";
import { useT } from "../../context/LocaleContext";
import styles from "../../ui.module.css";
import { Icon } from "../../components/Icon";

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
        const status = await fetchUnityStatus();
        const alreadyOpen =
          status.state === "running" && status.projectName === project.name;
        if (alreadyOpen) return;
        const res = await openProjectInUnity();
        followCapture(res.jobId);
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
  const t = useT();
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState<unknown>(null);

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
              <AppHeader leading={project && <MenuBar />} center={project && <PlayControls />}>
                {/* パネルを開くのはメニューバーの Window から（Unity と同じ） */}
                <LayoutMenu />
                {/* Unityを明示的に終了させるボタンは置かない。
                    常駐は放っておけば10分で自動終了し、パッケージ更新や
                    プロジェクトの切り替えのように落とすべき場面はbackendが落とす。
                    使う側から見て「戻る」以外の選択肢を作らない */}
                <Link href="/" className={styles.backLink}>
                  <Icon name="arrowLeft" size={12} /> {t("header.back_to_projects")}
                </Link>
                <span className={styles.headerCurrent}>
                  {project ? (
                    <>
                      {t("project.editing_in_unity")}{" "}
                      <strong>{project.name}</strong>
                    </>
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
                <>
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
                </>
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
