// 止まったときの細かい1枚の上限（packages/frontend/lib/still-limit.ts）を確かめる。
//   cd packages/backend && npx tsx ../../dev/checks/still-limit.check.mts（tsx は backend に入っている）
// 落ちれば例外で止まる。回線が混んだら下げ、落ち着いたらゆっくり上げ、設定で選べば回線に関わらずその上限
import assert from "node:assert/strict";
import { stillLimiter, stillMaxPixels } from "../../packages/frontend/lib/still-limit.ts";

const K4 = 3840 * 2160, P1440 = 2560 * 1440, P1080 = 1920 * 1080;
let t = 0;
const feed = (ms: number, n: number, step = 33) => { for (let i = 0; i < n; i++) stillLimiter.noteDelay(ms, (t += step)); };

// 既定（自動）は 4K から
assert.equal(stillMaxPixels("auto"), K4);
// 落ち着いた回線（届くまで 20ms 前後）では 4K のまま
feed(20, 30);
assert.equal(stillMaxPixels("auto"), K4);
// 溜まりが 150ms を越えたら1段下げる。1 秒おきにしか下げない
feed(250, 9);
assert.equal(stillMaxPixels("auto"), P1440, "溜まったら 1440p");
feed(250, 5, 50);
assert.equal(stillMaxPixels("auto"), P1440, "1 秒たつまでは続けて下げない");
feed(250, 30, 50);
assert.equal(stillMaxPixels("auto"), P1080, "溜まりが続けば 1080p（重ねない）");
// 設定で選べば回線に関わらずその上限
assert.equal(stillMaxPixels("3840"), K4);
assert.equal(stillMaxPixels("2560"), P1440);
assert.equal(stillMaxPixels("1920"), P1080);
// 落ち着いても、下げてから 8 秒は上げない
feed(20, 20, 100);
assert.equal(stillMaxPixels("auto"), P1080, "下げた直後は上げない");
feed(20, 80, 100);
assert.equal(stillMaxPixels("auto"), P1440, "落ち着きが続けば1段上げる");
// 細かい1枚が 1.5 秒を越えて届いたら下げる
t += 5000;
stillLimiter.noteStill(2000, t);
assert.equal(stillMaxPixels("auto"), P1080, "細かい1枚が遅ければ下げる");
console.log("still-limit: ok");
