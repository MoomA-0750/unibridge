// 18. 直したあとに、もう一度**途中で落ちるレシピ**を画面から走らせる
//     ※Hierarchyで選ぶと右のグループの表タブが「メニュー」に変わり、
//       レシピのパネルは**アンマウントされる**（dockviewは表のタブしか描かない）
import { connect, shot, findByText, sleep } from "./lib.mjs";
const { browser, page } = await connect();
page.on("pageerror", (e) => console.log("  [pageerror]", String(e)));
const panelText = async () => (await page.$$eval("[class*=dockPanelBody]", (els) =>
  els.map((e) => e.innerText).filter((t) => t.includes("置き場"))))[0] ?? "(見つからない)";

const openRecipes = async () => {
  const tab = await findByText(page, ".dv-default-tab, [class*=panelTab]", "レシピ");
  if (tab) { await tab.click(); await sleep(1500); return true; }
  const panelsBtn = await findByText(page, "button", "パネル");
  await panelsBtn.click(); await sleep(400);
  const item = await findByText(page, '[role=menuitem]', "レシピ");
  await item.click(); await sleep(2000);
  return false;
};

const plum = await page.evaluateHandle(() => {
  const els = [...document.querySelectorAll("[class*=hierarchy] *")];
  return els.find((e) => e.children.length === 0 && e.textContent.trim() === "Plum") ?? null;
});
if (plum.asElement()) { await plum.asElement().click(); await sleep(2500); }
console.log("既にあったタブを押した:", await openRecipes());

const filter = await page.$('input[data-search][placeholder*="レシピ"]');
await filter.click(); await filter.type("途中で落ちる");
await sleep(600);

await (await findByText(page, "button", "実行", true)).click();
await sleep(200);
await (await findByText(page, "button", "もう一度押すと実行", true)).click();
for (let i = 0; i < 90; i++) { await sleep(1000); const t = await panelText(); if (t.includes("止まりました")) break; }
await sleep(1500);
await shot(page, "18a-落ちた結果（直したあと）");
console.log("---- 結果 ----");
console.log(await panelText());
console.log("---- 生のエラー枠 ----");
console.log(await page.evaluate(() => {
  const bodies = [...document.querySelectorAll("[class*=dockPanelBody]")];
  const panel = bodies.find((b) => b.innerText.includes("置き場"));
  const notices = [...panel.querySelectorAll("[class*=errorNotice]")];
  return notices.length === 0 ? "（無し）" : notices.map((n) => n.innerText.slice(0, 150));
}));
await browser.disconnect();
