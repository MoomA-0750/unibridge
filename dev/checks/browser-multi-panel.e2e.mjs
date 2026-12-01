// ブラウザパネルを 2 枚出して、別々のページを読めること・パネルごとに独立していること・画面を読み込み直しても戻ることを確かめる。
//   node dev/checks/browser-multi-panel.e2e.mjs [画面=http://localhost:3107] [プロジェクト=batch-flow]
// 前提: backend と画面が動いている（手元なら packages/backend で `npx tsx watch src/index.ts`、packages/frontend で `npx next dev -p 3107`）
import { createRequire } from "module";
import fs from "fs";
import assert from "node:assert/strict";
const pwDir = process.env.PW_CORE ?? fs.readdirSync(`${process.env.HOME}/.npm/_npx`).map((d) => `${process.env.HOME}/.npm/_npx/${d}/node_modules/`).find((d) => fs.existsSync(`${d}playwright-core`));
const { chromium } = createRequire(pwDir)("playwright-core");
const FRONT = process.argv[2] ?? "http://localhost:3107";
const PROJECT = process.argv[3] ?? "batch-flow";
const A = "https://news.ycombinator.com/";
const B = "https://ja.wikipedia.org/wiki/VRChat";
const b = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
const ctx = await b.newContext({ viewport: { width: 1600, height: 1000 }, locale: "ja-JP" });
const page = await ctx.newPage();
const log = (...a) => console.log(...a);
await page.goto(`${FRONT}/project/${PROJECT}`, { waitUntil: "domcontentloaded" });
const browserTabs = () => page.getByRole("tab", { name: /^(Browser|ブラウザ)/ });
await browserTabs().first().waitFor({ timeout: 90000 });
// 2 枚目: ブラウザのタブがある帯の「＋」から
const n0 = await browserTabs().count();
if (n0 < 2) {
  await browserTabs().first().click();
  const group = page.locator(".dv-groupview").filter({ has: browserTabs().first() }).first();
  await group.getByRole("button", { name: /この帯にパネルを足す|Add a panel/ }).first().click();
  await page.getByRole("menuitem", { name: /^(Browser|ブラウザ)$/ }).first().click();
  await page.waitForTimeout(1500);
}
assert.ok((await browserTabs().count()) >= 2, "ブラウザのパネルが 2 枚");
// 2 枚を左右に並べる: 2 枚目を右の帯へドラッグする代わりに、見えている方だけで順に確かめる
async function openIn(i, url) {
  await browserTabs().nth(i).click();
  await page.waitForTimeout(800);
  const panel = page.locator("[class*=browserPanel]").filter({ visible: true }).first();
  const read = panel.getByRole("button", { name: /^(Read|読む)$/ });
  // 既定は読むモード（新しい端末で初めて開いたパネル）。「読む」ボタンではなく「映像に戻す」が出ている
  assert.equal(await read.isVisible().catch(() => false), false, "既定は読むモード");
  const input = panel.locator("input[inputmode=url]");
  await input.click();
  await input.fill(url);
  await input.press("Enter");
  await panel.locator("iframe[sandbox]").waitFor({ timeout: 30000 });
  await page.waitForFunction((u) => [...document.querySelectorAll("[class*=browserPanel]")].some((p) => p.offsetParent && p.querySelector("input[inputmode=url]")?.value === u), url, { timeout: 30000 });
}
async function shown(i) {
  await browserTabs().nth(i).click();
  await page.waitForTimeout(1500);
  const panel = page.locator("[class*=browserPanel]").filter({ visible: true }).first();
  return { url: await panel.locator("input[inputmode=url]").inputValue(), title: await panel.locator("iframe[sandbox]").getAttribute("title").catch(() => null), read: await panel.getByRole("button", { name: /^(Back to video|映像に戻す)$/ }).isVisible().catch(() => false) };
}
await openIn(0, A);
await openIn(1, B);
const s0 = await shown(0), s1 = await shown(1);
log("1 枚目:", s0, "\n2 枚目:", s1);
assert.equal(s0.url, A, "1 枚目は A のまま");
assert.equal(s1.url, B, "2 枚目は B");
// 戻る: 2 枚目だけ戻る（1 枚目の履歴に触らない）
// 画面を読み込み直す（レイアウトの保存と復元）
await page.waitForTimeout(1500);
await page.reload({ waitUntil: "domcontentloaded" });
await browserTabs().first().waitFor({ timeout: 90000 });
await page.waitForTimeout(2000);
assert.ok((await browserTabs().count()) >= 2, "読み込み直しても 2 枚");
const r0 = await shown(0), r1 = await shown(1);
log("読み込み直し後 1 枚目:", r0, "\n2 枚目:", r1);
assert.equal(r0.url, A);
assert.equal(r1.url, B);
assert.ok(r0.read && r1.read, "読むモードがパネルごとに残る");
log("browser-multi-panel: ok");
await b.close();
