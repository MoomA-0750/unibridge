import type { ComponentDetail } from "./types";

// ---------------------------------------------------------------------------
// Inspector のコンポーネントのうち、Unity の描画を待たずに自前で描くもの
//
// ★Unity の描画は、届くまで（選び直し・書き換え・広げ縮め）古いまま出る。自前で描けば
//   Transform と同じく手に付いて動く。描けるのは2通り:
//   1. 既定の並び（エディターが GenericInspector）で、どの欄も自前の部品で描ける型。
//      Unity が判定して `ownable` を立てる（PropertyDrawer や Header などの飾りがあれば描かない）
//   2. 型ごとに描き方を用意したもの（`OWN_COMPONENT_TYPE_IDS`）。独自のエディターを持つ型でも、
//      Unity と同じ並びを自前で組めば描ける。ここに足していけば自前で描く範囲が広がる
// 見出し（折り畳み・有効のチェック・⋮）は Unity の描画のまま押す
// ---------------------------------------------------------------------------

/**
 * 型ごとに描き方を用意したもの（typeId）。上の部分だけを取るときも中身を入れてもらう。
 * 描き方は `app/components/OwnComponentBody.tsx` の `TYPE_DRAWERS`
 */
export const OWN_COMPONENT_TYPE_IDS: string[] = [];

/** 自前で描けるか */
export function canDrawOwn(c: ComponentDetail): boolean {
  if (c.propertiesOmitted) return false;
  return !!c.ownable || OWN_COMPONENT_TYPE_IDS.includes(c.typeId ?? "");
}
