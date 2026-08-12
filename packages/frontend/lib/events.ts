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
