// ---------------------------------------------------------------------------
// 立てておける Unity の数を超えたので閉じたプロジェクト（unity/daemon-limit.ts が閉じる）。
//
// 閉じたプロジェクトは、その画面で「もう一度開く」と言われるまで常駐を起こさない。
// ★開いたままのタブのパネルが次に問い合わせた時点で起き直し、上限をまた超えて、別のタブの
//   Unity を閉じる玉突きになった（2026-11-18、tofu で確かめた）。
// daemon.ts（起こす側）と daemon-limit.ts（閉じる側）の両方から使うので、別に置く（循環を避ける）
// ---------------------------------------------------------------------------

/** プロジェクト → 閉じた時刻 */
const parked = new Map<string, number>();

export function park(key: string, at = Date.now()): void {
  parked.set(key, at);
}

export function unpark(key: string): void {
  parked.delete(key);
}

/** 閉じた時刻（閉じていなければ undefined） */
export function parkedAt(key: string): number | undefined {
  return parked.get(key);
}
