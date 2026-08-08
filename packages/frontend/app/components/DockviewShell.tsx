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
import { UploadPanel } from "./UploadPanel";
import { HistoryPanel } from "./HistoryPanel";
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

function UploadDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody note={NO_PROJECT_NOTE} />;
  return (
    <div className={styles.dockPanelBody}>
      <UploadPanel key={current.id} />
    </div>
  );
}

function HistoryDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody note={NO_PROJECT_NOTE} />;
  return (
    <div className={styles.dockPanelBody}>
      <HistoryPanel key={current.id} />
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
  upload: UploadDockPanel,
  history: HistoryDockPanel,
};

export type PanelId = keyof typeof components;
export type PanelSpec = { id: PanelId; title: string };

/**
 * 管理画面（`/`）のパネル。ここでの操作はどれも常駐Unityを落とすので、
 * Unityを起動しない画面としてまとめてある。
 */
export const MANAGE_PANELS: PanelSpec[] = [
  { id: "project", title: "プロジェクト" },
  { id: "files", title: "ファイル" },
  { id: "vpm", title: "パッケージ (VPM)" },
  { id: "git", title: "Git" },
  // 履歴は両方の画面に置く（Unityを開かずに何をしたか振り返れるように）
  { id: "history", title: "履歴" },
];

/**
 * Unityで開いた画面（`/project/[id]`）のパネル。
 *
 * Git・ファイルは管理画面と両方に置いてある。編集したらそのままコミットしたい、
 * 編集中にファイルを見たり差し替えたりしたいため。
 * commit/push・一覧・ダウンロードは常駐Unityを落とさない。
 * pull・チェックアウト・アップロード（＝プロジェクトが外から書き換わる操作）は落とすが、
 * それはヘッダのステータス表示に出るし、次の操作で起動し直される
 * （透過的な再起動は元からの挙動）。
 */
export const EDITOR_PANELS: PanelSpec[] = [
  { id: "hierarchy", title: "Hierarchy" },
  { id: "preview", title: "プレビュー" },
  { id: "upload", title: "アップロード" },
  { id: "files", title: "ファイル" },
  { id: "git", title: "Git" },
  { id: "history", title: "履歴" },
];

function buildLayout(
  api: DockviewApi,
  isMobile: boolean,
  panels: PanelSpec[],
  primaryId: PanelId | undefined,
) {
  api.clear();

  // スマホ幅、または左に固定するパネルの指定が無いときは
  // 全パネルを1グループのタブにまとめる（並べ替えドラッグ不要）
  const primary = isMobile ? undefined : primaryId;

  if (!primary) {
    let previousId: string | null = null;
    for (const p of panels) {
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
    activateFirst(api, panels[0]?.id);
    return;
  }

  // タブレット/PC幅: 指定されたパネルを左に固定し、残りは右側で1グループのタブにする
  const primarySpec = panels.find((p) => p.id === primary);
  api.addPanel({
    id: primary,
    component: primary,
    title: primarySpec?.title ?? primary,
  });
  let previousId: string | null = null;
  for (const p of panels.filter((p) => p.id !== primary)) {
    api.addPanel({
      id: p.id,
      component: p.id,
      title: p.title,
      position: previousId
        ? { referencePanel: previousId, direction: "within" }
        : { referencePanel: primary, direction: "right" },
    });
    previousId = p.id;
  }
  activateFirst(api, panels.find((p) => p.id !== primary)?.id);
}

/**
 * 最初のパネルをアクティブにする。
 *
 * dockviewは**最後に追加したパネル**をアクティブにするため、これを呼ばないと
 * 「パネルを1枚足したら初期表示のタブが変わる」ことになる（履歴パネルを
 * 足したときに実際にそうなった）。並びの先頭を初期表示にすると決めておけば、
 * 今後パネルが増えても初期表示は変わらない。
 */
function activateFirst(api: DockviewApi, id: PanelId | undefined) {
  if (!id) return;
  api.getPanel(id)?.api.setActive();
}

/**
 * タイリングレイアウトの器。管理画面とUnity画面で同じものを使い回す。
 *
 * @param panels このシェルに並べるパネル
 * @param primaryId タブレット/PC幅で左に固定するパネル（省略時は全部タブにまとめる）
 */
export function DockviewShell({
  panels,
  primaryId,
}: {
  panels: PanelSpec[];
  primaryId?: PanelId;
}) {
  const apiRef = useRef<DockviewApi | null>(null);
  const isMobileRef = useRef<boolean | null>(null);

  // 幅の区分が変わった時だけ再構築する（リサイズのたびにパネルを壊さないため）。
  // 現在のapiインスタンスに対して未構築かどうかで判定する必要がある — 単に
  // 「その幅は構築済みか」で判定すると、React Strict Modeの開発時二重実行で
  // onReadyが2回呼ばれた際、1回目（すぐ破棄される旧インスタンス）で構築済みと
  // 記録されてしまい、2回目（実際に使われるインスタンス）への構築がスキップされてしまう
  const applyLayoutForWidth = useCallback(
    (force = false) => {
      const api = apiRef.current;
      if (!api) return;
      const isMobile = window.innerWidth <= MOBILE_BREAKPOINT;
      if (!force && isMobileRef.current === isMobile) return;
      isMobileRef.current = isMobile;
      buildLayout(api, isMobile, panels, primaryId);
    },
    [panels, primaryId],
  );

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

  // dockviewのテーマクラスはOSのライト/ダークに追従しない。高さ・角丸といった
  // 構造的な変数だけをテーマクラスから借り、色は `unibridge-dock` 側で
  // globals.cssのトークンに差し替えている（詳細はglobals.cssのコメント）。
  return (
    <div className={styles.dockviewContainer}>
      <DockviewReact
        components={components}
        onReady={onReady}
        className="dockview-theme-dark unibridge-dock"
      />
    </div>
  );
}
