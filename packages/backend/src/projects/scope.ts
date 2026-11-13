import { AsyncLocalStorage } from "node:async_hooks";

// ---------------------------------------------------------------------------
// この要求（仕事）がどのプロジェクトのものか。
//
// ★以前は backend 全体で「今のプロジェクト」が1つだけで、別のタブ・端末で別のプロジェクトを開くと
//   選び直しになり、前のプロジェクトの Unity を止めていた（見えないブラウザで別のプロジェクトを開いて、
//   本人の Unity を止めたこともある）。今は要求ごとに画面がプロジェクトを名乗り
//   （ヘッダ `X-Unibridge-Project` か、`?project=`）、その要求の中で動くもの（Unity の常駐・仕事の列・
//   Unity の結果の置き場）はそのプロジェクトのものを使う。
//
// 名乗らない要求（プロジェクト一覧の画面など）は、従来どおり最後に選ばれたプロジェクトのもの。
// ---------------------------------------------------------------------------

/** 画面がプロジェクトを名乗るヘッダ */
export const PROJECT_HEADER = "X-Unibridge-Project";

export type ProjectScope = {
  /** プロジェクトの id（projectsRoot の下のフォルダ名） */
  projectId: string;
};

const storage = new AsyncLocalStorage<ProjectScope>();

/** id として受け付ける形（フォルダ名。道筋を辿る文字は通さない） */
export function isValidProjectId(id: string): boolean {
  return /^[^/\\]+$/.test(id) && id !== "." && id !== ".." && id.length <= 200;
}

/** この要求が名乗ったプロジェクト（名乗っていなければ null） */
export function scopedProjectId(): string | null {
  return storage.getStore()?.projectId ?? null;
}

/** fn をそのプロジェクトの要求として動かす（中で始めた非同期の続き・タイマーにも引き継がれる） */
export function runInProject<T>(projectId: string, fn: () => T): T {
  return storage.run({ projectId }, fn);
}

/** プロジェクトの外（どれのものでもない）として動かす */
export function runOutsideProject<T>(fn: () => T): T {
  return storage.exit(fn);
}

/** 名乗らない要求のプロジェクト（最後に選ばれたもの）を返す関数。manager が起動時に登録する */
let fallback: () => string | null = () => null;
export function setFallbackProject(fn: () => string | null): void {
  fallback = fn;
}

/** この要求のプロジェクト。名乗っていなければ最後に選ばれたもの。どちらも無ければ null */
export function activeProjectId(): string | null {
  return scopedProjectId() ?? fallback();
}

// ---------------------------------------------------------------------------
// アップロード用の写し（projects/mirror.ts）。写しは「<id>@upload」というプロジェクトとして扱い、
// 自分の Unity・仕事の列・結果の置き場を持つ（元のプロジェクトの Unity を止めずに上げるため）
// ---------------------------------------------------------------------------

export const MIRROR_SUFFIX = "@upload";

export function isMirrorKey(key: string | null | undefined): boolean {
  return !!key && key.endsWith(MIRROR_SUFFIX);
}

export function mirrorKeyFor(projectId: string): string {
  return isMirrorKey(projectId) ? projectId : `${projectId}${MIRROR_SUFFIX}`;
}

/** 写しなら元のプロジェクトの id、そうでなければそのまま（送り先ごとの写し「<id>~<送り先>@upload」も元の id） */
export function baseProjectOf(key: string): string {
  return isMirrorKey(key) ? key.slice(0, -MIRROR_SUFFIX.length).split("~")[0] : key;
}

/**
 * 送り先ごとの写し（PC と Quest を並べてビルドするため。Unity は1つのプロジェクトを1つしか開けない）。
 * 最初の送り先は今までの写し（<id>@upload）を使い、ほかは「<id>~<送り先>@upload」
 */
export function platformMirrorKey(projectId: string, buildTarget: string): string {
  return `${baseProjectOf(projectId)}~${buildTarget}${MIRROR_SUFFIX}`;
}

/** 写しの置き場のフォルダ名（<id> か <id>~<送り先>） */
export function mirrorFolderOf(key: string): string {
  return isMirrorKey(key) ? key.slice(0, -MIRROR_SUFFIX.length) : key;
}
