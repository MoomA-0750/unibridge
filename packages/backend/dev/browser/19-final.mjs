// 19. 仕上げの通し確認:
//   (a) 断ったときに前回の結果が残らないか（F38-6）
//   (b) 読み直したときも残らないか
//   (c) 成功したレシピの結果が見える位置に出るか
//   (d) 壊れたJSONの行が出るか（F38-8）
import { connect, shot, findByText, sleep } from "./lib.mjs";
const { browser, page } = await connect();
page.on("pageerror", (e) => console.log("  [pageerror]", String(e)));
const panelText = async () => (await page.$$eval("[class*=dockPanelBody]", (els) =>
  els.map((e) => e.innerText).filter((t) => t.includes("置き場"))))[0] ?? "(見つからない)";

// (a) 未保存の編集を作ってから実行を押す（前回の失敗の結果が出ている状態から）
const inspInput = await page.evaluateHandle(() => {
  const bodies = [...document.querySelectorAll("[class*=dockPanelBody]")];
  const insp = bodies.find((b) => b.innerText.includes("Local Position"));
  return [...(insp?.querySelectorAll("input") ?? [])].find((i) => i.type === "number") ?? null;
});
if (inspInput.asElement()) {
  await inspInput.asElement().click({ clickCount: 3 });
  await page.keyboard.type("0.25");
  await page.keyboard.press("Tab");
  await sleep(800);
}
const tab = await findByText(page, ".dv-default-tab, [class*=panelTab]", "レシピ");
if (tab) { await tab.click(); await sleep(1200); }
await (await findByText(page, "button", "実行", true)).click();
await sleep(200);
await (await findByText(page, "button", "もう一度押すと実行", true)).click();
await sleep(1200);
await shot(page, "19a-断られたとき");
console.log("---- (a) 断られたとき ----");
console.log((await panelText()).split("\n").slice(-6).join("\n"));

// (b) 読み直す
await (await findByText(page, "button", "再読み込み", true)).click();
await sleep(1500);
console.log("---- (b) 読み直したあと ----");
const after = await panelText();
console.log(after.includes("止まりました") || after.includes("保存していない")
  ? "★前回の跡が残っている" : "前回の跡は消えている");

// (d) 壊れたJSONの行
await (await page.$('input[data-search][placeholder*="レシピ"]')).click();
for (let i=0;i<12;i++) await page.keyboard.press("Backspace");
await page.keyboard.type("broken");
await sleep(600);
await shot(page, "19b-壊れたJSON");
console.log("---- (d) 壊れたJSON ----");
console.log((await panelText()).split("\n").slice(6).join("\n"));
await browser.disconnect();
