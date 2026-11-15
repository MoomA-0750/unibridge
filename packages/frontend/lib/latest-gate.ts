// ---------------------------------------------------------------------------
// 「いちばん新しい問い合わせの返事だけを使う」ための番号札。
// 部品の中で `const [gate] = useState(latestGate)` として持つ。useRef の .current を
// 描画中に呼ばれうる関数（メニューの項目を作る関数から呼ぶ読み込みなど）の中で書き換えると、
// React Compiler の検査（react-hooks/refs）に止められるので、番号は閉じ込めて関数で触る
// ---------------------------------------------------------------------------

export type LatestGate = {
  /** 新しい問い合わせの番号を取る（前の番号は古くなる） */
  next: () => number;
  /** その番号がいちばん新しいか */
  isLatest: (seq: number) => boolean;
};

export function latestGate(): LatestGate {
  let n = 0;
  return {
    next: () => ++n,
    isLatest: (seq) => seq === n,
  };
}
