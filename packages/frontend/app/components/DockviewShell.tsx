"use client";

import { useCallback, useEffect, useRef } from "react";
import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
} from "dockview-react";
import "dockview-react/dist/styles/dockview.css";
import { ProjectPanel } from "./ProjectPanel";
import { FileBrowser } from "./FileBrowser";
import { VpmPanel } from "./VpmPanel";
import { GitPanel } from "./GitPanel";
import { PreviewPanel } from "./PreviewPanel";
import { HierarchyPanel } from "./HierarchyPanel";
import { useProjectContext } from "../context/ProjectContext";
import styles from "../ui.module.css";

const NO_PROJECT_NOTE = "先にプロジェクトを選択してください。";

/**
 * この幅を境に「タブ切替のみ（ドラッグ不要）」⇔「複数グループの自由配置」を切り替える。
 * dockviewは公式にtouch/mobile対応を謳うが、パネルのドラッグ並べ替えは
 * 実機検証時点でもGitHub issue #696 / #930 が未解決（リサイズのみ対応）。
 * そのためスマホ幅では最初から1グループにまとめ、ドラッグ操作自体を発生させない設計にしている。
 */
const MOBILE_BREAKPOINT = 800;

function PlaceholderBody({ note }: { note: string }) {
  return (
    <div className={styles.dockPanelBody}>
      <p className={styles.muted}>{note}</p>
    </div>
  );
}

function ProjectDockPanel() {
  const { current, setCurrent } = useProjectContext();
  return (
    <div className={styles.dockPanelBody}>
      <ProjectPanel currentId={current?.id ?? null} onCurrentChange={setCurrent} />
    </div>
  );
}

function FilesDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody note={NO_PROJECT_NOTE} />;
  return (
    <div className={styles.dockPanelBody}>
      <FileBrowser projectId={current.id} />
    </div>
  );
}

function VpmDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody note={NO_PROJECT_NOTE} />;
  return (
    <div className={styles.dockPanelBody}>
      <VpmPanel key={current.id} />
    </div>
  );
}

function GitDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody note={NO_PROJECT_NOTE} />;
  return (
    <div className={styles.dockPanelBody}>
      <GitPanel key={current.id} />
    </div>
  );
}

function PreviewDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody note={NO_PROJECT_NOTE} />;
  return (
    <div className={styles.dockPanelBody}>
      <PreviewPanel key={current.id} />
    </div>
  );
}

function HierarchyDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody note={NO_PROJECT_NOTE} />;
  return (
    <div className={styles.dockPanelBody}>
      <HierarchyPanel key={current.id} />
    </div>
  );
}

const components = {
  project: ProjectDockPanel,
  files: FilesDockPanel,
  vpm: VpmDockPanel,
  git: GitDockPanel,
  preview: PreviewDockPanel,
  hierarchy: HierarchyDockPanel,
};

const PANELS: { id: keyof typeof components; title: string }[] = [
  { id: "project", title: "プロジェクト" },
  { id: "files", title: "ファイル" },
  { id: "vpm", title: "パッケージ (VPM)" },
  { id: "git", title: "Git" },
  { id: "preview", title: "プレビュー" },
  { id: "hierarchy", title: "Hierarchy" },
];

function buildLayout(api: DockviewApi, isMobile: boolean) {
  api.clear();

  if (isMobile) {
    // スマホ幅: 全パネルを1グループのタブにまとめる（並べ替えドラッグ不要）
    let previousId: string | null = null;
    for (const p of PANELS) {
      api.addPanel({
        id: p.id,
        component: p.id,
        title: p.title,
        position: previousId
          ? { referencePanel: previousId, direction: "within" }
          : undefined,
      });
      previousId = p.id;
    }
    return;
  }

  // タブレット/PC幅: プロジェクト一覧を左に固定し、残りは右側で1グループのタブにする
  api.addPanel({ id: "project", component: "project", title: "プロジェクト" });
  let previousId: string | null = null;
  for (const p of PANELS.filter((p) => p.id !== "project")) {
    api.addPanel({
      id: p.id,
      component: p.id,
      title: p.title,
      position: previousId
        ? { referencePanel: previousId, direction: "within" }
        : { referencePanel: "project", direction: "right" },
    });
    previousId = p.id;
  }
}

export function DockviewShell() {
  const apiRef = useRef<DockviewApi | null>(null);
  const isMobileRef = useRef<boolean | null>(null);

  // 幅の区分が変わった時だけ再構築する（リサイズのたびにパネルを壊さないため）。
  // 現在のapiインスタンスに対して未構築かどうかで判定する必要がある — 単に
  // 「その幅は構築済みか」で判定すると、React Strict Modeの開発時二重実行で
  // onReadyが2回呼ばれた際、1回目（すぐ破棄される旧インスタンス）で構築済みと
  // 記録されてしまい、2回目（実際に使われるインスタンス）への構築がスキップされてしまう
  const applyLayoutForWidth = useCallback((force = false) => {
    const api = apiRef.current;
    if (!api) return;
    const isMobile = window.innerWidth <= MOBILE_BREAKPOINT;
    if (!force && isMobileRef.current === isMobile) return;
    isMobileRef.current = isMobile;
    buildLayout(api, isMobile);
  }, []);

  const onReady = useCallback(
    (event: DockviewReadyEvent) => {
      apiRef.current = event.api;
      applyLayoutForWidth(true);
    },
    [applyLayoutForWidth],
  );

  useEffect(() => {
    const onResize = () => applyLayoutForWidth(false);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [applyLayoutForWidth]);

  return (
    <div className={styles.dockviewContainer}>
      <DockviewReact
        components={components}
        onReady={onReady}
        className="dockview-theme-dark"
      />
    </div>
  );
}
