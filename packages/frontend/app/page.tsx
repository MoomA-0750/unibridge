"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { setProjectScope } from "@/lib/project-scope";
import dynamic from "next/dynamic";
import { ProjectContext } from "./context/ProjectContext";
import { HistoryProvider } from "./context/HistoryContext";
import { AppHeader } from "./components/AppHeader";
import { PanelMenu } from "./components/PanelMenu";
import { LayoutMenu } from "./components/LayoutMenu";
import { PanelHostProvider } from "./context/PanelHostContext";
import { useT } from "./context/LocaleContext";
import { MANAGE_PANELS, MANAGE_PRIMARY_PANELS } from "./components/panels";
import type { Project } from "@/lib/types";
import styles from "./ui.module.css";

// dockviewは実ピクセルサイズを前提にレイアウト計算するため、SSRさせずクライアント専用でマウントする
const DockviewShell = dynamic(
  () => import("./components/DockviewShell").then((m) => m.DockviewShell),
  { ssr: false },
);

/**
 * 管理画面。プロジェクト選択・ファイル・VPM・Git。
 *
 * **この画面ではUnityを起動しない。** ここでの操作はどれも常駐Unityを落とすため
 * （git pull・チェックアウト・ファイル書き換え・VPM操作）、先に起こしても捨てることになる。
 * 常駐の起動は「Unityで開く」（`/project/[id]` への遷移）まで遅らせている。
 */
export default function Home() {
  const t = useT();
  const [current, setCurrent] = useState<Project | null>(null);
  // 一覧を読み終えたか。★読む前に「選ばれていません」と出していた（選んであるのに数秒そう見えた）
  const [known, setKnown] = useState(false);
  // この画面の要求は、ここで選んだプロジェクトを名乗る（選ぶ前は名乗らない。lib/project-scope.ts）
  setProjectScope(current?.id ?? null);

  // DockviewShell配下の各パネルはportal経由でマウントされるが、
  // Reactのcontextはportal境界を越えて伝播するのでここから配れる
  const setCurrentStable = useCallback((p: Project | null) => {
    setCurrent(p);
    setKnown(true);
  }, []);

  // ★ホーム画面のアイコン（PWA）から開いたときは、選んであるプロジェクトの編集画面へ移る。アイコンはこの一覧の
  //   画面（/）から開くので、編集画面の ☰・ビルド先・Play などが「メニューバーから消えた」ように見えた（2026-11-19、
  //   本人の指摘）。起動した最初の1回だけ（一覧に戻ってきたときは移らない）
  const router = useRouter();
  useEffect(() => {
    if (!known || !current) return;
    const standalone =
      window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
    if (!standalone) return;
    try {
      if (sessionStorage.getItem("unibridge.pwa-launched")) return;
      sessionStorage.setItem("unibridge.pwa-launched", "1");
    } catch {
      return;
    }
    router.replace(`/project/${encodeURIComponent(current.id)}`);
  }, [known, current, router]);

  return (
    <ProjectContext.Provider value={{ current, setCurrent: setCurrentStable }}>
      {/* この画面では履歴に載る操作は起きないが、履歴パネルは両方の画面に置くため
          providerも両方に要る（パネル側は同じコードを使い回している） */}
      <HistoryProvider>
        {/* ヘッダの「パネル」「レイアウト」メニューから、この画面のdockviewを触れるようにする */}
        <PanelHostProvider panels={MANAGE_PANELS} scope="manage">
        <div className={styles.shell}>
          <AppHeader currentName={current?.name}>
            <PanelMenu />
            <LayoutMenu />
            <span className={styles.headerCurrent}>
              {current ? (
                <strong>{current.name}</strong>
              ) : known ? (
                t("header.no_project")
              ) : null}
            </span>
          </AppHeader>

          <DockviewShell
            panels={MANAGE_PANELS}
            scope="manage"
            primaryIds={MANAGE_PRIMARY_PANELS}
          />
        </div>
        </PanelHostProvider>
      </HistoryProvider>
    </ProjectContext.Provider>
  );
}
