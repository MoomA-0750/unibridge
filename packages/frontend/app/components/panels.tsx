"use client";

import { useCallback, useEffect, useState, type ComponentType } from "react";
import dynamic from "next/dynamic";
import { usePanelHost } from "../context/PanelHostContext";
import type { IDockviewPanelProps } from "dockview-react";
import { ProjectPanel } from "./ProjectPanel";
import { FileBrowser } from "./FileBrowser";
import { ProjectByItemView } from "./ProjectByItemView";
import { fetchProjects } from "@/lib/api";
import type { Project } from "@/lib/types";
import { GamePanel } from "./GamePanel";
import { PreviewPanel } from "./PreviewPanel";
import { HierarchyPanel } from "./HierarchyPanel";
import { InspectorPanel } from "./InspectorPanel";
import { MenusPanel } from "./MenusPanel";
import { EditorWindowsPanel } from "./EditorWindowsPanel";
import { UnityInspectorPanel } from "./UnityInspectorPanel";
import { PreviewTabPanel } from "./PreviewTabPanel";
import { withPanelBoundary } from "./PanelErrorBoundary";
import { useProjectContext } from "../context/ProjectContext";
import { useT } from "../context/LocaleContext";
import { latestUnityStatus, useUnityStatusFeed } from "@/lib/unity-status-feed";
import type { MessageKey } from "@/lib/i18n";
import styles from "../ui.module.css";

// ★開くまで要らないパネルは、開いたときに読む（最初のページに全部のパネルの中身が入っていた）。
//   Hierarchy・Inspector・Scene・Game・Project・ファイルは開いた直後から要るので、そのまま
const DownloadsPanel = dynamic(() => import("./DownloadsPanel").then((m) => m.DownloadsPanel), { ssr: false });
const BrowserPanel = dynamic(() => import("./BrowserPanel").then((m) => m.BrowserPanel), { ssr: false });
const VpmPanel = dynamic(() => import("./VpmPanel").then((m) => m.VpmPanel), { ssr: false });
const GitPanel = dynamic(() => import("./GitPanel").then((m) => m.GitPanel), { ssr: false });
const ToolAdaptersPanel = dynamic(() => import("./ToolAdaptersPanel").then((m) => m.ToolAdaptersPanel), { ssr: false });
const UploadPanel = dynamic(() => import("./UploadPanel").then((m) => m.UploadPanel), { ssr: false });
const LibraryPanel = dynamic(() => import("./LibraryPanel").then((m) => m.LibraryPanel), { ssr: false });
const HistoryPanel = dynamic(() => import("./HistoryPanel").then((m) => m.HistoryPanel), { ssr: false });
const SettingsPanel = dynamic(() => import("./SettingsPanel").then((m) => m.SettingsPanel), { ssr: false });
const MigrationPanel = dynamic(() => import("./MigrationPanel").then((m) => m.MigrationPanel), { ssr: false });
const LogPanel = dynamic(() => import("./LogPanel").then((m) => m.LogPanel), { ssr: false });
const AssistantPanel = dynamic(() => import("./AssistantPanel").then((m) => m.AssistantPanel), { ssr: false });
const AnimatorPanel = dynamic(() => import("./AnimatorPanel").then((m) => m.AnimatorPanel), { ssr: false });
const AnimationPanel = dynamic(() => import("./AnimationPanel").then((m) => m.AnimationPanel), { ssr: false });
const BakePanel = dynamic(() => import("./BakePanel").then((m) => m.BakePanel), { ssr: false });
const TextEditorPanel = dynamic(() => import("./TextEditorPanel").then((m) => m.TextEditorPanel), { ssr: false });
const TimelinePanel = dynamic(() => import("./TimelinePanel").then((m) => m.TimelinePanel), { ssr: false });
const UnityToolWindowPanel = dynamic(
  () => import("./UnityToolWindowPanel").then((m) => m.UnityToolWindowPanel),
  { ssr: false },
);

// ---------------------------------------------------------------------------
// パネルの種類と、それぞれの中身。
//
// **種類（ここのキー）とパネル1枚（dockviewのインスタンスID）は別物。**
// 同じ種類を何枚でも開けるようにしたので、IDは `files-2` のように採番する
// （`DockviewShell` の `nextPanelId`）。
// ---------------------------------------------------------------------------

