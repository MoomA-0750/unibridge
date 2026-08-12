// ---------------------------------------------------------------------------
// Shift+クリックの範囲選択（Q24）。
//
// Gitパネルの変更ファイル一覧と、パッケージ「追加」の一覧の2か所で使う。
// 計算だけをここに出して、どちらでも同じ挙動になるようにしている。
// ---------------------------------------------------------------------------

// Shiftが押されていたかは **`onClick` で覚えて `onChange` で読む**。
//
// 最初 `onChange` の `nativeEvent` から読もうとしたが、**実ブラウザで測ったら
// 効かなかった**。React 19 がチェックボックスの `onChange` を作っているのは
// native の `input` イベントで、これは `Event` なので `shiftKey` を持たない:
//
//   click  shiftKey=true  PointerEvent
//   input  shiftKey=null  Event      ← React の onChange はこれ
//   change shiftKey=null  Event
//
// `click` は仕様上 `input`/`change` より先に完了する（チェック状態の反転は
// clickのdispatchより前）ので、`onClick` で覚えた値を `onChange` で読める。
// キーボード（Space）でもclickは飛ぶので、そちらは Shift無しとして扱われる。

/**
 * アンカー（最後に押した行）から今押した行までを、押した行と同じ状態にする。
 *
 * @param prev    今の選択
 * @param keys    **今表示されていて、かつ選べる行**のキーを表示順に並べたもの。
 *                選べない行を渡さなければ、範囲がその行を飛び越えるだけで済む
 * @param anchor  最後に押した行。無い／一覧から消えている時は1行だけ切り替える
 * @param clicked 今押した行
 * @param checked 押した結果その行がどうなったか（true=選択）
 */
export function applyRangeSelection(
  prev: ReadonlySet<string>,
  keys: readonly string[],
  anchor: string | null,
  clicked: string,
  checked: boolean,
): Set<string> {
  const to = keys.indexOf(clicked);
  const from = anchor === null ? -1 : keys.indexOf(anchor);

  // 読み直しでアンカーの行が消えていることがある。その時は範囲にしない
  // （どこからどこまでか決められないのに、勝手に広い範囲を選ばない）
  const range =
    from < 0 || to < 0
      ? [clicked]
      : keys.slice(Math.min(from, to), Math.max(from, to) + 1);

  const next = new Set(prev);
  for (const key of range) {
    if (checked) next.add(key);
    else next.delete(key);
  }
  return next;
}
