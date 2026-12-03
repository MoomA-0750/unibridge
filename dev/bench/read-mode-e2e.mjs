// 読むモードの体感の速さ（画面で URL を入れてから、読むモードの iframe にそのページの文字が出るまで）を測る。
//   node dev/bench/read-mode-e2e.mjs [画面=http://localhost:3107] [プロジェクト=batch-flow]
// 前提: backend と画面が動いている。playwright-core は ~/.npm/_npx の中のものを使う（PW_CORE で変えられる）
import { createRequire } from "module";
import fs from "fs";
const pwDir = process.env.PW_CORE ?? fs.readdirSync(`${process.env.HOME}/.npm/_npx`).map((d) => `${process.env.HOME}/.npm/_npx/${d}/node_modules/`).find((d) => fs.existsSync(`${d}playwright-core`));
const { chromium } = createRequire(pwDir)("playwright-core");
const FRONT = process.argv[2] ?? "http://localhost:3107";
const PROJECT = process.argv[3] ?? "batch-flow";
const PAGES = [
  ["https://news.ycombinator.com/", "Hacker News"],
  ["https://ja.wikipedia.org/wiki/VRChat", "VRChat"],
  ["https://booth.pm/ja/items/4035411", "BOOTH"],
  ["https://developer.mozilla.org/ja/docs/Web/HTML/Element/iframe", "iframe"],
];
const b = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
const page = await (await b.newContext({ viewport: { width: 1400, height: 900 }, locale: "ja-JP" })).newPage();
await page.goto(`${FRONT}/project/${PROJECT}`, { waitUntil: "domcontentloaded" });
const tab = page.getByRole("tab", { name: /^(Browser|ブラウザ)/ }).first();
await tab.waitFor({ timeout: 90000 });
await tab.click();
await page.waitForTimeout(1500);
// 読むモードでなければ入れる
const readBtn = page.getByRole("button", { name: /^(Read|読む)$/ }).first();
if (await readBtn.isVisible().catch(() => false)) await readBtn.click();
const input = page.locator("input[inputmode=url]").first();
const frameText = () => page.evaluate(() => { const f = document.querySelector("iframe[sandbox]"); return f?.contentDocument?.body?.innerText?.slice(0, 20000) ?? ""; });
const frameUrl = () => page.evaluate(() => document.querySelector("iframe[sandbox]")?.getAttribute("title") ?? "");
const results = [];
for (const [url, needle] of PAGES) {
  const before = await frameUrl();
  await input.click();
  await input.fill(url);
  const t0 = Date.now();
  await input.press("Enter");
  let first = -1;
  while (Date.now() - t0 < 30000) {
    const title = await frameUrl();
    if (title !== before && (await frameText()).includes(needle)) { first = Date.now() - t0; break; }
    await page.waitForTimeout(50);
  }
  // 画像が揃うまで（読むモードが 2 回目の取り直しをするなら、その分）も見る
  await page.waitForTimeout(500);
  // 画像の欠け: iframe を下までなぞってから、読めなかった画像（URL の印で後から配るものを含む）を数える
  const imgs = await page.evaluate(async () => {
    const f = document.querySelector("iframe[sandbox]");
    const w = f?.contentWindow, d = f?.contentDocument;
    if (!w || !d) return null;
    const H = () => d.documentElement.scrollHeight;
    for (let y = 0; y < H(); y += w.innerHeight * 0.9) { w.scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); }
    await new Promise((r) => setTimeout(r, 2500));
    // なぞる間に自動の取り直しで文書が差し替わることがある（後の版）。数える直前に今の文書を引き直す
    const d2 = document.querySelector("iframe[sandbox]")?.contentDocument ?? d;
    const all = [...d2.images].filter((i) => i.getBoundingClientRect().width > 4);
    const res = all.filter((i) => i.currentSrc.includes("/api/browser/res/"));
    return { imgs: all.length, served: res.length, urlRef: res.filter((i) => /\/res\/u/.test(i.currentSrc)).length, broken: res.filter((i) => i.complete && i.naturalWidth === 0).length, pixel: all.filter((i) => i.currentSrc.startsWith("data:image/gif")).length };
  });
  await page.evaluate(() => document.querySelector("iframe[sandbox]")?.contentWindow?.scrollTo(0, 0));
  results.push({ url, firstShownMs: first, imgs });
  console.log(JSON.stringify({ url, firstShownMs: first, imgs }));
  await page.waitForTimeout(2500);
}
// 戻る
const back = page.getByRole("button", { name: /^(Back|戻る)$/ }).first();
const before = await frameUrl();
const t0 = Date.now();
await page.locator('button[title="戻る"], button[title="Back"]').first().click();
let ms = -1;
while (Date.now() - t0 < 30000) { if ((await frameUrl()) !== before) { ms = Date.now() - t0; break; } await page.waitForTimeout(50); }
console.log(JSON.stringify({ back: ms }));
// 文字の字体（本文の computed font-family と、実際に使われた字体）
const fontInfo = await page.evaluate(async () => {
  const d = document.querySelector("iframe[sandbox]")?.contentDocument;
  if (!d) return null;
  await d.fonts.ready;
  const p = d.querySelector("p, li, span, a");
  return { family: p ? getComputedStyle(p).fontFamily : null, ubLoaded: [...d.fonts].filter((f) => f.family.includes("UBMurecho")).map((f) => f.status).slice(0, 5), checkJa: d.fonts.check('16px "UBMurecho"', "あ") };
});
console.log(JSON.stringify({ fontInfo }));
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
await b.close();
