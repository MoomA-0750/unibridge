/**
 * パネルをまたいで「もう一度読み直せ」と伝えるための合図。
 *
 * 設定パネルでリポジトリを足すと、VPMパネルの「未照合◯件」はその場で嘘になる。
 * どちらもdockviewの別のパネルで、開いているとも限らないので、
 * contextで状態を共有するのではなく**起きたことだけを流す**。
 *
 * 実際に困った場面: 未照合7件 → 設定でリポジトリを5つ登録 → backendは0件を
 * 返すのに、マウント時に読んだきりのVPMパネルは7件のままだった。
 */

export const REGISTRIES_CHANGED = "unibridge:registries-changed";

/** リポジトリの登録・解除が終わったことを知らせる */
export function notifyRegistriesChanged(): void {
  window.dispatchEvent(new CustomEvent(REGISTRIES_CHANGED));
}

/** 知らせを受け取る。戻り値を呼ぶと解除する（effectのcleanupにそのまま返せる） */
export function onRegistriesChanged(handler: () => void): () => void {
  window.addEventListener(REGISTRIES_CHANGED, handler);
  return () => window.removeEventListener(REGISTRIES_CHANGED, handler);
}

/**
 * パッケージの増減。
 *
 * **VPMパネルは何枚でも開ける**うえ、同じパネルの中でも
 * 「インストール済み」と「追加」は別々に読み込んでいる。
 * 片方で入れたら、もう片方は自分が読み直すまで古い（リポジトリの時と同じ形）。
 */
export const PACKAGES_CHANGED = "unibridge:packages-changed";

/** インストール・削除・更新が終わったことを知らせる */
export function notifyPackagesChanged(): void {
  window.dispatchEvent(new CustomEvent(PACKAGES_CHANGED));
}

export function onPackagesChanged(handler: () => void): () => void {
  window.addEventListener(PACKAGES_CHANGED, handler);
  return () => window.removeEventListener(PACKAGES_CHANGED, handler);
}

/**
 * プロジェクトそのものの性質が変わった。
 *
 * 実際に困った場面: Gitパネルから `git init` したのに、プロジェクトパネルの
 * カードは「git無し」の印を出したままだった（一覧はマウント時に読んだきり）。
 */
export const PROJECTS_CHANGED = "unibridge:projects-changed";

export function notifyProjectsChanged(): void {
  window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED));
}

export function onProjectsChanged(handler: () => void): () => void {
  window.addEventListener(PROJECTS_CHANGED, handler);
  return () => window.removeEventListener(PROJECTS_CHANGED, handler);
}

/**
 * プレビューの視点操作の操作系が変わった（`lib/previewControls.ts`）。
 *
 * 設定パネルで切り替えても、**プレビューパネルは別のパネル**なので
 * localStorageを読み直す機会がない。テーマと違って `<html>` の属性ではなく
 * パネルの中の振る舞いなので、合図で伝える。
 */
export const PREVIEW_CONTROLS_CHANGED = "unibridge:preview-controls-changed";

export function notifyPreviewControlsChanged(): void {
  window.dispatchEvent(new CustomEvent(PREVIEW_CONTROLS_CHANGED));
}

export function onPreviewControlsChanged(handler: () => void): () => void {
  window.addEventListener(PREVIEW_CONTROLS_CHANGED, handler);
  return () => window.removeEventListener(PREVIEW_CONTROLS_CHANGED, handler);
}

/**
 * 選んだ物を Unity の Inspector で開いてほしい（Inspector パネル → Unity windows パネル）。
 *
 * ツールが独自に描く部品（「起動」ボタンだけの部品など）は、unibridge の Inspector では
 * 見出ししか出せない。そこから Unity の Inspector へ案内する。
 * **Unity windows パネルがまだ開いていないこともある**ので、合図だけでなく頼みを預けておき、
 * 開いたパネルが受け取る
 */
export const UNITY_INSPECTOR_REQUESTED = "unibridge:unity-inspector-requested";

export type UnityInspectorRequest = { targetId: string; name: string };

let pendingUnityInspector: UnityInspectorRequest | null = null;

export function requestUnityInspector(req: UnityInspectorRequest): void {
  pendingUnityInspector = req;
  window.dispatchEvent(new CustomEvent(UNITY_INSPECTOR_REQUESTED));
}

/** 預かっている頼みを受け取る（受け取ったら消える） */
export function takeUnityInspectorRequest(): UnityInspectorRequest | null {
  const req = pendingUnityInspector;
  pendingUnityInspector = null;
  return req;
}

export function onUnityInspectorRequested(handler: () => void): () => void {
  window.addEventListener(UNITY_INSPECTOR_REQUESTED, handler);
  return () => window.removeEventListener(UNITY_INSPECTOR_REQUESTED, handler);
}

/**
 * Unity の窓を直接操作した（Unity windows パネル）。シーンの中身が変わったかもしれない。
 *
 * ★窓で名前を変えても、Hierarchy と Inspector は前の名前を出したままだった
 *   （「FaceEmo」と「FaceEmoR」が同時に出た）。受け取った側が少し待ってから取り直す
 */
export const UNITY_CONTENT_CHANGED = "unibridge:unity-content-changed";

/**
 * `source` は合図を出した側。**自分で読み直し済みの側は、自分の合図で読み直さない**
 * （Hierarchy は名前の変更・有効/無効・元に戻すのあと自分で読み直してから合図していたので、
 * 2秒後に同じ読み直しをもう一度、Unity の仕事の列に積んでいた）
 */
