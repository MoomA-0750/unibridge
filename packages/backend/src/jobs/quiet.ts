import type { AnyJobData } from "./types.js";

/**
 * 人が頼んだのではなく、画面が自分で読みに行く短い仕事。走っている間は出すが、
 * 数には入れず、終わったものの一覧にも出さない（並び替えのたびに何十件も並ぶ）
 */
export const QUIET_JOBS = new Set([
  "hierarchy-dump",
  "inspector-dump",
  "menu-items",
  "component-types",
  "editor-window-input",
  "list-scenes",
  "asset-refresh",
  "upload-list-avatars",
  // Scene の自動の撮影（開いたとき・変えたあと）
  "screenshot",
]);

/** 画面が自分で頼む仕事か（元に戻すの「次に戻す操作の名前」を聞くだけのものも含む） */
export function isQuietJob(data: AnyJobData): boolean {
  if (QUIET_JOBS.has(data.name)) return true;
  return data.name === "undo-op" && (data as { action?: string }).action === "state";
}

/**
 * 読むだけの仕事（Unity にもファイルにも何も書かない）。途中で止まってもやり直してよく、
 * 同じ中身のものが待っていれば相乗りしてよい。Unity の窓への入力は画面が頼む仕事だが、
 * 押した・打ったをもう一度送ることになるので入れない
 */
const READ_ONLY_JOBS = new Set([
  "hierarchy-dump",
  "inspector-dump",
  "menu-items",
  "component-types",
  "list-scenes",
  "upload-list-avatars",
  "screenshot",
]);

export function isReadOnlyJob(data: AnyJobData): boolean {
  if (READ_ONLY_JOBS.has(data.name)) return true;
  return data.name === "undo-op" && (data as { action?: string }).action === "state";
}
