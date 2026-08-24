// 31. ★SSEを切ったまま**レシピを走らせる**（`awaitJobResult` の経路。F39）。
//
//   直す前は「ジョブの進捗ストリームが切断されました」と出て、
//   ユーザーが押し直す→コンポーネントが2つ付く、が起きる形だった。
//   直した後は、**戻り値まで受け取れて**結果の枠が普通に出る
//   （`done` に載る `result` は `GET /api/jobs/:id` の `returnvalue` と同じもの）。
//
//   ★遮断中は `elementHandle.click()` が固まるので、押すのは全部ページの中で。
import puppeteer from "puppeteer-core";
import { shot, sleep } from "./lib.mjs";

const browser = await puppeteer.connect({
  browserURL: "http://127.0.0.1:9222",
  defaultViewport: null,
  protocolTimeout: 180000,
});
const pages = await browser.pages();
const page = pages.find((p) => p.url().startsWith("http://localhost:3000")) ?? pages[0];
page.on("pageerror", (e) => console.log("  [pageerror]", String(e)));

const body = async (needle) =>
  (await page.$$eval("[class*=dockPanelBody]", (els) => els.map((e) => e.innerText))).find((t) =>
    t.includes(needle)
  ) ?? "(見つからない)";

/** ページの中で、文字でボタンを探して押す */
const clickText = (text, exact = true, scope = null) =>
  page.evaluate(
    (text, exact, scope) => {
      const root = scope
        ? [...document.querySelectorAll("[class*=dockPanelBody]")].find((b) =>
            b.innerText.includes(scope)
          )
        : document;
      if (!root) return false;
      const el = [
        ...root.querySelectorAll("button, [role=menuitem], .dv-default-tab, [class*=panelTab]"),
      ].find((e) => (exact ? e.textContent.trim() === text : e.textContent.includes(text)));
      if (!el) return false;
      el.click();
      return true;
    },
    text,
    exact,
    scope
  );

console.log(
  "Plumを選ぶ:",
  await page.evaluate(() => {
    const els = [...document.querySelectorAll("[class*=hierarchy] *")];
    const el = els.find((e) => e.children.length === 0 && e.textContent.trim() === "Plum");
    if (!el) return false;
    el.click();
    return true;
  })
);
await sleep(3000);

let opened = await page.evaluate(() => {
  const tabs = [...document.querySelectorAll(".dv-default-tab, [class*=panelTab]")];
  const t = tabs.find((e) => e.textContent.includes("レシピ"));
  if (!t) return false;
  t.click();
  return true;
});
if (!opened) {
  // まだ出していないのでパネルメニューから出す
  await page.evaluate(() => {
    [...document.querySelectorAll("button")].find((b) => b.textContent.includes("パネル"))?.click();
  });
  await sleep(500);
  opened = await page.evaluate(() => {
    const el = [...document.querySelectorAll("[role=menuitem]")].find((e) =>
      e.textContent.includes("レシピ")
    );
    if (!el) return false;
    el.click();
    return true;
  });
}
console.log("レシピのパネル:", opened);
await sleep(2500);

const client = await page.createCDPSession();
await client.send("Network.enable");
await client.send("Network.setBlockedURLs", { urls: ["*/logs/stream*"] });
console.log("進捗ストリームを遮断しました");

// Reactの管理下にある input なので、値の設定はネイティブのsetter経由で
await page.evaluate(() => {
  const el = document.querySelector('input[data-search][placeholder*="レシピ"]');
  if (!el) return;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(el, "MA Merge");
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
await sleep(800);

const t0 = Date.now();
console.log("実行(1回目):", await clickText("実行", true, "置き場"));
await sleep(300);
console.log("実行(2回目):", await clickText("もう一度押すと実行", true, "置き場"));

let settled = null;
for (let i = 0; i < 45; i++) {
  await sleep(1000);
  const t = await body("置き場");
  if (t.includes("適用しました") || t.includes("止まりました")) {
    settled = "結果が出た";
    break;
  }
  if (/切断|確かめられ|記録が見つかりません/.test(t)) {
    settled = "★エラーが出た";
    break;
  }
}
console.log(`${((Date.now() - t0) / 1000).toFixed(1)}秒 → ${settled ?? "★何も出ないまま"}`);
await shot(page, "31a-SSEを切ってレシピ実行");
console.log((await body("置き場")).split("\n").slice(-4).join("\n"));

await client.send("Network.setBlockedURLs", { urls: [] });
await browser.disconnect();
