// 数の欄の式の計算（packages/frontend/lib/numeric-input.ts）。実行: npx tsx dev/checks/numeric-input.check.mts
import assert from "node:assert/strict";
import { parseNumeric, scrubStep, formatScrubbed, formatFloat } from "../../packages/frontend/lib/numeric-input.ts";

const cases: [string, number | undefined, number | null][] = [
  ["1.5", undefined, 1.5],
  ["-3", 10, -3],
  ["1+2", undefined, 3],
  ["(3+1)*2", undefined, 8],
  ["10/4", undefined, 2.5],
  ["2*-3", undefined, -6],
  ["*2", 5, 10],
  ["+5", 5, 5],
  ["+1+2", 5, 3],
  ["/2", 5, 2.5],
  ["*2", undefined, null],
  ["１＋２", undefined, 3],
  ["3×4", undefined, 12],
  ["1,5+1", undefined, 2.5],
  ["abc", 1, null],
  ["1+", 1, null],
  ["(1+2", 1, null],
  ["", 1, null],
  ["1/0", undefined, null],
  ["1e3+1", undefined, 1001],
];
for (const [raw, cur, want] of cases) assert.equal(parseNumeric(raw, cur), want, `${raw} (current ${cur})`);

// ドラッグの量: 値が大きいほど速く、Shift で 10 倍・Alt で 1/10
const none = { shiftKey: false, altKey: false };
assert.equal(scrubStep(0, false, none), 0.03);
assert.ok(scrubStep(100, false, none) > scrubStep(0, false, none));
assert.equal(scrubStep(0, false, { shiftKey: true, altKey: false }), 0.3);
assert.equal(formatScrubbed(0.1 + 0.2, false), "0.3");
assert.equal(formatScrubbed(2.6, true), "3");
console.log("numeric-input: ok");

// 欄の表示は有効 7 桁（float の誤差を出さない）。整数と数でない文字はそのまま
for (const [raw, want] of [["-0.70000005", "-0.7"], ["-90.00001", "-90.00001"], ["0.65300003", "0.653"], ["100000000", "100000000"], ["", ""], ["NaN", "NaN"]]) assert.equal(formatFloat(raw), want, raw);
console.log("ok formatFloat");
