// ---------------------------------------------------------------------------
// Animation パネルの録画モード（Unity の Animation の窓の赤い丸）。
//
// 録画している間は、Inspector・Scene のギズモ・Properties パネルの値の書き込み（apply-edit）を
// シーンに書かず、このクリップの今の時刻のキーにする（Unity 側が変える。UnibridgeAnimationScrub.cs）。
// どの部品から書いても同じになるよう、書き込みの関数（lib/api.ts の submitApplyEditJob）がここを読む
// ---------------------------------------------------------------------------

export type AnimRecording = { clipPath: string; rootId: string; time: number };

let current: AnimRecording | null = null;
const listeners = new Set<(r: AnimRecording | null) => void>();

export function getAnimRecording(): AnimRecording | null {
  return current;
}

export function setAnimRecording(r: AnimRecording | null): void {
  current = r;
  for (const l of listeners) l(r);
}

export function onAnimRecordingChanged(l: (r: AnimRecording | null) => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
