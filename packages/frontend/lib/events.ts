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
