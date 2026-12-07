// アバター改変の流れの操作を、本物のマウス・キーボード入力で確かめる（台本は docs/plans/avatar-editing-test-2026-12-07.md）。
//   node dev/checks/avatar-editing.e2e.mjs [画面=http://localhost:3107] [プロジェクト=salt-avatar-eval]
// 前提: backend と画面が動き、プロジェクトの Unity が使えること（試験用のプロジェクトだけで走らせる）。
// 環境変数: AVATAR（Hierarchy で押すアバターの名前の先頭）・PARAM（その Animator に既にあるパラメーター）・SHOT=<フォルダ>
import { createRequire } from "module";
import fs from "fs";
import assert from "node:assert/strict";
const pwDir = process.env.PW_CORE ?? fs.readdirSync(`${process.env.HOME}/.npm/_npx`).map((d) => `${process.env.HOME}/.npm/_npx/${d}/node_modules/`).find((d) => fs.existsSync(`${d}playwright-core`));
const { chromium } = createRequire(pwDir)("playwright-core");
const FRONT = process.argv[2] ?? "http://localhost:3107";
const PROJECT = process.argv[3] ?? "salt-avatar-eval";
const AVATAR = process.env.AVATAR ?? "Chibi_S";
const PARAM = process.env.PARAM ?? "Grounded";
const MESSAGE = { ja: `同じ名前のパラメーターがすでにあります: ${PARAM}`, en: `A parameter with this name already exists: ${PARAM}` };
const b = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });

/** 既にある名前のパラメーターを足すと、理由が出たまま残り、「閉じる」で消える */
async function operationErrorStays(locale) {
  const { ctx, page, avatar } = await openProject(locale);
  const tab = page.getByRole("tab", { name: /^Animator/ });
  if ((await tab.count()) === 0) {
    const group = page.locator(".dv-groupview").filter({ has: page.getByRole("tab", { name: /^Scene/ }) }).first();
    await group.getByRole("button", { name: /この帯にパネルを追加|Add a panel/ }).first().click();
    await page.getByRole("menuitem", { name: "Animator", exact: true }).click();
  } else await tab.first().click();
  await avatar.click();
  await page.getByRole("tab", { name: /^(Parameters|パラメーター)$/ }).click({ timeout: 120000 });
  const input = page.getByPlaceholder(/^(Name|名前)$/);
  await input.click();
  await page.keyboard.type(PARAM);
  await input.locator("xpath=following-sibling::button[1]").click();
  const alert = page.getByRole("alert").filter({ hasText: MESSAGE[locale] });
  await alert.waitFor({ timeout: 60000 });
  await page.waitForTimeout(5000); // 失敗のあとの読み直しが終わっても残っている
  assert.equal(await alert.count(), 1, "理由が残っている");
  assert.ok(!/予期しない|Unexpected/.test(await alert.innerText()), "理由の分かる失敗を「予期しない」と呼ばない");
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/operation-error-${locale}.png` });
  await alert.getByRole("button", { name: /^(閉じる|Close)$/ }).click();
  assert.equal(await alert.count(), 0, "閉じると消える");
  await ctx.close();
  console.log(`ok operationErrorStays ${locale}`);
}

/** その場で開いたフォルダの中身は、アップロードのあと・開き直したときに読み直される（返事は差し替え。プロジェクトは変えない） */
async function openFoldersReload(locale) {
  const { ctx, page } = await openProject(locale);
  let added = [];
  await page.route((u) => u.pathname === "/api/files" && u.searchParams.get("path") === "Assets/_ubtest", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.entries.push(...added.map((name) => ({ name, path: `Assets/_ubtest/${name}`, type: "file", size: 1 })));
    await route.fulfill({ response: res, json: body });
  });
  await page.route("**/api/files/upload/**", (route) => route.fulfill({ json: { uploadId: "e2e", received: 1, size: 1 } }));
  const list = page.locator('[data-entry-path="Assets"]');
  await list.first().click();
  const row = page.locator('[data-entry-path="Assets/_ubtest"]');
  await row.waitFor({ timeout: 30000 });
  const chevron = row.getByRole("button").first();
  await chevron.click();
  await page.locator('[data-entry-path^="Assets/_ubtest/"]').first().waitFor();
  added = ["e2e_after_upload.png"];
  await page.locator('input[type="file"]').first().setInputFiles({ name: "e2e.png", mimeType: "image/png", buffer: Buffer.from([0]) });
  await page.locator('[data-entry-path="Assets/_ubtest/e2e_after_upload.png"]').waitFor({ timeout: 15000 });
  await chevron.click();
  added = ["e2e_after_reopen.png"];
  await chevron.click();
  await page.locator('[data-entry-path="Assets/_ubtest/e2e_after_reopen.png"]').waitFor({ timeout: 15000 });
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/open-folders-${locale}.png` });
  await ctx.close();
  console.log(`ok openFoldersReload ${locale}`);
}

/** 変換を確定する Enter では保存しない。確定したあとの Enter では保存する（保存の要求は止めるので値は変えない） */
async function inspectorImeEnter() {
  const { ctx, page, avatar } = await openProject("ja");
  await avatar.click();
  const group = page.locator(".dv-groupview").filter({ has: page.getByRole("tab", { name: /^Inspector/ }) }).first();
  await group.getByRole("button", { name: /この帯にパネルを追加|Add a panel/ }).first().click();
  await page.getByRole("menuitem", { name: "プロパティ", exact: true }).click();
  const field = page.locator('input[type="text"][class*="inspectorEditInput"]').first();
  await field.waitFor({ timeout: 60000 });
  const sent = [];
  await page.route("**/api/**", (route) => {
    const r = route.request();
    if (r.method() === "GET" || !/apply-edit|set-values|"edits"/.test(r.postData() ?? "")) return route.fallback();
    sent.push(`${r.method()} ${new URL(r.url()).pathname}`);
    return route.abort();
  });
  await field.click();
  await page.keyboard.press("End");
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "てすと", selectionStart: 3, selectionEnd: 3 });
  await page.evaluate(() => addEventListener("keydown", (e) => (window.__composing = e.isComposing), { capture: true, once: true }));
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => window.__composing), true, "変換中の Enter として届いている");
  await page.waitForTimeout(2000);
  assert.deepEqual(sent, [], "変換中の Enter で保存しない");
  await cdp.send("Input.insertText", { text: "てすと" });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(2000);
  assert.equal(sent.length, 1, `確定後の Enter は保存する: ${sent}`);
  // 足したパネルを閉じる（レイアウトは端末に覚えられるが、この見えないブラウザは捨てる）
  await ctx.close();
  console.log("ok inspectorImeEnter");
}

async function openProject(locale) {
  const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
  await ctx.addCookies([{ name: "unibridge-locale", value: locale, url: FRONT }]);
  const page = await ctx.newPage();
  await page.goto(`${FRONT}/project/${PROJECT}`, { waitUntil: "domcontentloaded" });
  const avatar = page.getByText(AVATAR, { exact: false }).first();
  await avatar.waitFor({ timeout: 300000 });
  return { ctx, page, avatar };
}

// ONLY=名前,名前 で一部だけ走らせる
const checks = { operationErrorStays: ["ja", "en"], openFoldersReload: ["ja", "en"], inspectorImeEnter: ["ja"] };
const run = { operationErrorStays, openFoldersReload, inspectorImeEnter };
try {
  for (const [name, locales] of Object.entries(checks)) {
    if (process.env.ONLY && !process.env.ONLY.split(",").includes(name)) continue;
    for (const locale of locales) await run[name](locale);
  }
} finally {
  await b.close();
}
