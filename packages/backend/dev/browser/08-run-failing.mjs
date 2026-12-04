// 8. **途中で落ちるレシピ**を画面から走らせる。
//    見たいのは (a) 失敗の理由が日本語で出るか（F36-2の未実測の経路）
//              (b) 「巻き戻していません」が出るか
//              (c) 結果の枠が画面に見えるか（一覧が長いと下に隠れないか）
import { connect, shot, findByText, sleep } from "./lib.mjs";
const { browser, page } = await connect();
page.on("pageerror", (e) => console.log("  [pageerror]", String(e)));

const panelText = async () => (await page.$$eval("[class*=dockPanelBody]", (els) =>
  els.map((e) => e.innerText).filter((t) => t.includes("置き場"))))[0] ?? "(見つからない)";

// 一覧を読み直して、落ちるレシピを絞り込む（行が多いので）
await (await findByText(page, "button", "再読み込み", true)).click();
await sleep(1000);
const filter = await page.$('input[data-search][placeholder*="レシピ"]');
await filter.click();
await filter.type("途中で落ちる");
await sleep(600);
await shot(page, "08a-落ちるレシピだけ");

const run1 = await findByText(page, "button", "実行", true);
await run1.click();
await sleep(200);
const run2 = await findByText(page, "button", "もう一度押すと実行", true);
const t0 = Date.now();
await run2.click();

for (let i = 0; i < 120; i++) {
  await sleep(1000);
  const t = await panelText();
  if (t.includes("ステップ") && (t.includes("完了") || t.includes("適用") || t.includes("失敗"))) break;
}
console.log(`かかった時間 ${((Date.now()-t0)/1000).toFixed(1)}秒`);
await sleep(1500);
await shot(page, "08b-落ちた結果");
console.log("---- 結果 ----");
console.log(await panelText());

// 結果の枠が見えているか（スクロールしないと見えない位置なら、そう言う）
const vis = await page.evaluate(() => {
  const bodies = [...document.querySelectorAll("[class*=dockPanelBody]")];
  const panel = bodies.find((b) => b.innerText.includes("置き場"));
  const box = panel?.querySelector("[class*=menuResult]");
  if (!box) return { error: "結果の枠が無い" };
  const pr = panel.getBoundingClientRect(), br = box.getBoundingClientRect();
  return {
    パネル: [Math.round(pr.top), Math.round(pr.bottom)],
    結果の枠: [Math.round(br.top), Math.round(br.bottom)],
    見えている: br.top < pr.bottom && br.bottom > pr.top,
    パネルのscrollTop: panel.scrollTop, scrollHeight: panel.scrollHeight, clientHeight: panel.clientHeight,
  };
});
console.log("結果の枠の見え方:", JSON.stringify(vis));
await browser.disconnect();