function PlaceholderBody() {
  const t = useT();
  return (
    <div className={styles.dockPanelBody}>
      <p className={`${styles.muted} ${styles.panelPlaceholder}`}>{t("common.select_project_first")}</p>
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

/**
 * ファイルパネルだけはタブに見ている場所を出す。
 * 複数枚開けるようにした以上、どれがどこを見ているのかがタブから分からないと選べない。
 */
// ---------------------------------------------------------------------------
// Project パネル（エクスプローラー）。
//
// ★以前は「Project」（開いているプロジェクトの中。Unity と連携）と「ファイル」（落としたもの・
//   ほかのプロジェクト）が別のパネルで、用途が重なっていた（本人の指摘）。1つにまとめ、上の
//   「見る場所」で切り替える。表示（リスト / アイコン・大きさ・2 カラムの木・サムネイル）は
//   `explorer-parts.tsx` の同じ部品を使う。何枚でも出せ、パネルごとに見る場所を持つ
//   （`params.loc` に残すので、保存したレイアウトにも残る）。
//   古いレイアウトの「ファイル」パネル（`downloads`）も、ここに「ダウンロード」を見る形で開く
// ---------------------------------------------------------------------------

/** 見る場所: 開いているプロジェクト / ダウンロード / ほかのプロジェクト（`p:<id>`） */
type ExplorerLoc = "project" | "downloads" | `p:${string}`;

function ExplorerDockPanel(props: IDockviewPanelProps & { defaultLoc: ExplorerLoc }) {
  const t = useT();
  const host = usePanelHost();
  const { current, setCurrent } = useProjectContext();
  const { api, params, defaultLoc } = props;
  const [loc, setLocState] = useState<ExplorerLoc>(() =>
    typeof params.loc === "string" ? (params.loc as ExplorerLoc) : defaultLoc,
  );
  const [projects, setProjects] = useState<Project[]>([]);
  useEffect(() => {
    fetchProjects().then((r) => setProjects(r.projects), () => undefined);
  }, []);
  const setLoc = (next: ExplorerLoc) => {
    setLocState(next);
    // ★名前は「ダウンロード」とほかのプロジェクトのときだけ付ける（今のプロジェクトの一番上は
    //   空にしてタブ側が言語に合わせて引く。保存したレイアウトに言語を焼き付けない）
    api.updateParameters({ loc: next, path: "" });
  };

  /**
   * 見ている場所をパネルの `params` にも書き戻す（レイアウトを保存すると、どのパネルが
   * どこを見ていたかも一緒に残る。Q18）
   */
  // ★タブの名前は常に「ファイル」（空にしてタブ側が言語に合わせて引く）。以前は見ているフォルダの
  //   名前を出していて、Prefab フォルダを開くと「Prefab」というタブに見えた（本人の指摘）
  const handlePathChange = useCallback(
    (path: string) => {
      api.setTitle("");
      api.updateParameters({ path });
    },
    [api],
  );
  // 最初に開く場所。読むのはマウント時の1回だけ（`FileBrowser` 側のstateの初期値）
  const initialPath = typeof params.path === "string" ? params.path : "";

  // 今のプロジェクトを見るときの見え方: フォルダ（FileBrowser）か、ライブラリの品ごと
  const [view, setViewState] = useState<"folder" | "items">(() => (params.view === "items" ? "items" : "folder"));
  const setView = (next: "folder" | "items") => {
    setViewState(next);
    setReveal(null);
    api.updateParameters({ view: next });
  };
  /** 品ごとの見え方から飛んできたパス。フォルダの見え方で開いてその物を光らせる */
  const [reveal, setReveal] = useState<{ path: string; n: number } | null>(null);
  const revealAsset = (p: string) => {
    setReveal({ path: p, n: (reveal?.n ?? 0) + 1 });
    setViewState("folder");
    api.updateParameters({ view: "folder", path: p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "" });
  };

  const picker = (
    <>
    <select
      className={`${styles.field} ${styles.downloadsRoot}`}
      value={loc}
      aria-label={t("explorer.location")}
      onChange={(e) => setLoc(e.target.value as ExplorerLoc)}
    >
      {current && <option value="project">{t("explorer.this_project", { name: current.name })}</option>}
      <option value="downloads">{t("downloads.root")}</option>
      {projects
        .filter((p) => p.id !== current?.id)
        .map((p) => (
          <option key={p.id} value={`p:${p.id}`}>
            {p.name}
          </option>
        ))}
    </select>
    {loc === "project" && current && (
      <select
        className={styles.field}
        value={view}
        aria-label={t("library.scan.view")}
        onChange={(e) => setView(e.target.value as "folder" | "items")}
      >
        <option value="folder">{t("library.scan.view_folder")}</option>
        <option value="items">{t("library.scan.view_items")}</option>
      </select>
    )}
    </>
  );

  // 開いているプロジェクトが無い（管理画面で未選択）なら、ダウンロードを見る
  const effective: ExplorerLoc = loc === "project" && !current ? "downloads" : loc;
  return (
    <div className={styles.dockPanelBody}>
      {effective === "project" && current && view === "items" ? (
        <ProjectByItemView key={current.id} projectId={current.id} onReveal={revealAsset} locationPicker={picker} />
      ) : effective === "project" && current ? (
        <FileBrowser
          key={`${current.id}:${reveal?.n ?? 0}`}
          projectId={current.id}
          initialPath={reveal ? (reveal.path.includes("/") ? reveal.path.slice(0, reveal.path.lastIndexOf("/")) : "") : initialPath}
          highlightPath={reveal?.path}
          onPathChange={handlePathChange}
          locationPicker={picker}
        />
      ) : (
        <DownloadsPanel
          scope={host?.scope === "editor" ? "editor" : "manage"}
          current={current}
          onCurrentChange={setCurrent}
          fixedRoot={effective === "downloads" ? "" : effective.slice(2)}
          locationPicker={picker}
        />
      )}
    </div>
  );
}

function FilesDockPanel(props: IDockviewPanelProps) {
  return <ExplorerDockPanel {...props} defaultLoc="project" />;
}


function VpmDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody />;
  return (
    <div className={styles.dockPanelBody}>
      <VpmPanel key={current.id} />
    </div>
  );
}

function GitDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody />;
  return (
    <div className={styles.dockPanelBody}>
      <GitPanel key={current.id} />
    </div>
  );
}

