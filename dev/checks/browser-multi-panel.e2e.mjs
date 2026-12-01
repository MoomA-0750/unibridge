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
const B2 = "https://ja.wikipedia.org/wiki/VRChat";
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
await openIn(1, B2);
const s0 = await shown(0), s1 = await shown(1);
log("1 枚目:", s0, "\n2 枚目:", s1);
assert.equal(s0.url, A, "1 枚目は A のまま");
assert.equal(s1.url, B2, "2 枚目は B");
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
assert.equal(r1.url, B2);
assert.ok(r0.read && r1.read, "読むモードがパネルごとに残る");
// 読むモードで Ctrl＋クリックしたリンクは、新しいブラウザのパネルで開く（元のパネルは移らない）
{
  const before = await browserTabs().count();
  await browserTabs().nth(0).click();
  await page.waitForTimeout(800);
  const fr = page.locator("[class*=browserPanel]").filter({ visible: true }).first().frameLocator("iframe[sandbox]");
  await fr.locator('a[href="https://news.ycombinator.com/newest"]').first().click({ modifiers: ["Control"] });
  await page.waitForTimeout(6000);
  assert.equal(await browserTabs().count(), before + 1, "パネルが 1 枚増える");
  const vis = page.locator("[class*=browserPanel]").filter({ visible: true }).first();
  const nu = await vis.locator("input[inputmode=url]").inputValue();
  log("新しいパネル:", nu);
  assert.equal(nu, "https://news.ycombinator.com/newest", "新しいパネルがリンク先を開く");
  const s0b = await shown(0);
  assert.equal(s0b.url, A, "元のパネルは移らない");
  await page.waitForTimeout(1500);
}
// RESTART=<backend の src/index.ts のパス>: backend（tsx watch）を起動し直させ、サーバーのページが空に戻っても、パネルごとに最後のページが開き直されること
if (process.env.RESTART) {
  const now = new Date();
  fs.utimesSync(process.env.RESTART, now, now);
  const B = process.env.BACKEND ?? "http://localhost:3001";
  await page.waitForTimeout(4000);
  for (let i = 0; i < 60; i++) {
    const ok = await fetch(`${B}/api/browser/state`).then((r) => r.ok, () => false);
    if (ok) break;
    await page.waitForTimeout(1000);
  }
  const st = await fetch(`${B}/api/browser/state?tab=x`).then((r) => r.json());
  log("起動し直した直後のサーバー:", st.running, st.url);
  // 画面は読み込み直さない（開いたままの画面が自分で開き直す）。NORELOAD を外すと、画面を読み込み直す場合も見る
  if (!process.env.NORELOAD) {
    await page.reload({ waitUntil: "domcontentloaded" });
    await browserTabs().first().waitFor({ timeout: 90000 });
  }
  await page.waitForTimeout(12000);
  const q0 = await shown(0), q1 = await shown(1);
  log("backend を起動し直した後 1 枚目:", q0, "\n2 枚目:", q1);
  assert.equal(q0.url, A, "1 枚目のページを開き直す");
  assert.equal(q1.url, B2, "2 枚目のページを開き直す");
}
log("browser-multi-panel: ok");
await b.close();
