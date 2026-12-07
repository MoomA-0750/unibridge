/** Unity の窓の操作の記録を残す件数（控えが無いので、上限とは別に数える） */
export const MAX_INPUT_ENTRIES = 50;

/**
 * 残す記録と消す記録に分ける（古い順のまま）。max が 0 以下なら全部残す。
 * ★窓を1回押すたびに記録が増えるので、同じ上限で数えると戻せる控えが押し出される（2026-12-07）
 */
export function splitByRetention<T extends { job: string }>(entries: T[], max: number): { kept: T[]; removed: T[] } {
  if (max <= 0) return { kept: entries, removed: [] };
  let inputs = 0;
  let others = 0;
  const keep = new Set<T>();
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.job === "editor-window-input" ? ++inputs <= Math.min(max, MAX_INPUT_ENTRIES) : ++others <= max) keep.add(e);
  }
  return { kept: entries.filter((e) => keep.has(e)), removed: entries.filter((e) => !keep.has(e)) };
}