function PreviewDockPanel(props: IDockviewPanelProps) {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody />;
  // ★パネルごとに別の視点で映す。1つ目のパネルは共有の視点（Upload のサムネイルの「今の視点」などが使う）
  const own = props.api.id !== "preview";
  return (
    <div className={styles.dockPanelBodyFlush}>
      <PreviewPanel key={current.id} ownPose={own} projectId={current.id} panelId={props.api.id} />
    </div>
  );
}

/**
 * タブが見えているか（同じ帯の後ろに隠れていれば false）。
 * ★隠れたタブも絵を流し続けていて、画面とサーバーの間の接続（同じ相手へは6本まで）を
 *   常に塞いでいた。ダイアログを見張る問い合わせが出せず、Unity のダイアログが画面に出なかった
 */
function usePanelVisible(api: IDockviewPanelProps["api"] | undefined): boolean {
  const [visible, setVisible] = useState(api?.isVisible ?? true);
  useEffect(() => {
    if (!api) return;
    const d = api.onDidVisibilityChange((e) => setVisible(e.isVisible));
    return () => d.dispose();
  }, [api]);
  return visible;
}

function GameDockPanel(props: IDockviewPanelProps) {
  const { current } = useProjectContext();
  const visible = usePanelVisible(props.api);
  if (!current) return <PlaceholderBody />;
  return (
    <div className={styles.dockPanelBodyFlush}>
      <GamePanel key={current.id} active={visible} />
    </div>
  );
}

function HierarchyDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody />;
  return (
    <div className={styles.dockPanelBody}>
      <HierarchyPanel />
    </div>
  );
}

/**
 * Inspector。**Hierarchyと状態を共有している**（`HierarchyProvider`）ので、
 * ここでプロジェクトごとに `key` を振らない。振る場所は provider の側
 * （`ProjectWorkspace`）で、片方だけ作り直すと選択とツリーが食い違う。
 */
function InspectorDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody />;
  return (
    <div className={styles.dockPanelBody}>
      <InspectorPanel />
    </div>
  );
}

function UploadDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody />;
  return (
    <div className={styles.dockPanelBodyPadded}>
      <UploadPanel key={current.id} />
    </div>
  );
}

/**
 * 設定パネルだけは**プロジェクトを選んでいなくても開ける**。
 * リポジトリの登録もテーマも、どのプロジェクトを見ているかとは関係が無いし、
 * 「まずプロジェクトを選べ」と言われる画面から設定に行けないのは筋が悪い。
 */
function SettingsDockPanel() {
  return (
    <div className={styles.dockPanelBody}>
      <SettingsPanel />
    </div>
  );
}

/** 環境移行と移行前の安全チェック（プロジェクト未選択でも開ける） */
function MigrationDockPanel() {
  return (
    <div className={styles.dockPanelBody}>
      <MigrationPanel />
    </div>
  );
}

/**
 * ログパネルも**プロジェクトを選んでいなくても開ける**。
 * サーバーの起動やプロジェクトの切り替え自体のログがここに出るので、
 * 「まずプロジェクトを選べ」と言われる画面でこそ読めないと困る。
 */
function LogsDockPanel() {
  return (
    <div className={styles.dockPanelBody}>
      <LogPanel />
    </div>
  );
}

// BOOTH で買った物の一覧（どのプロジェクトにも使うので、プロジェクトを開かなくても出す）
function LibraryDockPanel() {
  return (
    <div className={styles.dockPanelBodyFlush}>
      <LibraryPanel />
    </div>
  );
}

function HistoryDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody />;
  return (
    <div className={styles.dockPanelBody}>
      <HistoryPanel key={current.id} />
    </div>
  );
}

function MenusDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody />;
  return <MenusPanel key={current.id} />;
}

/**
 * Unityの窓（L3）。**GUIモードの常駐でだけ意味がある**ので、
 * 初期レイアウトには並べない（batchのままだと開いても断られるだけ）
 */
function EditorWindowsDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody />;
  return <EditorWindowsPanel key={current.id} />;
}

