/**
 * Unity の絵の欄に打ってまだ送っていない字を、保存や元に戻すより先に Unity へ届ける口。
 * ★打った字はまとめて送るので、すぐ Ctrl+S を押すと保存の要求が先に届き、「保存しました」の後で値が入っていた
 */
const flushers = new Set<() => Promise<unknown>>();

export function registerPendingInput(flush: () => Promise<unknown>): () => void {
  flushers.add(flush);
  return () => void flushers.delete(flush);
}

export async function flushPendingInput(): Promise<void> {
  await Promise.all([...flushers].map((f) => f()));
}
