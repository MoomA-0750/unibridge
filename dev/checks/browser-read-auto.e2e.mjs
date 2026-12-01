// 読むモードの「自動で更新」: 入なら、ページの中の変化（1 秒ごとに数が増える）を取り直して出す。切ると止まり「ページが変わりました」が出て、
// 「更新する」で取り直す。
//   node dev/tofu/read-mode-fixture-server.js &   （127.0.0.1:3190。backend と同じ機械で）
//   node dev/checks/browser-read-auto.e2e.mjs [画面=http://localhost:3107] [プロジェクト=batch-flow]
import { createRequire } from "module";
import fs from "fs";
import assert from "node:assert/strict";
const pwDir = process.env.PW_CORE ?? fs.readdirSync(`${process.env.HOME}/.npm/_npx`).map((d) => `${process.env.HOME}/.npm/_npx/${d}/node_modules/`).find((d) => fs.existsSync(`${d}playwright-core`));
const { chromium } = createRequire(pwDir)("playwright-core");
const FRONT = process.argv[2] ?? "http://localhost:3107";
const PROJECT = process.argv[3] ?? "batch-flow";
const b = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
const page = await (await b.newContext({ viewport: { width: 1400, height: 900 }, locale: "ja-JP" })).newPage();
await page.goto(`${FRONT}/project/${PROJECT}`, { waitUntil: "domcontentloaded" });
const tab = page.getByRole("tab", { name: /^(Browser|ブラウザ)/ }).first();
await tab.waitFor({ timeout: 90000 });
await tab.click();
const panel = page.locator("[class*=browserPanel]").filter({ visible: true }).first();
const input = panel.locator("input[inputmode=url]");
await input.click();
await input.fill("http://127.0.0.1:3190/clock");
await input.press("Enter");
const n = () => page.evaluate(() => Number(document.querySelector("iframe[sandbox]")?.contentDocument?.getElementById("n")?.textContent ?? -1));
await page.waitForFunction(() => document.querySelector("iframe[sandbox]")?.contentDocument?.getElementById("n"), null, { timeout: 30000 });
await page.waitForTimeout(3000);
const a0 = await n();
await page.waitForTimeout(5000);
const a1 = await n();
console.log("自動で更新（入）:", a0, "→", a1);
assert.ok(a1 > a0, "入なら数が進む");
await panel.getByLabel(/自動で更新|Auto refresh/).uncheck();
await page.waitForTimeout(2500);
const b0 = await n();
await page.waitForTimeout(4000);
const b1 = await n();
const note = await panel.getByText(/ページが変わりました|The page has changed/).isVisible();
console.log("切:", b0, "→", b1, "| 知らせ:", note);
assert.equal(b1, b0, "切ると止まる");
assert.ok(note, "「ページが変わりました」が出る");
await panel.getByRole("button", { name: /^(更新する|Update)$/ }).click();
await page.waitForTimeout(2000);
const c1 = await n();
console.log("更新する →", c1);
assert.ok(c1 > b1, "押すと取り直す");
await panel.getByLabel(/自動で更新|Auto refresh/).check();
console.log("browser-read-auto: ok");
await b.close();