/**
 * レシピ（L4）。Hierarchyで選んだものが対象になるので、選択を持っている側に置く。
 * **常駐のモードには依らない**（batchでも走る）
 */
function ToolAdaptersDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody />;
  return <ToolAdaptersPanel key={current.id} />;
}

/**
 * Claude（開いている Unity プロジェクトについて聞く・頼む）。会話はプロジェクトごと
 */
/** 古いレイアウトの「ファイル」パネル。Project パネルに「ダウンロード」を見る形で開く */
function DownloadsDockPanel(props: IDockviewPanelProps) {
  return <ExplorerDockPanel {...props} defaultLoc="downloads" />;
}

/** パネルの id から、そのパネルのタブ（ブラウザ）・視点（Scene）の名前を作る。1つ目のパネルは共有のもの */
function instanceKey(id: string, type: string, shared: string): string {
  return id === type ? shared : id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40);
}

function BrowserDockPanel(props: IDockviewPanelProps) {
  const visible = usePanelVisible(props.api);
  // ★パネルごとに別のページ（タブ）を開く。1つ目のパネルは main（Claude や BOOTH のカードが開くもの）
  const host = usePanelHost();
  const openUrl = typeof props.params.openUrl === "string" ? props.params.openUrl : undefined;
  return (
    <BrowserPanel
      active={visible}
      tab={instanceKey(props.api.id, "browser", "main")}
      initialUrl={openUrl}
      onInitialUrlUsed={() => props.api.updateParameters({ type: "browser", openUrl: undefined })}
      onOpenNew={(url) => host?.openBrowser(url)}
    />
  );
}

/** Claude はプロジェクトを開いていなくても使える（ブラウザで探すところから頼める） */
function AssistantDockPanel() {
  return <AssistantPanel />;
}

/**
 * Unity の窓1つ（タブの題は窓の名前）。どの窓かは params.windowId。
 * 窓が閉じられたら、タブも閉じる
 */
function UnityWindowDockPanel(props: IDockviewPanelProps) {
  const { current } = useProjectContext();
  const { api, params } = props;
  const windowId = typeof params.windowId === "number" ? params.windowId : null;
  if (!current || windowId === null) return <PlaceholderBody />;
  return (
    <EditorWindowsPanel
      key={`${current.id}:${windowId}`}
      fixedWindowId={windowId}
      onWindowGone={() => api.close()}
      onTitle={(title) => {
        if (title && api.title !== title) api.setTitle(title);
      }}
    />
  );
}

/** Inspector（Unity の本物。選んだ物に合わせ続ける） */
function UnityInspectorDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody />;
  return <UnityInspectorPanel key={current.id} />;
}

/** Preview（本家のプレビューの窓。本家が描けない物・大きい絵だけ unibridge が描く。PreviewTabPanel.tsx） */
function UnityPreviewDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody />;
  return <PreviewTabPanel key={current.id} />;
}

/** Animator・Animation・Timeline（中身を読んで自前で描く。Unity の窓では図が描かれないため） */
function AnimatorDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody />;
  return <AnimatorPanel key={current.id} />;
}
function AnimationDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody />;
  return <AnimationPanel key={current.id} />;
}
function BakeDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody />;
  return <BakePanel key={current.id} />;
}
function TextEditorDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody />;
  return <TextEditorPanel key={current.id} />;
}
function TimelineDockPanel() {
  const { current } = useProjectContext();
  if (!current) return <PlaceholderBody />;
  return <TimelinePanel key={current.id} />;
}

/**
 * Unity の決まった窓を、種類ごとのパネルとして開く（Unity の Window メニューと同じ並び）。
 * 中身は Unity の窓を映す（UnityToolWindowPanel）
 */
export const UNITY_TOOL_WINDOWS = {
  lighting: "UnityEditor.LightingWindow",
  lightingExplorer: "UnityEditor.LightingExplorerWindow",
  occlusion: "UnityEditor.OcclusionCullingWindow",
  audioMixer: "UnityEditor.AudioMixerWindow",
  profiler: "UnityEditor.ProfilerWindow",
  frameDebugger: "UnityEditor.FrameDebuggerWindow",
  physicsDebugger: "UnityEditor.PhysicsDebugWindow",
  projectSettings: "UnityEditor.ProjectSettingsWindow",
  packageManager: "UnityEditor.PackageManager.UI.PackageManagerWindow",
} as const;
type UnityToolId = keyof typeof UNITY_TOOL_WINDOWS;

function toolPanel(id: UnityToolId) {
  function ToolDockPanel() {
    const { current } = useProjectContext();
    if (!current) return <PlaceholderBody />;
    return <UnityToolWindowPanel key={current.id} windowType={UNITY_TOOL_WINDOWS[id]} />;
  }
  ToolDockPanel.displayName = `ToolDockPanel(${id})`;
  return ToolDockPanel;
}

