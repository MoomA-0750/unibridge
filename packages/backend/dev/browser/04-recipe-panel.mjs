// 4. レシピ(L4)のパネルを開く。**まだ何も選んでいない状態**で
//    「対象なし」「実行ボタンが押せないこと」「読めないレシピの理由」を見る
import { connect, shot, findByText, sleep } from "./lib.mjs";

const { browser, page } = await connect();
page.on("console", (m) => { if (m.type() === "error") console.log("  [console.error]", m.text()); });
page.on("pageerror", (e) => console.log("  [pageerror]", String(e)));

const panelsBtn = await findByText(page, "button", "パネル");
await panelsBtn.click();
await sleep(400);
const recipe = await findByText(page, '[role=menuitem]', "レシピ");
if (!recipe) { console.log("★レシピの項目が無い:", await page.$$eval('[role=menuitem]', e=>e.map(x=>x.textContent.trim()))); await browser.disconnect(); process.exit(1); }
await recipe.click();
await sleep(2500);
await shot(page, "04a-レシピパネル");

const txt = await page.$$eval("[class*=dockPanelBody]", (els) =>
  els.map((e) => e.innerText).filter((t) => t.includes("置き場") || t.includes("レシピ")));
console.log("---- レシピパネルの本文 ----");
console.log(txt.join("\n=====\n"));

// 実行ボタンの状態
const runButtons = await page.$$eval("button", (els) =>
  els.filter((e) => e.textContent.trim() === "実行").map((e) => ({ disabled: e.disabled })));
console.log("実行ボタン:", JSON.stringify(runButtons));
await browser.disconnect();
