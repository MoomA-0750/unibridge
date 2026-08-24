// 7. レシピを本当に走らせる（2段階の実行ボタン）。走っている間の表示と結果の枠を見る
import { connect, shot, findByText, sleep } from "./lib.mjs";
const { browser, page } = await connect();
page.on("console", (m) => { if (m.type() === "error") console.log("  [console.error]", m.text()); });
page.on("pageerror", (e) => console.log("  [pageerror]", String(e)));
page.on("requestfailed", (r) => console.log("  [requestfailed]", r.url(), r.failure()?.errorText));

const panelText = async () => (await page.$$eval("[class*=dockPanelBody]", (els) =>
  els.map((e) => e.innerText).filter((t) => t.includes("置き場"))))[0] ?? "(見つからない)";

const run1 = await findByText(page, "button", "実行", true);
if (!run1) { console.log("★実行ボタンが無い"); await browser.disconnect(); process.exit(1); }
await run1.click();
await sleep(300);
await shot(page, "07a-1回目を押した");
console.log("1回目のあとのボタン:", await page.$$eval("button", (els) =>
  els.filter((e) => e.textContent.includes("実行")).map((e) => e.textContent.trim())));

const run2 = await findByText(page, "button", "もう一度押すと実行", true);
if (!run2) { console.log("★2段階目のボタンが無い"); await browser.disconnect(); process.exit(1); }
const t0 = Date.now();
await run2.click();
// 走っている最中の表示
await sleep(500);
await shot(page, "07b-走っている最中");
const during = await panelText();
console.log("---- 走っている最中 ----");
console.log(during.split("\n").filter((l) => l.includes("走らせ") || l.includes("実行")).join("\n") || "(「走らせています」が出ていない)");

for (let i = 0; i < 120; i++) {
  await sleep(1000);
  const t = await panelText();
  if (t.includes("ステップすべて適用") || t.includes("完了") || t.includes("失敗")) break;
}
console.log(`かかった時間 ${((Date.now()-t0)/1000).toFixed(1)}秒`);
await sleep(1500);
await shot(page, "07c-結果");
console.log("---- 結果 ----");
console.log(await panelText());
await browser.disconnect();
