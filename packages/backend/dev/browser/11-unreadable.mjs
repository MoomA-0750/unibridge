// 11. 置き場が読めないときの表示（「まだありません」と言わないこと）
import { connect, shot, findByText, sleep } from "./lib.mjs";
const { browser, page } = await connect();
await (await findByText(page, "button", "再読み込み", true)).click();
await sleep(1200);
await shot(page, "11a-置き場が読めない");
const t = (await page.$$eval("[class*=dockPanelBody]", (els) =>
  els.map((e) => e.innerText).filter((x) => x.includes("読めま") || x.includes("レシピ"))))[0];
console.log("---- 置き場が読めないとき ----");
console.log(t);
await browser.disconnect();
