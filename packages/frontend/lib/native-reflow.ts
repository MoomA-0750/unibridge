import type { EditorWindowElement } from "@unibridge/shared";

// ---------------------------------------------------------------------------
// Unity の窓を、幅を変えた瞬間に**手元で**並べ直す（Unity の組み直しが届くまでのつなぎ）
//
// ★タブを広げ縮めしても、Unity に組み直させた絵が届くまで（手を離して 0.3〜0.5 秒）
//   古い幅のまま出ていて、広げた側は空白、縮めた側は右が切れていた。こちらで描いている
//   Transform のように手に付いて伸び縮みさせたい（本人の要望）。
//
// 並べ方は IMGUI の決まりを真似る（tofu の Inspector を幅 300〜700 で撮った正解と比べて決めた）:
//   - ラベルと欄の行: 欄の始まり S は中身の幅 C で決まる（Inspector は max(0.45C-20, 140)、
//     ほかの窓はラベルの幅が 150 で固定なので動かない）。ラベルは左端のまま、欄は S から右端まで
//   - 右端の小さな部品（⋮・◉・歯車）は右端からの距離を保つ
//   - 右端まで伸びる部品は右端だけ動く。横に並んで右端まで埋める部品（Tag と Layer など）は比で分ける
//   - 真ん中に置かれた部品（Add Component）は真ん中のまま
// 行の折り返し（幅 330 を境に Vector3 が次の行へ回る等）は真似できない。届いた本物で直る
// ---------------------------------------------------------------------------

export type Box = { x: number; w: number };

/** 欄の右端と中身の右端の間（Unity の欄は中身の右端から 4 点内側で終わる） */
const RIGHT_PAD = 4;
/** これより細い文字の無い部品は、大きさを変えずに動かすだけ（アイコン・チェックボックス・◉） */
const FIXED_W = 20;

function isFixed(e: EditorWindowElement): boolean {
  return e.w <= FIXED_W && !e.text;
}

/** Inspector の欄の始まり（EditorGUIUtility.labelWidth = max(幅×0.45−40, 120) に字下げ 18 と隙間 2） */
function inspectorFieldStart(content: number): number {
  return Math.max(content * 0.45 - 20, 140);
}

/**
 * 幅 `toWidth`（点）の窓での置き場所を、`fromWidth` で撮った部品から見積もる。
 * 返すのは横の位置と幅だけ（縦は変えない）。部品の並びと数は変えない
 */
