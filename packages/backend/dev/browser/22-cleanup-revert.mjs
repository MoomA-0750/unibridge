// 22. 後始末: さっきの部分適用を履歴から巻き戻す（未保存の編集はリロードで捨てる）
import { connect, shot, findByText, sleep } from "./lib.mjs";
const { browser, page } = await connect();
page.on("pageerror", (e) => console.log("  [pageerror]", String(e)));
await page.reload({ waitUntil: "networkidle2" });   // 未保存の編集を捨てる
await sleep(4000);

const tab = await findByText(page, ".dv-default-tab, [class*=panelTab]", "履歴");
await tab.click();
await sleep(2500);

const clickInHistory = async (src) => {
  const h = await page.evaluateHandle((s) => {
    const fn = new Function("t", s);
    const bodies = [...document.querySelectorAll("[class*=dockPanelBody]")];
    const hist = bodies.find((b) => b.innerText.includes("新しい順"));
    return [...hist.querySelectorAll("button")].find((e) => fn(e.textContent.trim())) ?? null;
  }, src);
  const el = h.asElement(); if (!el) return false; await el.click(); return true;
};
const histText = async () => (await page.$$eval("[class*=dockPanelBody]", (els) =>
  els.map((e) => e.innerText).filter((t) => t.includes("新しい順"))))[0] ?? "";

console.log("履歴を更新:", await clickInHistory("return t === '更新'"));
await sleep(2000);
console.log("---- 先頭 ----");
console.log((await histText()).split("\n").slice(4, 12).join("\n"));

console.log("いちばん新しいレシピの行を開く:", await clickInHistory("return t.includes('途中で落ちるレシピ')"));
await sleep(1200);
console.log("戻す(1回目):", await clickInHistory("return t.includes('この操作の直前に戻す')"));
await sleep(400);
console.log("戻す(2回目):", await clickInHistory("return t === '戻す'"));
for (let i=0;i<90;i++) { await sleep(1000); if ((await histText()).includes("巻き戻しました")) break; }
await sleep(3000);
await shot(page, "22-後始末");
console.log((await histText()).split("\n").slice(0, 10).join("\n"));
await browser.disconnect();
