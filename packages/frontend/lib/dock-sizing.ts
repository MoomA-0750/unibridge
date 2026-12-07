// dockview は、枠を分ける・閉じるたびに、同じ並びの枠を全部同じ幅（高さ）に割り直す。
// 右の方で分けただけで左の Hierarchy が広がり、閉じても戻らなかった（2026-12-08）。
// Unity と同じく、分けるときは隣の枠の中だけで分け、閉じた分は隣が引き取る。
// 割り直しを選ぶ口が dockview に無いので、並びの部品（Splitview）の2つの動きを差し替える。
import { Splitview } from "dockview-react";

type Sizing = number | { type: string; index?: number } | undefined;
type Proto = {
  addView: (view: unknown, size?: Sizing, index?: number, skipLayout?: boolean) => void;
  removeView: (index: number, sizing?: Sizing, skipLayout?: boolean) => unknown;
  resizeView: (index: number, size: number) => void;
  getViewSize: (index: number) => number;
  length: number;
};

const isDistribute = (s: Sizing) => s === undefined || (typeof s === "object" && s.type === "distribute");

/** `index` の位置の前後の枠のうち、大きい方 */
function largerNeighbor(view: Proto, index: number): number {
  const before = index - 1;
  if (before < 0) return 0;
  if (index >= view.length) return before;
  return view.getViewSize(before) >= view.getViewSize(index) ? before : index;
}

const proto = Splitview.prototype as unknown as Proto & { __neighborSizing?: boolean };
if (!proto.__neighborSizing) {
  proto.__neighborSizing = true;
  const add = proto.addView;
  const remove = proto.removeView;
  proto.addView = function (this: Proto, view, size, index = this.length, skipLayout) {
    const sizing = isDistribute(size) && this.length > 0 ? { type: "split", index: largerNeighbor(this, index) } : size;
    add.call(this, view, sizing, index, skipLayout);
  };
  proto.removeView = function (this: Proto, index, sizing, skipLayout) {
    if (!(typeof sizing === "object" && sizing.type === "distribute") || this.length < 2) {
      return remove.call(this, index, sizing, skipLayout);
    }
    const freed = this.getViewSize(index);
    // 取り除いたあとの並びでの隣
    const others = Array.from({ length: this.length }, (_, i) => this.getViewSize(i));
    others.splice(index, 1);
    const to = index === 0 ? 0 : index >= others.length || others[index - 1] >= others[index] ? index - 1 : index;
    const removed = remove.call(this, index, undefined, skipLayout);
    if (!skipLayout) this.resizeView(to, others[to] + freed);
    return removed;
  };
}
