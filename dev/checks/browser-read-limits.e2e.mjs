// 読むモードの、サーバーと接続を詰まらせないための上限を確かめる（2026-12-03 のレビューの残り）:
//   (1) 変わり続けるページ（1 秒ごとに数が増える）の自動の取り直しは、幅を送らない（2 台で幅を取り合わない）・
//       操作なしで続くと間が広がる
//   (2) ブラウザのパネルは 6 枚まで。7 枚目は知らせを出して開かない
//   (3) 長いポーリング（/api/browser/state?load=…）は、同時に 2 本まで
//   node dev/fixtures/read-mode-fixture-server.js &   （127.0.0.1:3190。backend と同じ機械で）
//   node dev/checks/browser-read-limits.e2e.mjs [画面=http://localhost:3107] [プロジェクト=batch-flow]
import { createRequire } from "module";
import fs from "fs";
import assert from "node:assert/strict";
const pwDir = process.env.PW_CORE ?? fs.readdirSync(`${process.env.HOME}/.npm/_npx`).map((d) => `${process.env.HOME}/.npm/_npx/${d}/node_modules/`).find((d) => fs.existsSync(`${d}playwright-core`));
const { chromium } = createRequire(pwDir)("playwright-core");
const FRONT = process.argv[2] ?? "http://localhost:3107";
const PROJECT = process.argv[3] ?? "batch-flow";
const b = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
const page = await (await b.newContext({ viewport: { width: 1400, height: 900 }, locale: "ja-JP" })).newPage();

// 取り直しの依頼（幅を送ったか・時刻）と、長いポーリングの同時の本数を数える
const reads = [];
const states = [];
const T = Date.now();
let longNow = 0;
let longMax = 0;
page.on("request", (r) => {
  const u = r.url();
  if (u.includes("/api/browser/readable") && !u.includes("/events") && r.method() === "POST") {
    let body = {};
    try { body = JSON.parse(r.postData() ?? "{}"); } catch {}
    reads.push({ at: Date.now(), width: body.width });
  }
  if (u.includes("/api/browser/state")) states.push(`${((Date.now() - T) / 1000).toFixed(1)}${u.includes("load=") ? "L" : "S"}`);
  if (u.includes("/api/browser/readable/events")) states.push(`${((Date.now() - T) / 1000).toFixed(1)}E:${(r.postData() ?? "").slice(0, 80)}`);
  if (u.includes("/api/browser/readable") && !u.includes("/events") && r.method() === "POST") states.push(`${((Date.now() - T) / 1000).toFixed(1)}R`);
  if (u.includes("/api/browser/state") && u.includes("load=")) {
    longNow++;
    longMax = Math.max(longMax, longNow);
  }
});
const done = (r) => { if (r.url().includes("/api/browser/state") && r.url().includes("load=")) longNow--; };
page.on("requestfinished", done);
page.on("requestfailed", done);

// 混んだ帯では選んでいないタブがアイコンだけになり名前で引けないので、タブの title で引く
await page.goto(`${FRONT}/project/${PROJECT}`, { waitUntil: "domcontentloaded", timeout: 180000 });
const browserTabs = () => page.locator('.dv-tab [title^="ブラウザ"], .dv-tab [title^="Browser"]');
await browserTabs().first().waitFor({ timeout: 90000 });
await browserTabs().first().click();
const panel = page.locator("[class*=browserPanel]").filter({ visible: true }).first();
const input = panel.locator("input[inputmode=url]");
await input.click();
await input.fill("http://127.0.0.1:3190/clock");
await input.press("Enter");
await page.waitForFunction(() => document.querySelector("iframe[sandbox]")?.contentDocument?.getElementById("n"), null, { timeout: 30000 });
// 開いた直後の取り直しが済むまで待ってから、動かさずに 40 秒見る
await page.waitForTimeout(6000);
const t0 = Date.now();
reads.length = 0;
await page.waitForTimeout(40000);
const auto = reads.filter((r) => r.at >= t0);
const gaps = auto.slice(1).map((r, i) => r.at - auto[i].at);
console.log("幅つきの位置:", auto.map((r, i) => (r.width != null ? `${i}:${r.width}` : null)).filter(Boolean).join(" "), "| 状態:", states.filter((x) => !/\dL$/.test(x)).slice(-60).join(" "));
console.log("自動の取り直し:", auto.length, "回 | 幅を送った:", auto.filter((r) => r.width != null).length, "| 間(ms):", gaps.join(","));
assert.ok(auto.length >= 5, "自動の取り直しは続く");
assert.equal(auto.filter((r) => r.width != null).length, 0, "自動の取り直しは幅を送らない");
// 見始める前に広がり始めていることがあるので、回数は決め打ちしない（3 回以上の間で、最後が最初の方の 2 倍以上）
assert.ok(gaps.length >= 3 && gaps[gaps.length - 1] >= 2 * Math.min(...gaps.slice(0, 4)), "操作なしで続くと間が広がる");
assert.ok(Math.max(...gaps) >= 8000, "間は 8 秒を超えるまで広がる（最長 15 秒）");
assert.ok(auto.length <= 20, "40 秒で 20 回を超えない（1.2 秒ごとなら 33 回）");

// ブラウザのパネルを 6 枚まで足す。7 枚目は知らせが出て増えない
const browserCount = () => browserTabs().count();
const add = async () => {
  await page.keyboard.press("Escape");
  const group = page.locator(".dv-groupview").filter({ has: browserTabs().first() }).first();
  await group.getByRole("button", { name: /この帯にパネルを追加|Add a panel/ }).first().click();
  await page.getByRole("menuitem", { name: /^(Browser|ブラウザ)$/ }).first().click();
  await page.waitForTimeout(800);
};
for (let i = 0; i < 10 && (await browserCount()) < 6; i++) await add();
assert.equal(await browserCount(), 6);
await add();
await page.screenshot({ path: process.env.SHOT ?? "/dev/null" }).catch(() => {});
const toastShown = await page.getByText(/ブラウザのパネルは 6 枚まで|Up to 6 browser panels/).first().isVisible();
console.log("7 枚目:", await browserCount(), "枚 | 知らせ:", toastShown);
assert.equal(await browserCount(), 6, "7 枚目は開かない");
assert.ok(toastShown, "知らせが出る");
console.log("長いポーリングの同時の本数（最大）:", longMax);
assert.ok(longMax <= 2, "長いポーリングは 2 本まで");

// 足したパネルを閉じて元に戻す（2 枚目以降）
for (let i = 0; i < 8 && (await browserCount()) > 1; i++) {
  const tabs = browserTabs();
  await tabs.nth((await tabs.count()) - 1).click({ button: "middle" }).catch(() => {});
  await page.waitForTimeout(400);
}
console.log("片付け後:", await browserCount(), "枚");
console.log("browser-read-limits: ok");
await b.close();