// These panels need live Unity data or run operations in the editor. Keep their
// contents mounted so requests, selection and pending edits survive startup.
const unityDependentPanels = new Set([
  "preview", "game", "hierarchy", "inspector", "menus", "editorWindows",
  "toolAdapters", "upload", "unityWindow", "unityInspector", "unityPreview",
  "animator", "animation", "timeline", "bake", ...Object.keys(UNITY_TOOL_WINDOWS),
]);

// ★1枚が落ちても（開いたときに読む chunk が取れない等）、ほかのパネルとエディターは使えるままにする
export const panelComponents = guardPanels({
  project: ProjectDockPanel,
  files: FilesDockPanel,
  vpm: VpmDockPanel,
  git: GitDockPanel,
  preview: PreviewDockPanel,
  game: GameDockPanel,
  hierarchy: HierarchyDockPanel,
  inspector: InspectorDockPanel,
  menus: MenusDockPanel,
  editorWindows: EditorWindowsDockPanel,
  toolAdapters: ToolAdaptersDockPanel,
  upload: UploadDockPanel,
  history: HistoryDockPanel,
  library: LibraryDockPanel,
  settings: SettingsDockPanel,
  migration: MigrationDockPanel,
  logs: LogsDockPanel,
  assistant: AssistantDockPanel,
  browser: BrowserDockPanel,
  downloads: DownloadsDockPanel,
  unityWindow: UnityWindowDockPanel,
  unityInspector: UnityInspectorDockPanel,
  unityPreview: UnityPreviewDockPanel,
  animator: AnimatorDockPanel,
  animation: AnimationDockPanel,
  timeline: TimelineDockPanel,
  textEditor: TextEditorDockPanel,
  bake: BakeDockPanel,
  lighting: toolPanel("lighting"),
  lightingExplorer: toolPanel("lightingExplorer"),
  occlusion: toolPanel("occlusion"),
  audioMixer: toolPanel("audioMixer"),
  profiler: toolPanel("profiler"),
  frameDebugger: toolPanel("frameDebugger"),
  physicsDebugger: toolPanel("physicsDebugger"),
  projectSettings: toolPanel("projectSettings"),
  packageManager: toolPanel("packageManager"),
});

function withUnityStartupNotice(Inner: ComponentType<IDockviewPanelProps>, panelId: string) {
  const mixed = ["upload", "toolAdapters", "bake"].includes(panelId);
  function StartupAwarePanel(props: IDockviewPanelProps) {
    const t = useT();
    const { current } = useProjectContext();
    const [starting, setStarting] = useState(() => latestUnityStatus()?.state === "starting");
    useUnityStatusFeed((status) => setStarting(status?.state === "starting"));
    const waiting = Boolean(current && starting);
    return (
      <div className={styles.unityStartupPanel}>
        {waiting && (
          <div className={`${styles.unityStartupNotice} ${mixed ? "" : styles.unityStartupOverlay}`} role="status">
            <span className={styles.uploadStepSpinner} aria-hidden="true" />
            <span>{t("unity.startup_wait")}</span>
          </div>
        )}
        <div className={styles.unityStartupContent} inert={waiting && !mixed}>
          <Inner {...props} />
        </div>
      </div>
    );
  }
  StartupAwarePanel.displayName = `StartupAware(${Inner.displayName ?? Inner.name})`;
  return StartupAwarePanel;
}

function guardPanels<T extends Record<string, ComponentType<IDockviewPanelProps>>>(map: T): T {
  return Object.fromEntries(Object.entries(map).map(([k, C]) => [
    k, withPanelBoundary(unityDependentPanels.has(k) ? withUnityStartupNotice(C, k) : C),
  ])) as T;
}

export type PanelId = keyof typeof panelComponents;

/**
 * パネルの名前の引き方。
 *
 * **名前を `PanelSpec` に文字列で持たない。** 持つと、言語を切り替えても
 * 初期レイアウトを組んだ時の言語のまま残る。種類とキーは1対1なので引けば足りる。
 */
export function panelTitleKey(id: PanelId): MessageKey {
  return `panel.${id}` as MessageKey;
}

export type PanelSpec = {
  id: PanelId;
  /**
   * 初期レイアウトに並べるか（既定はtrue）。
   *
   * **ヘッダの「パネル」メニューには `initial` に関係なく全部出る。**
   * 設定のように「必要な時に開くもの」は false にする。常時タブを
   * 1枚占領させないため。
   */
  initial?: boolean;
  /**
   * Unity と同じ並びのどこに置くか（Unity の初期配置: 左 Hierarchy、中央 Scene、
   * 右に縦長の Inspector、下に Project と Console）。1つでも付いていれば、この並びで組む。
   * スマホ幅では中央を上に、残りを下のタブにまとめる
   */
  area?: "left" | "center" | "right" | "bottom";
  /** メニュー・「＋」に出さない（古いレイアウトを開くためだけに残す種類） */
  hidden?: boolean;
};

