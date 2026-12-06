// ---------------------------------------------------------------------------
// プロジェクトごとの「最後に Unity で書き換えた時刻」。
// ★Claude の道具（assistant/unibridge-mcp.mjs）は Hierarchy を 20 秒控える。Claude 自身の書き換えでは
//   控えを捨てていたが、画面（Inspector・Hierarchy の操作・メニュー）で書き換えた分は知らず、最大 20 秒
//   古い木で道筋を引いていた。控えを使う前にこの時刻を見て、控えより新しければ読み直す
// ---------------------------------------------------------------------------

import { isMirrorKey } from "../projects/scope.js";

const stamps = new Map<string, number>();
const listeners = new Set<(projectKey: string) => void>();

/**
 * 書き換える仕事が終わったら呼ぶ。★Scene の配信は視点か値が変わらないと描き直さないので、
 *   Inspector で数値を変えても、Scene を動かすまで前の絵のままだった（2026-12-06、本人の報告）
 */
export function onProjectWritten(fn: (projectKey: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** 書き換える仕事が終わった（失敗も含む。途中まで書いたかもしれない） */
export function markProjectWritten(projectKey: string): void {
  // 写しの Unity（アップロード）は元のシーンを書き換えない
  if (!projectKey || isMirrorKey(projectKey)) return;
  stamps.set(projectKey, Date.now());
  for (const fn of listeners) {
    try {
      fn(projectKey);
    } catch {
      // 知らせる先の失敗で仕事の後始末を止めない
    }
  }
}

export function projectWrittenAt(projectKey: string | null): number {
  return projectKey ? (stamps.get(projectKey) ?? 0) : 0;
}
