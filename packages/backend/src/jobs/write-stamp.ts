// ---------------------------------------------------------------------------
// プロジェクトごとの「最後に Unity で書き換えた時刻」。
// ★Claude の道具（assistant/unibridge-mcp.mjs）は Hierarchy を 20 秒控える。Claude 自身の書き換えでは
//   控えを捨てていたが、画面（Inspector・Hierarchy の操作・メニュー）で書き換えた分は知らず、最大 20 秒
//   古い木で道筋を引いていた。控えを使う前にこの時刻を見て、控えより新しければ読み直す
// ---------------------------------------------------------------------------

import { isMirrorKey } from "../projects/scope.js";

const stamps = new Map<string, number>();

/** 書き換える仕事が終わった（失敗も含む。途中まで書いたかもしれない） */
export function markProjectWritten(projectKey: string): void {
  // 写しの Unity（アップロード）は元のシーンを書き換えない
  if (!projectKey || isMirrorKey(projectKey)) return;
  stamps.set(projectKey, Date.now());
}

export function projectWrittenAt(projectKey: string | null): number {
  return projectKey ? (stamps.get(projectKey) ?? 0) : 0;
}