// ---------------------------------------------------------------------------
// アイコン
//
// タブの名前は中身に合わせて変わる（ファイルパネルは見ているディレクトリ名）ので、
// **種類はアイコンで分かるようにする。** 色は `currentColor` にしてあるので、
// テーマの切り替えにも選択中のタブにも自動で追従する。
// ---------------------------------------------------------------------------

const ICON_PATHS: Record<PanelId, React.ReactNode> = {
  // 四角を4分割（プロジェクトの一覧）
  project: (
    <>
      <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
      <path d="M8 2.5v11M2.5 8h11" />
    </>
  ),
  // フォルダ
  files: <path d="M2 12.5v-9h4l1.5 2h6.5v7z" />,
  // 箱（パッケージ）
  vpm: (
    <>
      <path d="M8 2l5.5 3v6L8 14l-5.5-3V5z" />
      <path d="M2.5 5L8 8l5.5-3M8 8v6" />
    </>
  ),
  // 枝分かれ（git）
  git: (
    <>
      <circle cx="4.5" cy="3.5" r="1.5" />
      <circle cx="4.5" cy="12.5" r="1.5" />
      <circle cx="11.5" cy="6.5" r="1.5" />
      <path d="M4.5 5v6M6 6.5h4M10 7.5c0 2-2 2.5-5.5 2.5" />
    </>
  ),
  // 画像（プレビュー）
  preview: (
    <>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M2 10.5l3.5-3 3 2.5 2.5-2 3 2.5" />
    </>
  ),
  // ゲームパッド（Game ビュー）
  game: (
    <>
      <path d="M5 5.5h6a3 3 0 0 1 3 3v.5a2.5 2.5 0 0 1-4.5 1.5L9 10H7l-.5.5A2.5 2.5 0 0 1 2 9v-.5a3 3 0 0 1 3-3z" />
      <path d="M5 7.5v2M4 8.5h2M10.5 8h.01M11.5 9h.01" />
    </>
  ),
  // 表の1行目と左の見出し列（プロパティの一覧）
  inspector: (
    <>
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <path d="M2 6h12M6.5 6v7.5" />
      <path d="M8.5 8.5h4M8.5 11h2" />
    </>
  ),
  // 入れ子のリスト（Hierarchy）
  hierarchy: (
    <>
      <path d="M2.5 3.5h11M5.5 8h8M8.5 12.5h5" />
      <path d="M3.5 3.5v9h1.5M6.5 8v4.5h1.5" />
    </>
  ),
  // 箇条書き（メニュー）。左のドットが「押せる項目が並んでいる」感じを出す
  menus: (
    <>
      <circle cx="3.5" cy="4.5" r="1" />
      <circle cx="3.5" cy="8" r="1" />
      <circle cx="3.5" cy="11.5" r="1" />
      <path d="M6.5 4.5h7M6.5 8h7M6.5 11.5h4.5" />
    </>
  ),
  // 手順書（レシピ）。番号付きの並びが「順に走る」ことを表す
  toolAdapters: (
    <>
      <path d="M4 2.5h8a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z" />
      <path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3" />
    </>
  ),
  // 枠の中に小さな枠（別のアプリの窓を映している）
  editorWindows: (
    <>
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <path d="M2 5.5h12" />
      <rect x="4.5" y="7.5" width="7" height="4" rx="0.8" />
    </>
  ),
  // Inspector（Unity の本物）: 縦に並ぶ欄
  unityInspector: (
    <>
      <rect x="2.5" y="2" width="11" height="12" rx="1.5" />
      <path d="M5 5h6M5 8h6M5 11h4" />
    </>
  ),
  // Preview: 枠の中の球
  unityPreview: (
    <>
      <rect x="2" y="2" width="12" height="12" rx="1.5" />
      <circle cx="8" cy="8" r="3.5" />
    </>
  ),
  // Animator: 2つの箱と矢印（ステートと遷移）
  animator: (
    <>
      <rect x="1.5" y="3" width="5.5" height="3.5" rx="1" />
      <rect x="9" y="9.5" width="5.5" height="3.5" rx="1" />
      <path d="M5 6.5l5.5 3M10.5 9.5l-.3-1.6M10.5 9.5l-1.6.2" />
    </>
  ),
  // Animation: 時間の線の上のキー（菱形）
  animation: (
    <>
      <path d="M2 11.5h12" />
      <path d="M4.5 6.5l1.5 1.5-1.5 1.5L3 8z M11 4.5l1.5 1.5L11 7.5 9.5 6z" />
    </>
  ),
  // ベイク: 電球
  bake: (
    <>
      <path d="M8 2a4 4 0 0 0-2.4 7.2c.5.4.9 1 .9 1.6V12h3v-1.2c0-.6.4-1.2.9-1.6A4 4 0 0 0 8 2z" />
      <path d="M6.5 14h3" />
    </>
  ),
  // テキスト: 行の並んだ紙
  textEditor: (
    <>
      <rect x="3" y="2" width="10" height="12" rx="1.5" />
      <path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3" />
    </>
  ),
  // Timeline: 段ごとの帯
  timeline: (
    <>
      <path d="M2 3.5h12" />
      <rect x="3" y="6" width="6" height="2.5" rx="0.8" />
      <rect x="6.5" y="10.5" width="6.5" height="2.5" rx="0.8" />
    </>
  ),
  // 電球（Lighting）
  lighting: (
    <>
      <path d="M8 2a4 4 0 0 1 2.5 7.1V11h-5V9.1A4 4 0 0 1 8 2z" />
      <path d="M6 13.5h4" />
    </>
  ),
  lightingExplorer: (
    <>
      <path d="M6.5 2a3 3 0 0 1 1.9 5.3V8.5H4.6V7.3A3 3 0 0 1 6.5 2z" />
      <path d="M10 10.5h4M10 13h4M5 10.5h2" />
    </>
  ),
  // 目と遮る板（Occlusion Culling）
  occlusion: (
    <>
      <path d="M1.5 8s2.5-4 6.5-4 6.5 4 6.5 4-2.5 4-6.5 4-6.5-4-6.5-4z" />
      <path d="M8 4v8" />
    </>
  ),
  // フェーダー（Audio Mixer）
  audioMixer: (
    <>
      <path d="M4 2.5v11M8 2.5v11M12 2.5v11" />
      <path d="M2.5 9h3M6.5 5h3M10.5 10.5h3" />
    </>
  ),
  // 波形（Profiler）
  profiler: <path d="M1.5 9h2.5l1.5-4 2.5 7 2-5 1 2h3.5" />,
  // 段の重なり（Frame Debugger）
  frameDebugger: (
    <>
      <rect x="2" y="2.5" width="9" height="7" rx="1" />
      <path d="M5 12.5h8.5V6" />
    </>
  ),
  // 球と矢印（Physics Debugger）
  physicsDebugger: (
    <>
      <circle cx="6" cy="9" r="3.5" />
      <path d="M9 6l4.5-3.5M13.5 2.5v2.5M13.5 2.5H11" />
    </>
  ),
  // 歯車の代わりに調整のつまみ（Project Settings）
  projectSettings: (
    <>
      <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
      <circle cx="6" cy="4.5" r="1.3" />
      <circle cx="10.5" cy="8" r="1.3" />
      <circle cx="5" cy="11.5" r="1.3" />
    </>
  ),
  // 箱と下向きの矢印（Package Manager）
  packageManager: (
    <>
      <path d="M2.5 5.5L8 3l5.5 2.5v6L8 14l-5.5-2.5z" />
      <path d="M8 6v5M6 9l2 2 2-2" />
    </>
  ),
  // 窓（Unity の窓1つ）
  unityWindow: (
    <>
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <path d="M2 5.5h12" />
    </>
  ),
  // 上向き矢印（アップロード）
  upload: (
    <>
      <path d="M8 12.5V3.5" />
      <path d="M4.5 7L8 3.5 11.5 7" />
      <path d="M2.5 13.5h11" />
    </>
  ),
  // 本の並んだ棚（ライブラリ）
  library: (
    <>
      <path d="M3 2.5v11M6 2.5v11" />
      <path d="M9 3.2l2.6-.7 2.4 10.8-2.6.7z" />
      <path d="M2 13.5h12" />
    </>
  ),
  // 時計（履歴）
  history: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 4.5V8l2.5 1.5" />
    </>
  ),
  // 端末の画面（ログ）: プロンプトの > と入力の線。★横線の並びにしていて、Inspector（縦に並ぶ欄）とほとんど
  //   同じ形で見分けられなかった（2026-11-19、本人の指摘）
  logs: (
    <>
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <path d="M4.5 6.2 6.8 8l-2.3 1.8M8.2 10.5h3.3" />
    </>
  ),
  // 吹き出し（Claude に聞く）
  assistant: (
    <>
      <path d="M2.5 4a1.5 1.5 0 0 1 1.5-1.5h8A1.5 1.5 0 0 1 13.5 4v5.5A1.5 1.5 0 0 1 12 11H7l-3 2.5V11a1.5 1.5 0 0 1-1.5-1.5z" />
      <path d="M5.5 6.5h5M5.5 8.5h3" />
    </>
  ),
  // 下向きの矢印と受け皿（ダウンロード）
  downloads: (
    <>
      <path d="M8 2.5v7M5 6.5l3 3 3-3" />
      <path d="M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2" />
    </>
  ),
  // 地球（ブラウザ）
  browser: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M2.5 8h11M8 2.5c1.8 1.6 2.6 3.4 2.6 5.5S9.8 11.9 8 13.5M8 2.5C6.2 4.1 5.4 5.9 5.4 8s.8 3.9 2.6 5.5" />
    </>
  ),
  // スライダー（設定）。歯車は線が細かすぎて16pxで潰れる
  settings: (
    <>
      <path d="M2.5 5h11M2.5 11h11" />
      <circle cx="6" cy="5" r="1.8" />
      <circle cx="10.5" cy="11" r="1.8" />
    </>
  ),
  // 往復の矢印と箱（環境移行）
  migration: (
    <>
      <path d="M3 5.5h10M10.5 3L13 5.5 10.5 8" />
      <path d="M13 10.5H3M5.5 8L3 10.5 5.5 13" />
    </>
  ),
};

