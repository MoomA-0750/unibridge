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
  const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
  await ctx.addCookies([{ name: "unibridge-locale", value: locale, url: FRONT }]);
  const page = await ctx.newPage();
  await page.goto(`${FRONT}/project/${PROJECT}`, { waitUntil: "domcontentloaded" });
  const avatar = page.getByText(AVATAR, { exact: false }).first();
  await avatar.waitFor({ timeout: 300000 });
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

try {
  for (const locale of ["ja", "en"]) await operationErrorStays(locale);
} finally {
  await b.close();
}
