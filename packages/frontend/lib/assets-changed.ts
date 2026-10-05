/**
 * プロジェクトの Assets が変わった（取り込み・複製）ことを画面全体に知らせる。
 * 一覧（シーン・プレハブ）を持っているパネルが聞いて取り直す
 */
export const ASSETS_CHANGED_EVENT = "unibridge:assets-changed";

export function notifyAssetsChanged(): void {
  window.dispatchEvent(new Event(ASSETS_CHANGED_EVENT));
}