/** パネルの種類を表すアイコン。タブとメニューの両方で使う */
export function PanelIcon({ type }: { type: PanelId }) {
  return (
    <svg
      className={styles.panelIcon}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICON_PATHS[type]}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// 画面ごとの初期レイアウト
// ---------------------------------------------------------------------------

/**
 * 管理画面（`/`）のパネル。ここでの操作はどれも常駐Unityを落とすので、
 * Unityを起動しない画面としてまとめてある。
 */
/**
 * タブレット/PC幅で左に縦に積んで固定するパネル。
 *
 * **モジュール定数にすること。** JSXに配列リテラルを直接書くと、
 * レンダーのたびに別物になり、`DockviewShell` の
 * 「幅が変わったら組み直す」`useCallback` が毎回作り直される。
 */
export const MANAGE_PRIMARY_PANELS: PanelId[] = ["project"];

/** Hierarchyの下にInspectorを積む（Q32） */
export const EDITOR_PRIMARY_PANELS: PanelId[] = [];

export const MANAGE_PANELS: PanelSpec[] = [
  { id: "project" },
  { id: "files" },
  { id: "vpm" },
  { id: "git" },
  // 履歴は両方の画面に置く（Unityを開かずに何をしたか振り返れるように）
  { id: "history" },
  // ブラウザ・落としたもの・Claude も両方の画面に置く（どのプロジェクトにも使うので、Unity を開く前にも触れる）
  { id: "browser" },
  // BOOTH で買った物の一覧。メニューの Window から開く
  { id: "library", initial: false },
  // 「ファイル」は Project パネルにまとめた（古いレイアウトを開くために種類だけ残す）
  { id: "downloads", initial: false, hidden: true },
  { id: "assistant" },
  // ログと設定はメニューからだけ開く。
  // **必要になるのは何かが失敗した時**なので、常時タブを1枚占領させない
  // （エラーの案内からこのパネルを開く導線が各パネルにある）
  { id: "logs", initial: false },
  { id: "settings", initial: false },
  { id: "migration", initial: false },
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
  // ★Unity と同じ初期配置・同じ名前（2026-10-06 本人の判断。スマホも同じパネルを積む）
  { id: "hierarchy", area: "left" },
  // 中央: Scene（Unity の Scene ビューの代わりのプレビュー）。Claude とアップロードも並べる
  { id: "preview", area: "center" },
  // Game ビュー（シーンのカメラから見た絵。Unity と同じく Scene の隣のタブ）
  { id: "game", area: "center" },
  { id: "assistant", area: "center" },
  // 画面の中のブラウザ（BOOTH などでログインして、落としたものをそのまま取り込む）
  { id: "browser", area: "center" },
  { id: "upload", area: "center" },
  { id: "library", initial: false },
  // 右: Unity の本物の Inspector（選んだ物に合わせる。ツール独自の画面も押せる）
  { id: "unityInspector", area: "right" },
  // 選んだ物のプレビュー。Inspector の「プレビュー」か Window から開く（Unity の切り離したプレビューと同じ）
  { id: "unityPreview", initial: false },
  // 下: Project と Console。Git と操作履歴も
  { id: "files", area: "bottom" },
  // 「ファイル」（落としたもの）は Project パネルにまとめた。古いレイアウトを開くために種類だけ残す
  { id: "downloads", initial: false, hidden: true },
  { id: "logs", area: "bottom" },
  { id: "history", area: "bottom" },
  { id: "git", area: "bottom" },
  // unibridge 独自の Inspector（文字が大きく、配列の絞り込み・まとめて保存がある）。Window から開く
  { id: "inspector", initial: false },
  // メニュー項目の一覧。上部のメニューバーが同じことをするので Window から開く
  { id: "menus", initial: false },
  { id: "editorWindows", initial: false },
  { id: "toolAdapters", initial: false },
  { id: "settings", initial: false },
  { id: "migration", initial: false },
  // Unity の Window メニューにあるもの。必要なときに「＋」から開く
  { id: "animator", initial: false },
  { id: "animation", initial: false },
  { id: "timeline", initial: false },
  { id: "textEditor", initial: false },
  { id: "bake", initial: false },
  { id: "lighting", initial: false },
  { id: "lightingExplorer", initial: false },
  { id: "occlusion", initial: false },
  { id: "audioMixer", initial: false },
  { id: "profiler", initial: false },
  { id: "frameDebugger", initial: false },
  { id: "physicsDebugger", initial: false },
  { id: "projectSettings", initial: false },
  { id: "packageManager", initial: false },
];
