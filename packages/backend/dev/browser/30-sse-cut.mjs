// 30. ★**SSEをわざと切って**、走っているジョブが「失敗」として出ないか確かめる（F39）。
//
//   進捗ストリーム（`/logs/stream`）へのリクエストだけを**CDPで遮断**する。
//   ジョブ自体はbackendで普通に走るので、「接続だけが切れて、ジョブは走っている」
//   という状況をそのまま作れる。直す前は、この状況で必ず
//   「ジョブの進捗ストリームが切断されました」が出ていた。
//
//   ★**遮断中は `elementHandle.click()` が固まる**（`Runtime.callFunctionOn timed out`）。
//     押すのは `page.evaluate` の中で `el.click()` を呼ぶ形にすること。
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

await page.setCookie({ name: "unibridge-locale", value: "ja", domain: "localhost", path: "/" });
const testProject = process.env.UNIBRIDGE_TEST_PROJECT;
if (!testProject) throw new Error("Set UNIBRIDGE_TEST_PROJECT to a disposable test project ID");
await page.goto(`http://localhost:3000/project/${encodeURIComponent(testProject)}`, {
  waitUntil: "networkidle2",
  timeout: 60000,
});
await sleep(4000);

// ジョブの進捗ストリームだけを遮断する（ログパネルの `/api/logs/stream` は残す）
const client = await page.createCDPSession();
await client.send("Network.enable");
await client.send("Network.setBlockedURLs", { urls: ["*/logs/stream*"] });
console.log("進捗ストリームを遮断しました");

const bodyContaining = async (needle) =>
  (await page.$$eval("[class*=dockPanelBody]", (els) => els.map((e) => e.innerText))).find((t) =>
    t.includes(needle)
  ) ?? "(見つからない)";

console.log("---- Hierarchyの更新（awaitJobDone を通る。現物は変えない） ----");
const t0 = Date.now();
const clicked = await page.evaluate(() => {
  const bodies = [...document.querySelectorAll("[class*=dockPanelBody]")];
  const h = bodies.find((b) => b.innerText.includes("シーン:"));
  const btn = [...h.querySelectorAll("button")].find((b) => b.textContent.trim() === "更新");
  if (!btn) return false;
  btn.click();
  return true;
});
console.log("更新を押した:", clicked);

let sawError = null;
for (let i = 0; i < 40; i++) {
  await sleep(1000);
  const t = await bodyContaining("シーン:");
  if (/切断|確かめられ|記録が見つかりません/.test(t)) {
    sawError = t.split("\n").filter((l) => /切断|確かめられ|記録/.test(l))[0];
    break;
  }
}
console.log(`${((Date.now() - t0) / 1000).toFixed(1)}秒`);
console.log("エラー表示:", sawError ? `★出た: ${sawError}` : "無し（走り切った）");
await shot(page, "30a-SSEを切ってHierarchy更新");

await client.send("Network.setBlockedURLs", { urls: [] });
await browser.disconnect();
