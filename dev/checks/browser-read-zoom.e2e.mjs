// 読むモードの文字の大きさ（「⋮」の「−」「n%」「＋」の 1 行）を画面で確かめる: iframe を「幅÷倍率」で作って iframe ごと拡大する・サーバーのページと同じ幅で描く・
// 差分で直した後も倍率が残る・スクロールの送り先がずれない。
//   node dev/checks/browser-read-zoom.e2e.mjs [画面=http://localhost:3107] [プロジェクト=batch-flow]
// 前提: backend と画面、試験のページ（node dev/fixtures/read-mode-fixture-server.js → 127.0.0.1:3190）が動いている
import { createRequire } from "module";
import fs from "fs";
import assert from "node:assert/strict";
const pwDir = process.env.PW_CORE ?? fs.readdirSync(`${process.env.HOME}/.npm/_npx`).map((d) => `${process.env.HOME}/.npm/_npx/${d}/node_modules/`).find((d) => fs.existsSync(`${d}playwright-core`));
const { chromium } = createRequire(pwDir)("playwright-core");
const FRONT = process.argv[2] ?? "http://localhost:3107";
const PROJECT = process.argv[3] ?? "batch-flow";
// 同じ URL を開いた別のパネル（サーバーの別の窓）と取り違えないよう、印を付ける
const URL1 = `${process.env.ZOOM_URL ?? "https://ja.wikipedia.org/wiki/VRChat"}?ubzoom=${Date.now()}`;
const log = (...a) => console.log(...a);
const b = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
const ctx = await b.newContext({ viewport: { width: 1400, height: 950 }, locale: "ja-JP" });
const page = await ctx.newPage();
await page.goto(`${FRONT}/project/${PROJECT}`, { waitUntil: "domcontentloaded" });
const tabs = page.getByRole("tab", { name: /^(Browser|ブラウザ)/ });
await tabs.first().waitFor({ timeout: 90000 });
await tabs.first().click();
await page.waitForTimeout(800);
const panel = page.locator("[class*=browserPanel]").filter({ visible: true }).first();
async function open(url) {
  const input = panel.locator("input[inputmode=url]");
  await input.click();
  await input.fill(url);
  await input.press("Enter");
  await page.waitForFunction((u) => [...document.querySelectorAll("[class*=browserPanel]")].some((p) => p.offsetParent && p.querySelector("input[inputmode=url]")?.value === u && p.querySelector("iframe[sandbox]")?.contentDocument?.body?.childElementCount), url, { timeout: 40000 });
  await page.waitForTimeout(2500);
}
const frame = () => panel.locator("iframe[sandbox]");
const state = () => frame().evaluate((f) => { const d = f.contentDocument; const w = f.contentWindow; return { tf: f.style.transform, sw: d.documentElement.scrollWidth, cw: d.documentElement.clientWidth, shown: Math.round(f.getBoundingClientRect().width), stage: f.parentElement.clientWidth, y: w.scrollY }; });
// サーバーのページの幅（サーバーの Chromium に CDP でつなぐ。手元の backend のときだけ）
const port = (() => { try { return fs.readFileSync(`${process.env.HOME}/.unibridge/browser/profile/DevToolsActivePort`, "utf8").split("\n")[0]; } catch { return null; } })();
const sb = port ? await chromium.connectOverCDP(`http://127.0.0.1:${port}`) : null;
const serverPage = (host) => sb?.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes(host));

// 文字の大きさは上の帯の「⋮」のメニューの中（メニューは body の直下に出る）
const more = panel.getByRole("button", { name: /^(その他|More)/ });
const item = (re) => page.getByRole("menuitem", { name: re });
async function menu(fn) {
  await more.click();
  const r = await fn();
  if (await page.getByRole("menu").isVisible().catch(() => false)) await page.keyboard.press("Escape");
  return r;
}
// 今の倍率は 1 行の真ん中のボタン（押すと 100% に戻す。読み上げ名は「文字の大きさを戻す（今 n%）」）に出る
const zoomText = () => menu(async () => (await item(/文字の大きさをリセット|Reset text size/).textContent()).match(/(\d+)%/)?.[0]);
const reset = { click: () => menu(() => item(/文字の大きさをリセット|Reset text size/).click()), textContent: zoomText };
await open(URL1);
if ((await reset.textContent()) !== "100%") { await reset.click(); await page.waitForTimeout(2500); }
const s0 = await state();
log("100%:", s0);
// メニューは開いたまま続けて押せる（押しても閉じない）
await menu(async () => { for (let i = 0; i < 3; i++) await item(/文字を大きくする|Larger text/).click(); });
await page.waitForTimeout(4000);
const s1 = await state();
log("130%:", s1, "表示:", await reset.textContent());
assert.equal(await reset.textContent(), "130%");
assert.equal(s1.tf, "scale(1.3)", "iframe ごと拡大");
assert.ok(Math.abs(s1.cw - s1.stage / 1.3) <= 2, `中のページの幅は パネル÷倍率（${s1.cw} ≒ ${s1.stage}/1.3）`);
assert.ok(Math.abs(s1.shown - s1.stage) <= 2, "見た目の幅はパネルの幅");
assert.ok(s1.sw <= s1.cw + 2, `横にはみ出さない（scrollWidth ${s1.sw} ≤ clientWidth ${s1.cw}）`);
const sp = serverPage(new URL(URL1).search);
if (sp) {
  const vw = await sp.evaluate(() => innerWidth);
  log("サーバーのページの幅:", vw, "中のページの幅:", s1.cw);
  assert.ok(Math.abs(vw - s1.cw) <= 20, "サーバーと中のページが同じ幅で描く（メディアクエリが同じ）");
  // スクロールの送り先: 画面で下げた位置と、サーバーのページの位置（CSS px）が合う
  await frame().evaluate((f) => f.contentWindow.scrollTo(0, 1300));
  await page.waitForTimeout(1500);
  const fy = await frame().evaluate((f) => { const w = f.contentWindow; const el = w.document.elementFromPoint(40, 5); return { y: w.scrollY, ubn: el?.closest("[data-ubn]")?.getAttribute("data-ubn") }; });
  const sy = await sp.evaluate(() => scrollY);
  log("画面の scrollY:", fy.y, "サーバーの scrollY:", sy);
  assert.ok(Math.abs(sy - fy.y) <= 40, "スクロールの位置が同じ");
}
// 差分で直した後も倍率が残る（試験のページの /clock は 1 秒ごとに中身が変わる）
await open("http://127.0.0.1:3190/clock");
const c1 = await state();
await page.waitForTimeout(5000);
const c2 = await state();
log("clock:", c1, c2);
assert.equal(c2.tf, "scale(1.3)", "差分の後も倍率が残る");
// 戻す
await reset.click();
await page.waitForTimeout(1500);
assert.equal(await reset.textContent(), "100%");
assert.equal((await state()).tf, "", "100% に戻る");
await b.close();
console.log("browser-read-zoom: ok");
process.exit(0);
