// 読むモードは自動で取り直す（入・切の選択は無い）: ページの中の変化（1 秒ごとに数が増える）を取り直して出す。
// 上の帯は一列（広い画面・狭い画面とも折り返さず、はみ出さない）。「⋮」に文字の大きさ・取り直し・映像との切り替えがある。
// 文字の大きさは 1 行（「−」「今 n%」「＋」が横に並ぶ）で、メニューの項目はどれもアイコン付き。画面からはみ出さない。
//   node dev/fixtures/read-mode-fixture-server.js &   （127.0.0.1:3190。backend と同じ機械で）
//   node dev/checks/browser-read-auto.e2e.mjs [画面=http://localhost:3107] [プロジェクト=batch-flow]
//   SHOT=<フォルダ> を付けると、幅ごとの上の帯とメニューを撮る
import { createRequire } from "module";
import fs from "fs";
import assert from "node:assert/strict";
const pwDir = process.env.PW_CORE ?? fs.readdirSync(`${process.env.HOME}/.npm/_npx`).map((d) => `${process.env.HOME}/.npm/_npx/${d}/node_modules/`).find((d) => fs.existsSync(`${d}playwright-core`));
const { chromium } = createRequire(pwDir)("playwright-core");
const FRONT = process.argv[2] ?? "http://localhost:3107";
const PROJECT = process.argv[3] ?? "batch-flow";
const SHOT = process.env.SHOT;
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
console.log("自動で取り直す:", a0, "→", a1);
assert.ok(a1 > a0, "数が進む");
assert.equal(await panel.getByLabel(/自動で更新|Auto refresh/).count(), 0, "入・切の選択は無い");

// 上の帯が一列か: 見えている子の縦の中心がそろい、帯の中に収まる
const bar = panel.locator("[class*=browserToolbar]");
const rowCheck = () =>
  bar.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const kids = [...el.children].filter((c) => c.getBoundingClientRect().width > 0).map((c) => c.getBoundingClientRect());
    const mids = kids.map((k) => Math.round(k.top + k.height / 2));
    return { height: Math.round(r.height), spread: Math.max(...mids) - Math.min(...mids), overflow: el.scrollWidth - el.clientWidth, right: Math.round(Math.max(...kids.map((k) => k.right)) - r.right), width: Math.round(r.width), n: kids.length };
  });
