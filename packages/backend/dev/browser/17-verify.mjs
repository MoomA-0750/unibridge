// 17. 直したあとの確認: 行が横に溢れないか / 理由が日本語で出るか / 件数
import { connect, shot, findByText, sleep } from "./lib.mjs";
const { browser, page } = await connect();
page.on("console", (m) => { if (m.type() === "error") console.log("  [console.error]", m.text()); });
page.on("pageerror", (e) => console.log("  [pageerror]", String(e)));

await page.reload({ waitUntil: "networkidle2" });
await sleep(3000);
// レシピのパネルを開き直す
const panelsBtn = await findByText(page, "button", "パネル");
await panelsBtn.click(); await sleep(400);
const recipe = await findByText(page, '[role=menuitem]', "レシピ");
await recipe.click();
await sleep(2500);
await shot(page, "17a-直したあと");

const m = await page.evaluate(() => {
  const bodies = [...document.querySelectorAll("[class*=dockPanelBody]")];
  const panel = bodies.find((b) => b.innerText.includes("置き場"));
  if (!panel) return { error: "レシピパネルが無い" };
  const items = [...panel.querySelectorAll("li")].filter((li) => li.className.includes("adapterItem"));
  return {
    パネル: { clientW: panel.clientWidth, scrollW: panel.scrollWidth },
    行: items.map((li) => ({
      名前: li.querySelector("[class*=adapterItemName]")?.textContent.trim(),
      clientW: li.clientWidth, scrollW: li.scrollWidth,
      はみ出し: li.scrollWidth > li.clientWidth,
    })),
  };
});
console.log(JSON.stringify(m, null, 1));
console.log("---- 本文 ----");
console.log((await page.$$eval("[class*=dockPanelBody]", (els) =>
  els.map((e) => e.innerText).filter((t) => t.includes("置き場"))))[0]);
await browser.disconnect();