export function notifyUnityContentChanged(source?: "hierarchy"): void {
  window.dispatchEvent(new CustomEvent(UNITY_CONTENT_CHANGED, { detail: { source } }));
}

export function onUnityContentChanged(handler: (source?: "hierarchy") => void): () => void {
  const listener = (e: Event) => handler((e as CustomEvent<{ source?: "hierarchy" }>).detail?.source);
  window.addEventListener(UNITY_CONTENT_CHANGED, listener);
  return () => window.removeEventListener(UNITY_CONTENT_CHANGED, listener);
}

/**
 * Unity の窓の中身が、そのタブの外から変わった（Inspector の対象を合わせ直した等）。
 * その窓のタブが撮り直す
 */
export const UNITY_WINDOW_CHANGED = "unibridge:unity-window-changed";

/**
 * `retarget` は、窓の対象そのものを差し替えた（Inspector で別の物を選んだ）とき。
 * 中身が変わっただけのときと分ける（選ぶ窓を出している間は、差し替えたときだけ閉じて戻る）
 */
export function notifyUnityWindowChanged(windowId: number, opts?: { retarget?: boolean }): void {
  window.dispatchEvent(
    new CustomEvent(UNITY_WINDOW_CHANGED, { detail: { windowId, retarget: !!opts?.retarget } }),
  );
}

export function onUnityWindowChanged(
  handler: (windowId: number, opts: { retarget: boolean }) => void,
): () => void {
  const listener = (e: Event) => {
    const d = (e as CustomEvent<{ windowId: number; retarget: boolean }>).detail;
    handler(d.windowId, { retarget: d.retarget });
  };
  window.addEventListener(UNITY_WINDOW_CHANGED, listener);
  return () => window.removeEventListener(UNITY_WINDOW_CHANGED, listener);
}

/**
 * Unity が物を指し示した（物を入れる欄の真ん中を押した。Unity の PingObject）。
 * アセットなら Project が、シーンの物なら Hierarchy が、その場所へ移って光らせる
 */
export const UNITY_PING = "unibridge:unity-ping";

export type UnityPing = { assetPath?: string; sceneId?: string };

export function notifyUnityPing(ping: UnityPing): void {
  window.dispatchEvent(new CustomEvent<UnityPing>(UNITY_PING, { detail: ping }));
}

export function onUnityPing(handler: (ping: UnityPing) => void): () => void {
  const fn = (e: Event) => handler((e as CustomEvent<UnityPing>).detail);
  window.addEventListener(UNITY_PING, fn);
  return () => window.removeEventListener(UNITY_PING, fn);
}

/**
 * Claude パネルの入力欄に頼みの下書きを入れてほしい（コンソールの「AI で直す」など）。
 * 送るのは本人（下書きを入れて入力欄に移るだけ）。Claude パネルがまだ開いていないこともあるので預けておく
 */
export const ASSISTANT_DRAFT_REQUESTED = "unibridge:assistant-draft-requested";

let pendingAssistantDraft: string | null = null;

export function requestAssistantDraft(text: string): void {
  pendingAssistantDraft = text;
  window.dispatchEvent(new CustomEvent(ASSISTANT_DRAFT_REQUESTED));
}

/** 預かっている下書きを受け取る（受け取ったら消える） */
export function takeAssistantDraft(): string | null {
  const t = pendingAssistantDraft;
  pendingAssistantDraft = null;
  return t;
}

export function onAssistantDraftRequested(handler: () => void): () => void {
  window.addEventListener(ASSISTANT_DRAFT_REQUESTED, handler);
  return () => window.removeEventListener(ASSISTANT_DRAFT_REQUESTED, handler);
}

/** 移行パネルの開くタブを指定する（設定画面やプロジェクト一覧から誘導するとき） */
export type MigrationTab = "safety" | "export" | "import";
export const MIGRATION_TAB_REQUESTED = "unibridge:migration-tab-requested";

let pendingMigrationTab: MigrationTab | null = null;

export function requestMigrationTab(tab: MigrationTab): void {
  pendingMigrationTab = tab;
  window.dispatchEvent(new CustomEvent(MIGRATION_TAB_REQUESTED));
}

export function takeMigrationTabRequest(): MigrationTab | null {
  const tab = pendingMigrationTab;
  pendingMigrationTab = null;
  return tab;
}

export function onMigrationTabRequested(handler: () => void): () => void {
  window.addEventListener(MIGRATION_TAB_REQUESTED, handler);
  return () => window.removeEventListener(MIGRATION_TAB_REQUESTED, handler);
}

/** 設定パネルの開く大項目を指定する（移行後のチェックリストから該当グループへ誘導するとき） */
export type SettingsGroupTarget = "appearance" | "view" | "notify" | "accounts" | "packages" | "browser" | "unity" | "migration";
export const SETTINGS_GROUP_REQUESTED = "unibridge:settings-group-requested";

let pendingSettingsGroup: SettingsGroupTarget | null = null;

export function requestSettingsGroup(group: SettingsGroupTarget): void {
  pendingSettingsGroup = group;
  window.dispatchEvent(new CustomEvent(SETTINGS_GROUP_REQUESTED));
}

export function takeSettingsGroupRequest(): SettingsGroupTarget | null {
  const g = pendingSettingsGroup;
  pendingSettingsGroup = null;
  return g;
}

export function onSettingsGroupRequested(handler: () => void): () => void {
  window.addEventListener(SETTINGS_GROUP_REQUESTED, handler);
  return () => window.removeEventListener(SETTINGS_GROUP_REQUESTED, handler);
}