for (const w of [1400, 800, 390, 320]) {
  await page.setViewportSize({ width: w, height: 800 });
  await page.waitForTimeout(800);
  if (!(await bar.isVisible().catch(() => false))) {
    await page.getByRole("tab", { name: /^(Browser|ブラウザ)/ }).first().click().catch(() => {});
    await page.waitForTimeout(800);
  }
  const c = await rowCheck();
  console.log(`幅 ${w}:`, c);
  assert.ok(c.spread <= 2, `幅 ${w} で一列（縦の中心のずれ ${c.spread}px）`);
  assert.ok(c.height <= 44, `幅 ${w} で帯が一段の高さ（${c.height}px）`);
  assert.ok(c.overflow <= 0 && c.right <= 0, `幅 ${w} ではみ出さない`);
  // パネルが付け直されても（狭い幅で並びが変わる）、アドレス欄に今のページが出ている
  await page.waitForTimeout(1500);
  assert.match(await panel.locator("input[inputmode=url]").inputValue(), /3190\/clock/, `幅 ${w}: アドレス欄に今のページ`);
  if (SHOT) await bar.screenshot({ path: `${SHOT}/bar-${w}.png` });
  await menuCheck(w);
}
// 「⋮」のメニュー: 文字の大きさ（1 行）・取り直し・映像との切り替え・この端末で開く
async function menuCheck(w) {
  await panel.getByRole("button", { name: /^(その他|More)/ }).click();
  for (const re of [/文字を大きくする|Larger text/, /文字を小さくする|Smaller text/, /文字の大きさをリセット|Reset text size/, /リーダー表示を更新|Re-capture/, /映像で見る|Switch to video/, /この端末のブラウザ|this device/]) {
    assert.ok(await page.getByRole("menuitem", { name: re }).isVisible(), `幅 ${w}: メニューに ${re}`);
  }
  for (const re of [/リーダー表示を更新|Re-capture/, /映像で見る|Switch to video/, /この端末のブラウザ|this device/]) {
    assert.ok(await page.getByRole("menuitem", { name: re }).isEnabled(), `幅 ${w}: ${re} を押せる`);
  }
  const m = await page.getByRole("menu").evaluate((menu) => {
    const box = (re) => [...menu.querySelectorAll("[role=menuitem]")].find((b) => re.test(b.getAttribute("aria-label") ?? b.textContent))?.getBoundingClientRect();
    const [minus, value, plus] = [/文字を小さく|Smaller/, /文字の大きさをリセット|Reset text size/, /文字を大きく|Larger/].map(box);
    const mid = (r) => r.top + r.height / 2;
    const rows = [...menu.querySelectorAll(":scope > li")];
    const r = menu.getBoundingClientRect();
    return {
      oneRow: Math.max(mid(minus), mid(value), mid(plus)) - Math.min(mid(minus), mid(value), mid(plus)),
      order: minus.right <= value.left && value.right <= plus.left,
      value: [...menu.querySelectorAll("[role=menuitem]")].find((b) => /文字の大きさをリセット|Reset text size/.test(b.getAttribute("aria-label") ?? ""))?.textContent,
      noIcon: rows.filter((li) => !li.querySelector("svg")).map((li) => li.textContent),
      rows: rows.length,
      inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
      clipped: [...menu.querySelectorAll("[class*=menuBarLabel]")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent),
    };
  });
  console.log(`メニュー 幅 ${w}:`, m);
  assert.ok(m.oneRow <= 2, `幅 ${w}: 「−」「n%」「＋」が 1 行`);
  assert.ok(m.order, `幅 ${w}: 「−」「n%」「＋」の順`);
  assert.match(m.value ?? "", /^\d+%$/, `幅 ${w}: 今の値が出る`);
  assert.equal(m.rows, 4, `幅 ${w}: 4 行（文字の大きさ・取り直し・映像・この端末）`);
  assert.deepEqual(m.noIcon, [], `幅 ${w}: どの行にもアイコン`);
  assert.ok(m.inside, `幅 ${w}: メニューが画面に収まる`);
  assert.deepEqual(m.clipped, [], `幅 ${w}: 項目名が切れない`);
  if (SHOT) await page.screenshot({ path: `${SHOT}/menu-${w}.png` });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
}
// 文字の大きさ: 「＋」で 110%、今の値を押すと 100% に戻る。どちらもメニューは閉じない
await panel.getByRole("button", { name: /^(その他|More)/ }).click();
const zoomValue = () => page.getByRole("menuitem", { name: /文字の大きさをリセット|Reset text size/ });
if ((await zoomValue().textContent()) !== "100%") await zoomValue().click();
assert.ok(await zoomValue().isDisabled(), "100% のときは今の値を押せない");
await page.getByRole("menuitem", { name: /文字を大きくする|Larger text/ }).click();
assert.equal(await zoomValue().textContent(), "110%", "「＋」で 110%");
await zoomValue().click();
assert.equal(await zoomValue().textContent(), "100%", "今の値を押すと 100% に戻る");
assert.ok(await page.getByRole("menu").isVisible(), "文字の大きさを変えてもメニューは閉じない");
// 取り直す: 押すと数が進んだ写しが出る
const r0 = await n();
await page.getByRole("menuitem", { name: /リーダー表示を更新|Re-capture/ }).click();
await page.waitForTimeout(2500);
assert.ok((await n()) > r0, "取り直すと進む");
assert.equal(await page.getByRole("menu").count(), 0, "押すとメニューが閉じる");
console.log("browser-read-auto: ok");
await b.close();
