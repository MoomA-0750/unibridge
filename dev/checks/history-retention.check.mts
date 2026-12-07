// 窓の操作の記録は、戻せる控えを押し出さない。 node --experimental-strip-types dev/checks/history-retention.check.mts
import assert from "node:assert/strict";
import { MAX_INPUT_ENTRIES, splitByRetention } from "../../packages/backend/src/history/retention.ts";

const e = (i: number, job: string) => ({ i, job });
const saved = Array.from({ length: 10 }, (_, i) => e(i, "apply-edit"));
const clicks = Array.from({ length: 300 }, (_, i) => e(100 + i, "editor-window-input"));
const r = splitByRetention([...saved, ...clicks], 200);
assert.equal(r.kept.filter((x) => x.job === "apply-edit").length, 10, "控えのある記録は残る");
assert.equal(r.kept.length, 10 + MAX_INPUT_ENTRIES);
assert.equal(r.kept.at(-1)?.i, 399, "新しい窓の操作が残る");
assert.equal(r.removed.length, 310 - r.kept.length);
const many = Array.from({ length: 250 }, (_, i) => e(i, "apply-edit"));
assert.deepEqual(splitByRetention(many, 200).kept.map((x) => x.i), many.slice(50).map((x) => x.i), "ふつうの記録は古い順に消える");
assert.equal(splitByRetention(many, 0).kept.length, 250);
console.log("ok history-retention");
