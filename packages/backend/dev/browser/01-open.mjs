// 1. アプリを開いて、レシピ(L4)のパネルを出すところまで
import { connect, shot, findByText, sleep } from "./lib.mjs";

const { browser, page } = await connect();
page.on("console", (m) => { if (m.type() === "error") console.log("  [console.error]", m.text()); });
page.on("pageerror", (e) => console.log("  [pageerror]", String(e)));

await page.goto("http://localhost:3000/", { waitUntil: "networkidle2", timeout: 60000 });
await sleep(2000);
await shot(page, "01-初期画面");

console.log("title:", await page.title());
console.log("--- ヘッダのボタン ---");
console.log(await page.$$eval("header button, [class*=panelMenuButton]", (els) =>
  els.map((e) => e.textContent.trim()).filter(Boolean)));

await browser.disconnect();