export function reflowElements(
  elements: EditorWindowElement[],
  fromWidth: number,
  toWidth: number,
  windowType: string,
): Box[] {
  const dW = toWidth - fromWidth;
  if (Math.abs(dW) < 0.5 || elements.length === 0) return elements.map((e) => ({ x: e.x, w: e.w }));

  // 中身の右端（縦のスクロールバーの分だけ窓より狭い）。窓いっぱいの部品の右端で測る
  const contentRight = Math.max(...elements.filter((e) => e.x <= 1).map((e) => e.x + e.w), 0) || fromWidth;
  const right = contentRight - RIGHT_PAD;
  const inspector = /InspectorWindow$/.test(windowType);
  const sFrom = inspector ? inspectorFieldStart(contentRight) : labelSplit(elements);
  const sTo = inspector ? inspectorFieldStart(contentRight + dW) : sFrom;

  /** 欄の帯 [sFrom, right] → [sTo, right+dW] */
  const field = (x: number) => {
    const a = sFrom ?? 0;
    const b = sTo ?? 0;
    return b + ((x - a) * (right + dW - b)) / Math.max(1, right - a);
  };
  const near = (a: number, b: number, tol = 2) => Math.abs(a - b) <= tol;

  const out: Box[] = elements.map((e) => ({ x: e.x, w: e.w }));
  for (const row of rowsOf(elements)) {
    const items = row.map((i) => elements[i]);
    const labelRow =
      sFrom !== null &&
      // ラベルの右端が欄の始まりに届くか、その手前に小さなボタンを挟む（Scale の鎖）
      items.some((e) => e.via === "prefix" && e.x < sFrom && e.x + e.w + 1 >= sFrom - 30 && e.x + e.w <= sFrom + 2) &&
      items.some((e) => near(e.x, sFrom, 2));
    // 右端に寄せた部品（見出しの Static とそのチェックボックスなど）。右端からの距離を保つ
    const anchoredRight = (e: EditorWindowElement) =>
      !labelRow && e.x > contentRight - 80 && e.x + e.w > contentRight - 40;
    // 横に並んで右端まで埋める行（Tag/Layer、Overrides/Select/Open）。比で分ける。
    // 行の左端のラベル（Tag）は大きさが決まっているので、その右から分ける
    const wide = items
      .filter((e) => !isFixed(e) && e.x > 1 && !anchoredRight(e))
      .sort((a, b) => a.x - b.x);
    const lead = wide.length >= 3 && wide[0].via === "prefix" ? wide[0] : null;
    const shared = lead ? wide.slice(1) : wide;
    const tiles = shared.length >= 2 && shared.some((e) => near(e.x + e.w, right, 3));
    const tileLeft = shared.length ? shared[0].x : 0;
    const tile = (x: number) => tileLeft + ((x - tileLeft) * (right + dW - tileLeft)) / Math.max(1, right - tileLeft);

    for (const i of row) {
      const e = elements[i];
      const l = e.x;
      const r = e.x + e.w;
      // 右端に寄せた部品は右端からの距離を保つ
      if ((isFixed(e) && r > contentRight - 50) || anchoredRight(e)) {
        out[i] = { x: l + dW, w: e.w };
        continue;
      }
      if (labelRow && sFrom !== null) {
        if (r <= sFrom + 1) {
          // ラベルの列: 左端はそのまま。欄の始まりの近くで終わるラベルは一緒に伸び、
          // その間の小さなボタン（Scale の鎖）は一緒に動く
          const dS = (sTo ?? sFrom) - sFrom;
          if (r < sFrom - 30) out[i] = { x: l, w: e.w };
          else out[i] = isFixed(e) ? { x: l + dS, w: e.w } : { x: l, w: e.w + dS };
        } else if (isFixed(e)) {
          out[i] = { x: field(l), w: e.w };
        } else {
          const nl = l >= sFrom - 1 ? field(l) : l;
          out[i] = { x: nl, w: Math.max(1, field(r) - nl) };
        }
        continue;
      }
      // 欄の帯にある部品（ラベルが別の行・字下げされた Vector3 など）は欄の帯に沿って動く
      if (sFrom !== null && l >= sFrom - 1 && e.w < contentRight - 10) {
        out[i] = isFixed(e) ? { x: field(l), w: e.w } : { x: field(l), w: Math.max(1, field(r) - field(l)) };
        continue;
      }
      if (tiles && e !== lead && !isFixed(e) && e.x > 1) {
        out[i] = { x: tile(l), w: Math.max(1, tile(r) - tile(l)) };
        continue;
      }
      if (isFixed(e)) continue;
      // ラベルの列の幅で終わる部品（折り畳みの見出し）は、ラベルの列と一緒に伸びる
      if (sFrom !== null && sTo !== null && l < sFrom && Math.abs(r - sFrom) <= 20) {
        out[i] = { x: l, w: Math.max(1, e.w + (sTo - sFrom)) };
        continue;
      }
      // 真ん中に置かれた幅の決まった部品（Add Component）は真ん中のまま。
      // 左右の空きが同じでも広い部品（マテリアルの名前）は、両脇を残して伸びる
      if (l > 8 && near(l, contentRight - r, 3) && e.w < contentRight * 0.6) {
        out[i] = { x: l + dW / 2, w: e.w };
        continue;
      }
      // 右端まで、または右端の小さな部品の手前まで伸びる部品は、右端だけ動く
      if (r > contentRight - 100) out[i] = { x: l, w: Math.max(1, e.w + dW) };
    }
  }
  return out;
}

/** 同じ行の部品をまとめる（縦の中心が近いもの）。背景の大きな枠は1つずつ */
function rowsOf(elements: EditorWindowElement[]): number[][] {
  const rows = new Map<number, number[]>();
  elements.forEach((e, i) => {
    const key = e.h > 24 ? -1 - i : Math.round((e.y + e.h / 2) / 4);
    const list = rows.get(key) ?? [];
    list.push(i);
    rows.set(key, list);
  });
  return [...rows.values()];
}

/** Inspector 以外の窓のラベルと欄の境目（ラベルの右端でいちばん多いもの）。無ければ null */
function labelSplit(elements: EditorWindowElement[]): number | null {
  const counts = new Map<number, number>();
  for (const e of elements) {
    if (e.via !== "prefix") continue;
    const s = Math.round(e.x + e.w + 1);
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  let best: number | null = null;
  let n = 0;
  for (const [s, c] of counts) {
    if (c > n) {
      best = s;
      n = c;
    }
  }
  return n >= 2 ? best : null;
}
