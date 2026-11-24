// 読むモードのパネル上の操作（hover・入力・Enter・JS フォーム・本物の POST・Cookie）を試験用の口で確かめる。
// 前提: tofu で read-mode-fixture-server.js が動いている・ssh -L 3120:127.0.0.1:3120 -L 3121:127.0.0.1:3121 で試験用の口へ（scripts/package/tofu/lib-run.ps1）。
//   node dev/tofu/read-mode-panel.mjs   （playwright-core の場所は先頭の createRequire を直す）
import { createRequire } from "module";
const require = createRequire("/home/mooma-0750/.npm/_npx/cbf1b8a072280925/node_modules/");
const { chromium } = require("playwright-core");
const b = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
const page = await (await b.newContext({ viewport: { width: 1400, height: 900 }, locale: "en-US" })).newPage();
const log = (...a) => console.log(...a);
await page.goto("http://localhost:3120/project/salt-avatar", { waitUntil: "domcontentloaded" });
await page.getByRole("tab", { name: /^Browser/ }).first().waitFor({ timeout: 90000 });
await page.getByRole("tab", { name: /^Browser/ }).first().click();
await page.waitForTimeout(1500);
const input = page.locator("input[inputmode=url]").first();
await input.click(); await input.fill("http://127.0.0.1:3190/"); await input.press("Enter");
await page.waitForTimeout(5000);
await page.getByRole("button", { name: /^Read$/ }).first().click();
const iframe = page.locator("iframe[sandbox]").first();
await iframe.waitFor({ timeout: 60000 });
await page.waitForTimeout(3500);
const fr = page.frameLocator("iframe[sandbox]").first();
const text = (sel) => fr.locator(sel).first().innerText().catch(() => "?");
const until = async (fn, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return Date.now() - t0; await page.waitForTimeout(150); } return -1; };

// 1. hover（JS の mouseenter でメニュー）
const hv = fr.locator("#hv");
await hv.hover();
let t = await until(async () => (await fr.locator("#hvmenu").isVisible()));
log("1 hover → メニュー表示:", t >= 0 ? `OK (${t}ms)` : "NG");
await page.mouse.move(5, 5);
t = await until(async () => !(await fr.locator("#hvmenu").isVisible()));
log("1b マウスが外れる → 閉じる:", t >= 0 ? `OK (${t}ms)` : "NG");

// 2. 文字入力（JS の input イベントに反応）
await fr.locator("#t").click();
await page.keyboard.type("hello", { delay: 40 });
t = await until(async () => (await text("#echo")).includes("hello"));
const tv = await fr.locator("#t").inputValue();
const focused = await fr.locator("#t").evaluate((el) => el.ownerDocument.activeElement === el);
log("2 入力 → ページの反応:", t >= 0 ? `OK (${t}ms) echo="${await text("#echo")}"` : "NG echo=" + (await text("#echo")), "| 欄の値:", tv, "| フォーカス維持:", focused);
// 打ち続けても途切れない
await page.keyboard.type(" world", { delay: 60 });
await page.waitForTimeout(2500);
log("2b 続けて打つ →", await fr.locator("#t").inputValue(), "/ echo:", await text("#echo"));

// 3. キー（Enter）
await fr.locator("#k").click();
await page.keyboard.press("Enter");
t = await until(async () => (await text("#keyout")).includes("enter"));
log("3 Enter → ページの反応:", t >= 0 ? `OK (${t}ms)` : "NG " + (await text("#keyout")));

// 4. フォーム（JS の submit で処理）
await fr.locator("#u").fill("alice");
await fr.locator("#p").fill("secret!");
await fr.locator("#lb").click();
t = await until(async () => (await text("#res")).startsWith("login"), 8000);
log("4 JS フォームの送信:", t >= 0 ? `OK (${t}ms) → ${await text("#res")}` : "NG " + (await text("#res")));

// 5. 本物の POST（Cookie も）
await fr.locator("#pu").fill("bob");
await fr.locator("#pp").fill("pw123");
await fr.locator("#rm").check();
await fr.locator("#pb").click();
t = await until(async () => (await text("#r")).startsWith("POSTED"), 12000);
log("5 本物の POST:", t >= 0 ? `OK (${t}ms) → ${await text("#r")}` : "NG " + (await text("body")).slice(0, 80));
// Cookie がサーバーの Chromium に入ったか
await fr.locator("a").first().click().catch(() => {});
t = await until(async () => (await text("#r")).startsWith("COOKIE"), 12000);
log("5b Cookie:", await text("#r"));
await page.screenshot({ path: process.env.S + "/interact.png" });
await b.close();
