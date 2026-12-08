// ---------------------------------------------------------------------------
// 常駐 Unity の順番待ち。★順番を待っている間にダイアログ（モーダル）が開くと、先頭の要求は答えが
//   出るまで終わらず、後ろの要求は HTTP の接続を持ったまま返らなかった。ブラウザは同じ相手に6本
//   までしか張らないので、状態の問い合わせが出られず、画面にダイアログの帯も小窓も出ないことがあった
//   （「受けた時にモーダルか」しか見ていなかった。2026-12-09）。
//   待っている間も見張り、開いたら列を抜けて onModal を行う（通せる処理は実行、画面の読み取りは断る）
// ---------------------------------------------------------------------------

export function enqueueWithModal<T>(
  chain: Promise<unknown>,
  task: () => Promise<T>,
  modal?: { inModal: () => Promise<boolean>; onModal: () => Promise<T>; intervalMs?: number },
): { done: Promise<T>; chain: Promise<unknown> } {
  let started = false;
  let left = false;
  const turn = chain.then(async () => {
    if (left) return undefined as T;
    started = true;
    return await task();
  });
  // 失敗しても後ろの要求が道連れにならないようにする
  const next = turn.catch(() => {});
  if (!modal) return { done: turn, chain: next };
  const done = new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const watch = async () => {
      if (settled || started) return;
      const open = await modal.inModal().catch(() => false);
      if (settled || started) return;
      if (!open) {
        timer = setTimeout(() => void watch(), modal.intervalMs ?? 500);
        return;
      }
      left = true;
      modal.onModal().then(resolve, reject);
    };
    turn.then(
      (v) => {
        settled = true;
        clearTimeout(timer);
        if (!left) resolve(v);
      },
      (e) => {
        settled = true;
        clearTimeout(timer);
        if (!left) reject(e);
      },
    );
    timer = setTimeout(() => void watch(), modal.intervalMs ?? 500);
  });
  return { done, chain: next };
}
