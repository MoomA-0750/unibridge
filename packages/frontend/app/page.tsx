"use client";

import { useCallback, useState } from "react";
import dynamic from "next/dynamic";
import { ProjectContext } from "./context/ProjectContext";
import { AutoPreviewProvider } from "./context/AutoPreviewContext";
import type { Project } from "@/lib/types";
import styles from "./ui.module.css";

// dockviewは実ピクセルサイズを前提にレイアウト計算するため、SSRさせずクライアント専用でマウントする
const DockviewShell = dynamic(
  () => import("./components/DockviewShell").then((m) => m.DockviewShell),
  { ssr: false },
);

/**
 * ホーム画面。
 *
 * Phase 1タスク1のスコープは「frontend土台＋プロジェクト選択の縦切り」。
 * ファイルブラウザ / VPM / Git / プレビューはタスク2〜5で実装するため、
 * ここではdockviewのパネル配置とプロジェクト未選択時の操作不可状態だけを用意している。
 */
export default function Home() {
  const [current, setCurrent] = useState<Project | null>(null);

  // DockviewShell配下の各パネルはportal経由でマウントされるが、
  // Reactのcontextはportal境界を越えて伝播するのでここから配れる
  const setCurrentStable = useCallback((p: Project | null) => {
    setCurrent(p);
  }, []);

  return (
    <ProjectContext.Provider value={{ current, setCurrent: setCurrentStable }}>
      {/* 自動再撮影はプレビュータブを閉じている間も動く必要があるため、
          PreviewPanelの中ではなくここ（provider階層）に状態と実行を置く */}
      <AutoPreviewProvider>
        <div className={styles.shell}>
          <header className={styles.header}>
            <span className={styles.brand}>unibridge</span>
            <span className={styles.headerCurrent}>
              {current ? (
                <>
                  選択中: <strong>{current.name}</strong>
                </>
              ) : (
                "プロジェクト未選択"
              )}
            </span>
          </header>

          <DockviewShell />
        </div>
      </AutoPreviewProvider>
    </ProjectContext.Provider>
  );
}
