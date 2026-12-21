// アバター改変の流れの操作を、本物のマウス・キーボード入力で確かめる（台本は docs/plans/avatar-editing-test-2026-12-07.md）。
//   node dev/checks/avatar-editing.e2e.mjs [画面=http://localhost:3107] <試験用プロジェクトID>
// 前提: backend と画面が動き、プロジェクトの Unity が使えること（試験用のプロジェクトだけで走らせる）。
// 環境変数: AVATAR（Hierarchy で押すアバターの名前の先頭）・PARAM（その Animator に既にあるパラメーター）・SHOT=<フォルダ>
import { createRequire } from "module";
import fs from "fs";
import os from "os";
import assert from "node:assert/strict";
const pwDir = process.env.PW_CORE ?? fs.readdirSync(`${process.env.HOME}/.npm/_npx`).map((d) => `${process.env.HOME}/.npm/_npx/${d}/node_modules/`).find((d) => fs.existsSync(`${d}playwright-core`));
const { chromium } = createRequire(pwDir)("playwright-core");
const FRONT = process.argv[2] ?? "http://localhost:3107";
const PROJECT = process.argv[3];
if (!PROJECT) throw new Error("Specify a disposable test project ID");
const AVATAR = process.env.AVATAR ?? "Avatar";
const PARAM = process.env.PARAM ?? "Grounded";
const TAIL = process.env.TAIL ?? "Tail";
const EXPRESSION_MENU = process.env.EXPRESSION_MENU ?? "ExpressionMenu.asset";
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

/** 低い画面でも Scene の「表示」のメニューは画面の中に収まり、いちばん下の項目まで押せる */
async function sceneViewMenuFits(locale) {
  const { ctx, page } = await openProject(locale, { width: 800, height: 600 });
  await page.getByRole("button", { name: /^(Scene の表示|表示|Scene view|View)$/ }).filter({ has: page.locator("svg") }).first().click();
  const menu = page.locator('[class*="sceneViewMenu"][role="dialog"]');
  await menu.waitFor();
  const box = await menu.boundingBox();
  const frame = await page.locator('[data-shortcut-scope="scene"]').first().boundingBox();
  assert.ok(box.y + box.height <= frame.y + frame.height, `Scene の枠の中に収まる: ${box.y + box.height} / ${frame.y + frame.height}`);
  // 人と同じくメニューの上でホイールを回して下まで送る（枠ごと動いてはいけない）
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.wheel(0, 2000);
  await page.waitForTimeout(500);
  const last = menu.locator("input, select").last();
  const lb = await last.boundingBox();
  assert.ok(lb.y >= box.y && lb.y + lb.height <= box.y + box.height, "いちばん下の項目がメニューの中に見える");
  await page.mouse.click(lb.x + lb.width / 2, lb.y + lb.height / 2);
  assert.equal(await last.evaluate((el) => document.activeElement === el), true, "押せる");
  assert.equal((await menu.boundingBox()).y, box.y, "枠は動かない");
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/scene-view-menu-${locale}.png` });
  await ctx.close();
  console.log(`ok sceneViewMenuFits ${locale}`);
}

/** Files の Prefab を Scene の映像の上へドラッグすると、置く頼みが出る（頼みは止めるのでシーンは変えない） */
async function dropPrefabOnScene() {
  const { ctx, page } = await openProject("ja");
  const sent = [];
  await page.route("**/api/**", (route) => {
    const r = route.request();
    if (r.method() !== "POST" || !/"add-prefab".*pearl_drop_snow/.test(r.postData() ?? "")) return route.fallback();
    sent.push(r.postData());
    return route.abort();
  });
  await page.getByPlaceholder("名前で探す").first().fill("pearl_drop_snow");
  const row = page.locator('[data-entry-path$="pearl_drop_snow.prefab"]').first();
  await row.waitFor({ timeout: 60000 });
  const from = await row.boundingBox();
  const viewport = page.locator('[class*="previewViewport"]').first();
  const to = await viewport.boundingBox();
  await page.mouse.move(from.x + 60, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 20 });
  assert.equal(await viewport.getAttribute("data-asset-over"), "", "落とせる所が光る");
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/drop-on-scene.png` });
  await page.mouse.up();
  await page.waitForTimeout(3000);
  assert.equal(sent.length, 1, `置く頼みが1つ出る: ${sent}`);
  await ctx.close();
  console.log("ok dropPrefabOnScene");
}

/** 拡大率 125% 相当の幅でも、Inspector の欄の右端がパネルの外に出ない */
async function inspectorFitsNarrow() {
  const { ctx, page, avatar } = await openProject("ja", { width: 1200, height: 760 });
  await avatar.click();
  const panel = page.locator(".dv-groupview").filter({ has: page.getByRole("tab", { name: /^Inspector/ }) }).first();
  await panel.getByText("Transform", { exact: true }).first().waitFor({ timeout: 200000 });
  await page.waitForTimeout(8000);
  const pb = await panel.boundingBox();
  const over = await panel.evaluate((el, right) => [...el.querySelectorAll("input, select")].filter((c) => c.offsetParent && c.getBoundingClientRect().width > 0 && c.getBoundingClientRect().right > right + 1).length, pb.x + pb.width);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/inspector-narrow.png` });
  assert.equal(over, 0, "パネルの外に出た欄がある");
  await ctx.close();
  console.log("ok inspectorFitsNarrow");
}

/** Files のサムネイルが壊れた絵にならず、Space のプレビューに絵が出る */
async function thumbnailsLoad() {
  const { ctx, page } = await openProject("ja");
  await page.getByPlaceholder("名前で探す").first().fill("pearl_drop_snow");
  const row = page.locator('[data-entry-path$="pearl_drop_snow.prefab"]').first();
  await row.waitFor({ timeout: 60000 });
  const img = row.locator("img").first();
  await img.waitFor({ timeout: 90000 });
  await page.waitForTimeout(2000);
  assert.ok(await img.evaluate((el) => el.complete && el.naturalWidth > 0), `絵が読めている: ${await img.getAttribute("src")}`);
  await row.click();
  await page.keyboard.press("Space");
  await page.waitForTimeout(1500);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/quick-look.png` });
  const broken = await page.evaluate(() => [...document.images].filter((i) => i.offsetParent && i.complete && i.naturalWidth === 0 && i.src.includes("/api/files/")).map((i) => i.src));
  assert.deepEqual(broken, [], "壊れた絵がある");
  await ctx.close();
  console.log("ok thumbnailsLoad");
}

/** Hierarchy の ↓ は選択も移る（Delete の確認はその物の名前） */
async function hierarchyArrows() {
  const { ctx, page, avatar } = await openProject("ja");
  await avatar.click();
  const selected = () => page.locator('[class*="hierarchyRowSelected"]').allInnerTexts();
  await page.waitForTimeout(1000);
  const before = await selected();
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(1500);
  const after = await selected();
  assert.equal(after.length, 1);
  assert.notDeepEqual(after, before, "選択が移る");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), after[0].trim(), "焦点と選択が同じ行");
  await ctx.close();
  console.log("ok hierarchyArrows");
}

/** Files の矢印キーで選択が移り、リストの → でフォルダが開く。名前の欄を Esc でやめたあともキーが効く */
async function filesArrows() {
  const { ctx, page } = await openProject("ja");
  const row = (p) => page.locator(`li[data-entry-path="${p}"]`);
  await row("Assets").getByRole("button").last().click();
  const sub = row("Assets/_ubtest");
  await sub.waitFor();
  const paths = await page.locator("li[data-entry-path]").evaluateAll((els) => els.map((e) => e.dataset.entryPath));
  await page.locator('[data-shortcut-scope="project"]').focus();
  const selected = () => page.locator('li[data-entry-path][class*="fileRowOn"]').evaluateAll((els) => els.map((e) => e.dataset.entryPath));
  await page.keyboard.press("ArrowDown");
  assert.deepEqual(await selected(), [paths[0]]);
  while ((await selected())[0] !== "Assets/_ubtest") await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  await page.locator('li[data-entry-path^="Assets/_ubtest/"]').first().waitFor();
  await page.keyboard.press("ArrowDown");
  const child = (await selected())[0];
  assert.ok(child.startsWith("Assets/_ubtest/"), `中の行へ移る: ${child}`);
  await page.keyboard.press("F2");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  await page.keyboard.press("F2");
  await page.locator('li[data-entry-path] input').waitFor({ timeout: 3000 });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  await page.keyboard.press("ArrowLeft");
  assert.deepEqual(await selected(), ["Assets/_ubtest"], "← で親へ");
  await ctx.close();
  console.log("ok filesArrows");
}

/** ☰ の子メニューは押しても開いたまま。☰・ビルド対象は Esc で閉じる。＋のメニューは矢印キーで移れる */
async function menusByKeys(locale) {
  const { ctx, page } = await openProject(locale);
  const menus = page.getByRole("menu");
  await page.locator("header").getByRole("button").first().click();
  const go = page.getByRole("menuitem", { name: "GameObject", exact: true });
  await go.click();
  await page.waitForTimeout(300);
  assert.equal(await go.getAttribute("aria-expanded"), "true", "押しても開いたまま");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  assert.equal(await menus.count(), 0, "Esc で閉じる（☰）");
  await page.locator("header").getByRole("button", { name: /^(PC|Quest|Android|iOS|ビルド対象|Build target)/ }).first().click();
  await menus.first().waitFor();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  assert.equal(await menus.count(), 0, "Esc で閉じる（ビルド対象）");
  const plus = page.getByRole("button", { name: /^(作成|Create)$/ }).first();
  await plus.click();
  await menus.first().waitFor();
  const focused = () => page.evaluate(() => `${document.activeElement?.getAttribute("role")}:${document.activeElement?.textContent}`);
  const first = await focused();
  assert.ok(first.startsWith("menuitem:"), `開いたら項目へ焦点: ${first}`);
  await page.keyboard.press("ArrowDown");
  assert.notEqual(await focused(), first, "↓ で次の項目へ");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  assert.equal(await plus.evaluate((el) => document.activeElement === el), true, "閉じたら「＋」へ戻る");
  await ctx.close();
  console.log(`ok menusByKeys ${locale}`);
}

/** 起き直した直後の「見つかりません」は Inspector に出さず自分で差し直す。ずっと無いときも内部の ID は出さない（返事は差し替え） */
async function inspectorRetargets(locale) {
  const { ctx, page, avatar } = await openProject(locale);
  await page.getByRole("tab", { name: /^Inspector/ }).first().waitFor();
  let failures = 2;
  let calls = 0;
  const id = "GlobalObjectId_V1-2-0000-1-2";
  await page.route("**/api/editor-windows/*/target*", (route) => {
    calls++;
    if (failures-- <= 0) return route.fallback();
    return route.fulfill({ status: 400, json: { error: `GameObject not found: ${id}`, code: "unity.windows.gameobject_not_found", params: { id } } });
  });
  const panel = page.locator(".dv-groupview").filter({ has: page.getByRole("tab", { name: /^Inspector/ }) }).first();
  await page.waitForTimeout(3000);
  await avatar.click();
  await page.waitForTimeout(500);
  assert.equal(await panel.getByRole("alert").count(), 0, "差し直している間はエラーを出さない");
  await panel.getByText("Transform", { exact: true }).first().waitFor({ timeout: 200000 });
  assert.ok(calls >= 3, `自分で差し直す: ${calls}`);
  await panel.locator('[class*="windowStale"][inert]').waitFor({ state: "detached", timeout: 60000 }); // 差し直せたら押せる
  failures = 100;
  await page.getByText("Armature", { exact: false }).first().click();
  const alert = panel.getByRole("alert");
  await alert.waitFor({ timeout: 60000 });
  assert.ok(!(await alert.innerText()).includes("GlobalObjectId"), "内部の ID を出さない");
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/inspector-missing-${locale}.png` });
  await ctx.close();
  console.log(`ok inspectorRetargets ${locale}`);
}

/** 右クリックのメニューをキーで選んで Enter: 下の一覧（フォルダを開く）でなく項目が動く。名前の欄は Esc でやめる */
async function filesMenuEnter() {
  const { ctx, page } = await openProject("ja");
  await page.locator('[data-entry-path="Assets"]').first().dblclick();
  const folder = page.locator('[data-entry-path="Assets/_ubtest"]');
  await folder.waitFor({ timeout: 60000 });
  await folder.click({ button: "right" });
  const rename = page.getByRole("menuitem", { name: /^名前を変更/ });
  await rename.waitFor();
  await rename.focus();
  await page.keyboard.press("Enter");
  await page.locator('input[value="_ubtest"]').waitFor({ timeout: 10000 });
  await page.keyboard.press("Escape");
  await folder.waitFor();
  await ctx.close();
  console.log("ok filesMenuEnter");
}

/** 「＋」と右クリックの Create Empty（要求は止めるのでシーンは変えない）・検索を消しても選んだ行が見える・左の木の右クリック */
async function createEmptySearchTree(locale) {
  const { ctx, page } = await openProject(locale);
  const sent = [];
  await page.route("**/api/**", (route) => {
    const r = route.request();
    if (r.method() !== "POST" || !/create-empty/.test(r.postData() ?? "")) return route.fallback();
    sent.push(JSON.parse(r.postData()));
    return route.abort();
  });
  await page.getByRole("button", { name: /^(作成|Create)$/ }).first().click();
  await page.getByRole("menuitem", { name: /^Create Empty/ }).click();
  await page.waitForTimeout(2000);
  const row = page.locator("[data-node-id]", { hasText: AVATAR }).first();
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Create Empty/ }).click();
  await page.waitForTimeout(2000);
  const parents = sent.map((b) => b.parentId ?? b.opts?.parentId ?? "");
  assert.equal(sent.length, 2, `作る頼みが2つ: ${JSON.stringify(sent)}`);
  assert.equal(parents[0], "", "「＋」はいちばん上");
  assert.ok(parents[1], "右クリックは子");
  const search = page.getByPlaceholder(/^(検索|Search)$/).first();
  await search.click();
  await page.keyboard.type("Hips");
  await page.locator("[data-node-id]", { hasText: /^Hips$/ }).first().click();
  await search.fill("");
  await page.waitForTimeout(1000);
  const selected = page.locator('[class*="hierarchyRowSelected"]').first();
  const box = await selected.boundingBox();
  const panel = await page.locator(".dv-groupview").filter({ has: page.getByRole("tab", { name: /^Hierarchy/ }) }).first().boundingBox();
  assert.ok(box && box.y >= panel.y && box.y + box.height <= panel.y + panel.height, `選んだ行が見える: ${JSON.stringify(box)}`);
  await page.locator('[class*="fileTreePane"]').getByRole("button", { name: "Assets" }).last().click({ button: "right" });
  await page.getByRole("menuitem", { name: /^(新規作成|Create)$/ }).last().waitFor({ timeout: 5000 });
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/tree-menu-${locale}.png` });
  await ctx.close();
  console.log(`ok createEmptySearchTree ${locale}`);
}

/** 複数のファイルを選んで・OS から運んで送れる。同じ名前があれば聞く。受け口の外に落としても画面は替わらない（送る要求は差し替え） */
async function uploadFiles(locale) {
  const { ctx, page } = await openProject(locale);
  const started = [];
  await page.route("**/api/files/upload/**", (route) => {
    const r = route.request();
    if (r.url().endsWith("/start")) started.push(r.postDataJSON().path);
    return route.fulfill({ json: { uploadId: "e2e", received: 1, size: 1 } });
  });
  const row = (p) => page.locator(`li[data-entry-path="${p}"]`);
  await row("Assets").getByRole("button").last().click();
  await row("Assets/_ubtest").getByRole("button").last().click();
  await row("Assets/_ubtest/ubA_blue.png").waitFor();
  const png = (name) => ({ name, mimeType: "image/png", buffer: Buffer.from([0]) });
  await page.locator('input[type="file"][multiple]').first().setInputFiles([png("e2e_one.png"), png("e2e_two.png")]);
  await page.waitForTimeout(2000);
  assert.deepEqual(started, ["Assets/_ubtest/e2e_one.png", "Assets/_ubtest/e2e_two.png"]);
  // OS からのドラッグ（ブラウザの入力として送る）
  const dir = fs.mkdtempSync(`${os.tmpdir()}/ub-e2e-`);
  const files = ["e2e_drop.png", "ubA_blue.png"].map((n) => `${dir}/${n}`);
  for (const f of files) fs.writeFileSync(f, "x");
  const cdp = await ctx.newCDPSession(page);
  const drop = async (box) => {
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2, data: { items: [], files, dragOperationsMask: 1 } };
    for (const type of ["dragEnter", "dragOver", "drop"]) await cdp.send("Input.dispatchDragEvent", { type, ...at });
    await page.waitForTimeout(1500);
  };
  try {
    started.length = 0;
    await drop(await page.locator('[class*="fileContentPane"]').first().boundingBox());
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor();
    assert.ok((await dialog.innerText()).includes("ubA_blue.png"), "同じ名前を挙げて聞く");
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/upload-replace-${locale}.png` });
    await dialog.getByRole("button", { name: /^(キャンセル|Cancel)$/ }).click();
    assert.deepEqual(started, [], "キャンセルなら送らない");
    await drop(await page.locator('[class*="fileContentPane"]').first().boundingBox());
    await dialog.getByRole("button", { name: /^(置き換える|Replace)$/ }).click();
    await page.waitForTimeout(2000);
    assert.deepEqual(started, ["Assets/_ubtest/e2e_drop.png", "Assets/_ubtest/ubA_blue.png"]);
    const url = page.url();
    await drop(await page.locator('[class*="previewViewport"]').first().boundingBox());
    assert.equal(page.url(), url, "受け口の外に落としても画面は替わらない");
    assert.equal(ctx.pages().length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await ctx.close();
  console.log(`ok uploadFiles ${locale}`);
}

/** タブを運んで分け、閉じると、ほかの枠の幅は変わらず元に戻る。小さい窓でも Hierarchy の幅は名前が読める分を保つ */
async function paneWidths() {
  {
    const { ctx, page } = await openProject("ja", { width: 1000, height: 633 });
    await page.waitForTimeout(3000);
    const box = await page.locator(".dv-groupview").filter({ has: page.getByRole("tab", { name: /^Hierarchy/ }) }).first().boundingBox();
    assert.ok(box.width >= 200, `Hierarchy の幅: ${box.width}`);
    await ctx.close();
  }
  const { ctx, page } = await openProject("ja");
  await page.waitForTimeout(3000);
  // 切れていて（…）、見えている幅が数文字に満たない名前
  const unreadable = () => tree.evaluate((u) => [...u.querySelectorAll('[class*="hierarchyNameText"]')].filter((n) => n.scrollWidth > n.clientWidth && n.clientWidth < 32).map((n) => n.textContent));
  const before = await widths();
  const from = await page.getByRole("tab", { name: /^AI/ }).boundingBox();
  const to = await page.locator(".dv-groupview").filter({ has: page.getByRole("tab", { name: /^Scene/ }) }).first().boundingBox();
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width - 30, to.y + to.height / 2, { steps: 25 });
  await page.mouse.up();
  await page.waitForTimeout(1000);
  const split = await widths();
  assert.equal(split.length, before.length + 1, "分かれた");
  assert.equal(split[0], before[0], "左は変わらない");
  const claude = page.locator(".dv-tab", { hasText: "AI" }).first();
  await claude.hover();
  await claude.locator("svg").last().click();
  await page.waitForTimeout(1000);
  const closed = await widths();
  assert.ok(closed.length === before.length && closed.every((w, i) => Math.abs(w - before[i]) <= 4), `元の幅に戻る: ${before} / ${closed}`);
  await ctx.close();
  console.log("ok paneWidths");
}

/** Unity の窓のパネルを開いても、同じ型の窓を開く要求は1回（要求は差し替え。Unity に窓は開かない） */
async function oneToolWindow() {
  const { ctx, page } = await openProject("ja");
  const opens = [];
  const made = [];
  await page.route((u) => /^\/api\/editor-windows(\/open)?$/.test(u.pathname), async (route) => {
    const r = route.request();
    if (r.method() === "GET") {
      await new Promise((res) => setTimeout(res, 800));
      return route.fulfill({ json: { items: made } });
    }
    const type = r.postDataJSON().type;
    if (type.includes("Lighting")) opens.push(type);
    made.push({ id: -999999 - made.length, type, title: "Lighting", capturable: true, width: 400, height: 300 });
    return route.fulfill({ json: made.at(-1) });
  });
  const group = page.locator(".dv-groupview").filter({ has: page.getByRole("tab", { name: /^Scene/ }) }).first();
  await group.getByRole("button", { name: /この帯にパネルを追加|Add a panel/ }).first().click();
  await page.getByRole("menuitem", { name: "Lighting", exact: true }).click();
  await page.waitForTimeout(4000);
  assert.equal(opens.length, 1, `開く要求: ${opens}`);
  await ctx.close();
  console.log("ok oneToolWindow");
}

/** 細い幅・英語でも、Scene の道具は 1 段・Files の選択欄は文字が読める・Inspector の鍵は 1 段目・Animator の名前は切れない */
async function layoutsFit() {
  const one = await openProject("ja", { width: 390, height: 844 });
  const rows = await one.page.locator('[class*="previewOverlayTop"] button').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2)));
  assert.ok(Math.max(...rows) - Math.min(...rows) <= 4, `Scene の道具は 1 段: ${rows}`);
  await one.ctx.close();

  const { ctx, page, avatar } = await openProject("en", { width: 1024, height: 700 });
  const select = page.locator('[class*="fileBrowserToolbar"] select').nth(1);
  await select.waitFor();
  assert.ok((await select.boundingBox()).width >= 70, `表示の選択欄が潰れない: ${(await select.boundingBox()).width}`);
  await avatar.click();
  const lock = page.locator('[class*="windowTabLock"] button');
  await lock.waitFor({ timeout: 60000 });
  const first = page.locator('[class*="windowTabHead"] button').first();
  assert.ok(Math.abs((await lock.boundingBox()).y - (await first.boundingBox()).y) <= 8, "鍵は 1 段目");
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/layouts-en1024.png` });
  const group = page.locator(".dv-groupview").filter({ has: page.getByRole("tab", { name: /^Scene/ }) }).first();
  await group.getByRole("button", { name: /Add a panel/ }).first().click();
  await page.getByRole("menuitem", { name: "Animator", exact: true }).click();
  await avatar.click();
  await page.getByRole("tab", { name: /^Parameters$/ }).click({ timeout: 120000 });
  const names = page.locator('li[class*="animParam"] [class*="animListName"]');
  await names.first().waitFor({ timeout: 60000 });
  const cut = await names.evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent));
  assert.deepEqual(cut, [], "パラメーターの名前が切れない");
  await ctx.close();
  console.log("ok layoutsFit");
}

/** Inspector の「Add Component」は開くとすぐ打て、打つそばから絞り込み、Enter でいちばん上を足す（足す要求は止める） */
async function addComponentPopup(locale) {
  const { ctx, page, avatar } = await openProject(locale);
  const sent = [];
  await page.route("**/api/**", (route) => {
    const r = route.request();
    if (r.method() !== "POST" || !/"add-component"/.test(r.postData() ?? "")) return route.fallback();
    sent.push(r.postData());
    return route.abort();
  });
  await avatar.click();
  const button = page.locator(".dv-groupview").filter({ has: page.getByRole("tab", { name: /^Inspector/ }) }).first().getByText("Add Component").first();
  await button.click({ timeout: 120000 });
  const dialog = page.getByRole("dialog", { name: "Add Component" });
  await dialog.getByRole("textbox").waitFor();
  await page.keyboard.type("box col");
  const first = dialog.locator("[data-component-item]").first();
  await first.waitFor({ timeout: 120000 });
  assert.match(await first.innerText(), /^Box Collider/, "打つそばから絞り込む");
  assert.equal(await dialog.getByRole("alert").count(), 0, "一覧の用意で失敗を出さない");
  await page.keyboard.press("ArrowDown");
  assert.equal(await first.evaluate((el) => document.activeElement === el), true, "↓で候補へ");
  await page.keyboard.press("Escape");
  assert.equal(await dialog.count(), 0, "Esc で閉じる");
  await button.click();
  await page.keyboard.type("box col");
  await first.waitFor();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(2000);
  assert.equal(sent.length, 1, `Enter で足す: ${sent}`);
  assert.match(sent[0], /BoxCollider/);
  await ctx.close();
  console.log(`ok addComponentPopup ${locale}`);
}

/** コンポーネントの ⋮ と見出しの右クリックで「取り外す」が出る（取り外す要求は止める） */
async function componentMenu(locale) {
  const { ctx, page, avatar } = await openProject(locale);
  const sent = [];
  await page.route("**/api/**", (route) => {
    const r = route.request();
    if (r.method() !== "POST" || !/"remove-component"/.test(r.postData() ?? "")) return route.fallback();
    sent.push(r.postData());
    return route.abort();
  });
  await avatar.click();
  const insp = page.locator(".dv-groupview").filter({ has: page.getByRole("tab", { name: /^Inspector/ }) }).first();
  const kebab = insp.getByRole("button", { name: /^(コンポーネントのメニュー|Component menu)$/ }).first();
  await kebab.click({ timeout: 120000 });
  await page.getByRole("menuitem", { name: /^(取り外す|Remove)/ }).waitFor();
  await page.keyboard.press("Escape");
  await insp.getByText("Animator", { exact: true }).last().click({ button: "right" });
  await page.getByRole("menuitem", { name: /^(取り外す|Remove)/ }).click();
  await page.waitForTimeout(2000);
  assert.equal(sent.length, 1, `取り外す要求: ${sent}`);
  assert.match(sent[0], /Animator/);
  await ctx.close();
  console.log(`ok componentMenu ${locale}`);
}

/** Files の物を Inspector の欄の上へ運ぶと、その欄だけが光る（落とさずに戻すのでシーンは変えない） */
async function dragFieldHighlight() {
  const { ctx, page, avatar } = await openProject("ja");
  await avatar.click();
  const field = page.locator("[data-unity-drop]").first();
  await field.waitFor({ timeout: 120000 });
  await page.getByPlaceholder("名前で探す").first().click();
  await page.keyboard.type(".mat");
  const row = page.locator('[data-entry-path$=".mat"]').first();
  await row.waitFor({ timeout: 60000 });
  const from = await row.boundingBox();
  const to = await field.boundingBox();
  await page.mouse.move(from.x + 60, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 90, from.y - 30, { steps: 5 });
  await page.mouse.move(to.x + 20, to.y + to.height / 2, { steps: 15 });
  assert.equal(await page.locator("[data-asset-field-over]").count(), 1, "指している欄に印が付く");
  await page.mouse.move(from.x + 60, from.y + from.height / 2, { steps: 10 });
  assert.equal(await page.locator("[data-asset-field-over]").count(), 0, "離れたら消える");
  await page.mouse.up();
  await ctx.close();
  console.log("ok dragFieldHighlight");
}

/** ◉ の選ぶ窓は開くとすぐ検索欄に打てて、打っても閉じず、Esc で閉じる（選ばないのでシーンは変えない） */
async function objectPicker() {
  const { ctx, page, avatar } = await openProject("ja");
  await avatar.click();
  const field = page.locator("[data-unity-drop]").first();
  await field.getByRole("button", { name: "選ぶ" }).click({ timeout: 120000 });
  const dialog = page.getByRole("dialog");
  const search = dialog.getByRole("textbox").first();
  await search.waitFor({ timeout: 60000 });
  await page.waitForTimeout(1000);
  assert.equal(await dialog.locator('[class*="nativeTabOn"]').count(), 1, "Assets／Scene の開いている方に印がある");
  await page.keyboard.type("zzz");
  await page.waitForTimeout(5000); // Unity へ送って撮り直すまで
  assert.equal(await dialog.count(), 1, "打っても閉じない");
  assert.equal(await search.inputValue(), "zzz", "打った字が残る");
  // Unity は検索語を覚えるので、空に戻しておく
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(3000);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached", timeout: 30000 });
  await ctx.close();
  console.log("ok objectPicker");
}

/** Scene の映像が始まる。配信を読む Worker が読み込みで落ちない（落ちると静止画のまま・「開始しています…」が残った） */
async function sceneStreamStarts() {
  const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
  await ctx.addCookies([{ name: "unibridge-locale", value: "ja", url: FRONT }]);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${FRONT}/project/${PROJECT}`, { waitUntil: "domcontentloaded" });
  // 見ている向きを送る要求は、配信の見出し（hello）が読めたあとにだけ出る
  await page.waitForRequest((r) => r.method() === "POST" && /\/api\/preview\/stream\/[0-9a-f-]+/.test(r.url()), { timeout: 300000 });
  await page.getByText("ストリームを開始しています…").waitFor({ state: "hidden", timeout: 60000 });
  assert.deepEqual(errors, [], "ページと Worker にエラーが無い");
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/scene-stream.png` });
  await ctx.close();
  console.log("ok sceneStreamStarts");
}

/** 覚えた視点で開き直したあと「フレームに合わせる」を押し、すぐドラッグ・ホイールしても操作が捨てられない */
async function sceneFrameThenMove() {
  const { ctx, page } = await openProject("ja");
  const vp = page.locator('[class*="previewViewport"]').first();
  const frame = page.getByRole("button", { name: "フレームに合わせる" });
  const stream = () => page.waitForRequest((r) => r.method() === "POST" && /\/api\/preview\/stream\/[0-9a-f-]+/.test(r.url()), { timeout: 300000 });
  await stream();
  await page.waitForTimeout(5000);
  const r = await vp.boundingBox();
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  const drag = async () => {
    await page.mouse.move(cx + 200, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 80, cy, { steps: 8 });
    await page.mouse.up();
  };
  for (const [name, move] of [["drag", drag], ["wheel", async () => { await page.mouse.move(cx, cy); await page.mouse.wheel(0, 500); }]]) {
    await drag();
    await page.waitForTimeout(1500); // 視点を覚えるのを待つ
    const opened = stream();
    await page.reload();
    await opened;
    await page.waitForTimeout(5000);
    await frame.click();
    await move();
    await page.waitForTimeout(6000);
    assert.equal(await frame.count(), 1, `${name}: 自動の構図から動いている（戻すボタンが出ている）`);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/frame-then-${name}.png` });
    await frame.click();
    await page.waitForTimeout(3000);
  }
  await ctx.close();
  console.log("ok sceneFrameThenMove");
}

/** F で寄せたあと「フレームに合わせる」で全体に戻すと、「寄せています」の注意が消える */
async function sceneFocusNoteClears() {
  const { ctx, page } = await openProject("ja");
  await page.waitForTimeout(5000);
  await page.getByText(TAIL, { exact: true }).first().click();
  await page.waitForTimeout(3000);
  await page.keyboard.press("f");
  const note = page.getByText(`「${TAIL}」に寄せています`, { exact: false });
  await note.waitFor({ timeout: 60000 });
  await page.getByRole("button", { name: "フレームに合わせる" }).click();
  await note.waitFor({ state: "hidden", timeout: 10000 });
  await ctx.close();
  console.log("ok sceneFocusNoteClears");
}

/** 細い Hierarchy の深い階層でも名前が読める幅が残り、足りなければ横に送れる。浅い行ははみ出さない */
async function hierarchyDeepNames() {
  const { ctx, page } = await openProject("ja");
  await page.waitForTimeout(5000);
  const tree = page.locator('ul[class*="hierarchyRoot"]').first();
  // 切れていて（…）、見えている幅が数文字に満たない名前
  const unreadable = () => tree.evaluate((u) => [...u.querySelectorAll('[class*="hierarchyNameText"]')].filter((n) => n.scrollWidth > n.clientWidth && n.clientWidth < 32).map((n) => n.textContent));
  assert.equal(await tree.evaluate((u) => u.scrollWidth - u.clientWidth), 0, "浅い階層だけなら横に送らない");
  // 一番深く開けるところまで開く（→ キー）
  await tree.getByText("Armature", { exact: true }).first().click();
  for (const name of ["Hips", "Spine", "Chest", "Neck", "Head"]) {
    await page.keyboard.press("ArrowRight");
    await tree.getByText(name, { exact: true }).first().click({ timeout: 30000 });
  }
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(1000);
  assert.deepEqual(await unreadable(), [], "数文字も読めない名前が無い");
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/hierarchy-deep.png` });
  await ctx.close();
  console.log("ok hierarchyDeepNames");
}

/** Unity が忙しくて差し直しが遅い間は、前の物の写しを薄くして押せない。届けば戻る（差し直しを遅らせて確かめる） */
async function inspectorStaleWhileRetargeting() {
  const { ctx, page } = await openProject("ja");
  const tree = page.locator('ul[class*="hierarchyRoot"]').first();
  const group = page.locator(".dv-groupview").filter({ has: page.getByRole("tab", { name: /^Inspector/ }) }).first();
  const stale = group.locator('[class*="windowStale"][inert]');
  await tree.getByText("Hair", { exact: true }).first().click({ timeout: 60000 });
  await group.getByText("Skinned Mesh Renderer").first().waitFor({ timeout: 120000 });
  await stale.waitFor({ state: "detached", timeout: 60000 });
  await page.route(/\/api\/editor-windows\/-?\d+\/target/, async (route) => {
    await new Promise((done) => setTimeout(done, 5000));
    await route.continue();
  });
  await tree.getByText("Body", { exact: true }).first().click();
  await stale.waitFor({ timeout: 3000 });
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/inspector-stale.png` });
  await stale.waitFor({ state: "detached", timeout: 60000 });
  await ctx.close();
  console.log("ok inspectorStaleWhileRetargeting");
}

/**
 * アバターの行のボタンで FaceEmo がタブに出る（もう開いていても）。アイコンだけのボタンは説明を持つ。
 * FaceEmo の起動役がまだ無ければ新しく作る（保存はしない）。出る確認ダイアログの答えは画面の中に見える
 */
async function faceEmoOpens() {
  const { ctx, page } = await openProject("ja");
  await page.getByRole("button", { name: "FaceEmo を開く" }).first().click({ timeout: 60000 });
  const tab = page.getByRole("tab", { name: /^FaceEmo/ });
  // 起動役を初めて作るときは、答えが2回出る（有効にしない → 取り込み結果の OK）
  const dialog = page.getByRole("dialog");
  const answer = dialog.getByText("Don’t enable").or(dialog.getByText("OK", { exact: true }));
  await tab.or(answer).filter({ visible: true }).first().waitFor({ timeout: 180000 });
  while (await answer.filter({ visible: true }).count()) {
    // 小窓は絵を撮り直す間、ボタンや枠の位置が取れないことがあるので、両方取れるまで測り直す
    let box = null, body = null;
    for (let i = 0; i < 60 && !(box && body); i++) {
      await page.waitForTimeout(500);
      box = await answer.filter({ visible: true }).first().boundingBox({ timeout: 5000 }).catch(() => null);
      body = await page.locator("[data-fit-height]").first().boundingBox({ timeout: 5000 }).catch(() => null);
    }
    assert.ok(box && body && box.y + box.height <= body.y + body.height, "答えのボタンが小窓の中に見える");
    const label = await answer.filter({ visible: true }).first().innerText();
    await answer.filter({ visible: true }).first().click();
    // 同じ答えの小窓が消えてから、次の小窓かタブを待つ
    await dialog.getByText(label, { exact: true }).filter({ visible: true }).first().waitFor({ state: "hidden", timeout: 180000 });
    await tab.or(answer).filter({ visible: true }).first().waitFor({ timeout: 180000 });
  }
  // 本体のタブが前面に出る（起動役を作った直後に、空の Inspector のタブが前に出た）
  assert.equal(await tab.first().getAttribute("aria-selected"), "true", "FaceEmo のタブが前面");
  const add = page.getByRole("button", { name: /^Create a new expression pattern/ });
  await add.waitFor({ timeout: 120000 });
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/faceemo.png` });
  await ctx.close();
  console.log("ok faceEmoOpens");
}

/**
 * FaceEmo の起動役の Target Avatar: × で外すと空になり、Hierarchy のアバターを運んで入れられる。返事が遅い間は流れる帯が出る。
 * シーンに FaceEmo の起動役が要る（faceEmoOpens が作る）。終わりは元のアバターが入った状態（保存はしない）
 */
async function faceEmoTargetAvatar() {
  const { ctx, page } = await openProject("ja");
  const tree = page.locator('ul[class*="hierarchyRoot"]').first();
  const group = page.locator(".dv-groupview").filter({ has: page.getByRole("tab", { name: /^Inspector/ }) }).first();
  await tree.getByText("FaceEmo", { exact: true }).last().click({ timeout: 60000 });
  const field = group.locator('[class*="nativeObjectFieldMain"]').first();
  const none = group.getByText("None (VRC Avatar Descriptor)");
  const set = group.getByText(new RegExp(`^${AVATAR}.*\\(VRC Avatar Descriptor\\)`));
  await none.or(set).first().waitFor({ timeout: 120000 });
  if (await set.count()) {
    await page.route("**/api/jobs", async (route) => {
      if (route.request().method() === "POST" && route.request().postData()?.includes("editor-window-input")) await new Promise((done) => setTimeout(done, 3000));
      await route.continue();
    });
    // 欄の右に「×」「◉」の順で並ぶ
    await group.locator('[class*="nativeObjectField"] button:has(path[d="M4 4l8 8M12 4l-8 8"])').first().click();
    await group.getByRole("progressbar").waitFor({ timeout: 3000 });
    if (process.env.SHOT) { await page.waitForTimeout(1500); await page.screenshot({ path: `${process.env.SHOT}/faceemo-working.png` }); }
    await none.waitFor({ timeout: 180000 });
    await page.unroute("**/api/jobs");
  }
  await group.getByRole("progressbar").waitFor({ state: "detached", timeout: 180000 });
  const row = tree.getByText(AVATAR, { exact: false }).first();
  await row.scrollIntoViewIfNeeded();
  const from = await row.boundingBox();
  const to = await field.boundingBox();
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y + 30, { steps: 5 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 20 });
  await page.mouse.up();
  await set.waitFor({ timeout: 180000 });
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/faceemo-target.png` });
  // ◉ の選ぶ窓では、いま入っている物の行に色が付く
  await group.getByRole("progressbar").waitFor({ state: "detached", timeout: 180000 });
  await group.locator('[class*="nativeObjectField"] button:has(circle)').first().click();
  const picker = page.getByRole("dialog");
  await picker.locator('[class*="nativeRowOn"]').waitFor({ timeout: 120000 });
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/faceemo-picker.png` });
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "detached", timeout: 60000 });
  await ctx.close();
  console.log("ok faceEmoTargetAvatar");
}

/**
 * 絵だけで描かれる欄（VRC の Expression Parameters の一覧）に打てる・引いて並べ替えられる。
 * 変換中の字は送らない。どちらも Ctrl+Z で戻して終える（名前の欄と順番は Unity の Undo に載る）
 */
async function pictureFieldTyping() {
  const { ctx, page } = await openProject("ja");
  await page.getByPlaceholder("名前で探す").first().fill("Salt_EXParameters");
  await page.locator('[data-entry-path$="Salt_EXParameters.asset"]').first().click({ timeout: 60000 });
  const layer = page.locator('img[class*="nativeLayer"]').first();
  await layer.waitFor({ timeout: 120000 });
  await page.waitForTimeout(12000);
  const box = await layer.boundingBox();
  const k = box.width / (await layer.evaluate((el) => parseFloat(el.style.width)));
  const at = (x, y) => [box.x + x * k, box.y + y * k];
  const sent = [];
  page.on("request", (r) => { const d = r.postData() ?? ""; if (r.method() === "POST" && d.includes("editor-window-input")) sent.push(JSON.parse(d).events); });
  const idle = () => page.getByRole("progressbar").first().waitFor({ state: "detached", timeout: 120000 });

  await page.mouse.click(...at(74, 270)); // 3 行目の Name
  await page.waitForTimeout(5000);
  await idle();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "みみ", selectionStart: 2, selectionEnd: 2 });
  await page.waitForTimeout(1500);
  assert.equal(sent.length, 1, "変換中は押した分しか送らない");
  await cdp.send("Input.insertText", { text: "耳" });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(5000);
  assert.ok(sent.at(-1).some((e) => e.character === "耳"), `打った字を送る: ${JSON.stringify(sent)}`);
  await idle();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/parameters-typed.png` });
  assert.match(await undone(page), /name/, "名前が Unity に入っていた");
  await page.waitForTimeout(5000);
  await idle();

  await page.mouse.move(...at(25, 247)); // 2 行目の「=」を 4 行目へ
  await page.mouse.down();
  await page.mouse.move(...at(25, 300), { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(5000);
  assert.ok(sent.at(-1).some((e) => e.type === "MouseDrag"), "引いたことを送る");
  await idle();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/parameters-reordered.png` });
  assert.match(await undone(page), /Parameters/, "並べ替えが Unity に入っていた");
  await ctx.close();
  console.log("ok pictureFieldTyping");
}

/** Ctrl+Z を押して、Unity が戻した操作の名前を返す */
async function undone(page) {
  // 仕事は速いと1回の問い合わせで終わるので、押す前から待つ
  const done = page.waitForResponse(async (r) => {
    if (!/\/api\/jobs\/[^/]+$/.test(r.url())) return false;
    const j = await r.json().catch(() => null);
    return j?.name === "undo-op" && j.state === "completed";
  }, { timeout: 120000 });
  await page.keyboard.press("Control+z");
  return (await (await done).json()).result.did;
}

/**
 * Expression Menu のコントロールの名前の欄は、SDK の組み方で数文字も入らない幅になる。焦点の間は広がって打て、
 * 中身の無いプレビューの黒い帯は出ない。名前は Ctrl+Z で戻して終える
 */
async function expressionMenuName() {
  const { ctx, page } = await openProject("ja");
  await page.getByPlaceholder("名前で探す").first().fill(EXPRESSION_MENU);
  await page.locator(`[data-entry-path$=${JSON.stringify(EXPRESSION_MENU)}]`).first().click({ timeout: 60000 });
  const field = page.locator('input[class*="nativeInputNarrow"]').first();
  await field.waitFor({ timeout: 120000 });
  await page.waitForTimeout(8000);
  assert.equal(await page.locator('[class*="nativePreToolbar"]').count(), 0, "空の黒い帯が無い");
  const before = (await field.boundingBox()).width;
  await field.click();
  const after = (await field.boundingBox()).width;
  assert.ok(before < 40 && after > 100, `焦点の間は広がる: ${before} → ${after}`);
  await page.keyboard.press("Control+a");
  await page.keyboard.type("耳");
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/expression-menu-name.png` });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(5000);
  await page.getByRole("progressbar").first().waitFor({ state: "detached", timeout: 120000 });
  assert.match(await undone(page), /name/, "名前が Unity に入っていた");
  await ctx.close();
  console.log("ok expressionMenuName");
}

/**
 * Animator の図は、開いたときにステートの名前が読める倍率で出る。Override Controller は理由と次の手を出す
 * （真っ白にしない）
 */
async function animatorOpensReadable() {
  const { ctx, page, avatar } = await openProject("ja");
  await openAnimator(page);
  await avatar.click();
  const label = page.locator('svg[role="img"] text').first();
  await label.waitFor({ timeout: 120000 });
  const px = await label.evaluate((el) => el.getBoundingClientRect().height);
  assert.ok(px >= 8, `ステートの名前が読める大きさ: ${px}px`);
  const select = page.getByRole("combobox", { name: "コントローラー" });
  const fx = (await select.locator("option").allInnerTexts()).find((o) => /_Override/.test(o));
  if (fx) {
    await select.selectOption({ label: fx });
    await page.getByText("Animator Override Controller のため", { exact: false }).waitFor({ timeout: 60000 });
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/animator-override.png` });
  }
  await ctx.close();
  console.log("ok animatorOpensReadable");
}

async function openAnimator(page) {
  const tab = page.getByRole("tab", { name: /^Animator/ });
  if ((await tab.count()) === 0) {
    const group = page.locator(".dv-groupview").filter({ has: page.getByRole("tab", { name: /^Scene/ }) }).first();
    await group.getByRole("button", { name: /この帯にパネルを追加|Add a panel/ }).first().click();
    await page.getByRole("menuitem", { name: "Animator", exact: true }).click();
  } else await tab.first().click();
}

/**
 * Animator の編集（試験用の .controller）: 右クリックでステートを足す → 選ぶと詳細の欄に隠れない → Delete で消す →
 * Ctrl+Z で戻る → Parameters は変換確定の Enter では足さず、次の Enter で足す。最後は全部 Ctrl+Z で戻す
 */
async function animatorEditing() {
  const { ctx, page } = await openProject("ja");
  await openAnimator(page);
  await page.getByPlaceholder("名前で探す").first().fill("Salt_FX_Kisekae");
  await page.locator('[data-entry-path$="Salt_FX_Kisekae.controller"]').first().click({ timeout: 60000 });
  await page.getByRole("tab", { name: "Layers", exact: true }).click({ timeout: 120000 });
  await page.getByRole("button", { name: /^Kemono_Ear Weight/ }).first().click({ timeout: 60000 });
  const graph = page.locator('[class*="animGraph"]').first();
  const added = page.locator('svg[role="img"] g').filter({ hasText: /^New State$/ }).last();
  await page.waitForTimeout(3000);
  const g = await graph.boundingBox();
  await page.mouse.click(g.x + 130, g.y + g.height - 60, { button: "right" });
  await page.getByRole("menuitem", { name: "ステートを追加" }).click();
  await added.waitFor({ timeout: 120000 });
  await added.click();
  const detail = page.locator("[data-anim-detail]");
  await detail.waitFor();
  await page.waitForTimeout(1500);
  const [node, panel] = [await added.boundingBox(), await detail.boundingBox()];
  assert.ok(node.y + node.height <= panel.y, `選んだステートは詳細の欄の上に見える: ${node.y + node.height} / ${panel.y}`);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/animator-state.png` });
  // 「遷移を作る」の間は詳細の欄を出さず、案内が見える。空いた所を押すとやめて、欄が戻る
  await page.getByRole("button", { name: "遷移を作る" }).click();
  const note = page.locator('[class*="animLinkNote"]');
  await note.waitFor();
  await detail.waitFor({ state: "detached" });
  await page.waitForTimeout(500);
  for (const n of await page.locator('svg[role="img"] g').filter({ hasText: /^(Entry|Exit|Kemono_Ear_ON|Kemono_Ear_OFF)$/ }).all()) {
    const b = await n.boundingBox();
    assert.ok(b.y >= g.y && b.y + b.height <= g.y + g.height, `行き先の候補が図の中に見える: ${await n.textContent()}`);
  }
  assert.ok(await note.evaluate((n) => { const r = n.getBoundingClientRect(); return n.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), "案内が隠れていない");
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/animator-link.png` });
  await page.mouse.click(g.x + 20, g.y + 20);
  await note.waitFor({ state: "detached" });
  await detail.waitFor();
  // 背景を押すと選択が外れる
  await page.mouse.click(g.x + 20, g.y + 20);
  await detail.waitFor({ state: "detached" });
  await added.click();
  await page.keyboard.press("Delete");
  await added.waitFor({ state: "detached", timeout: 120000 });
  await page.waitForTimeout(3000);
  assert.match(await undone(page), /削除/);
  await added.waitFor({ timeout: 120000 });
  await page.waitForTimeout(3000);
  assert.match(await undone(page), /追加/);
  await added.waitFor({ state: "detached", timeout: 120000 });

  await page.getByRole("tab", { name: "Parameters", exact: true }).click();
  const input = page.getByPlaceholder("名前", { exact: true });
  await input.click();
  const sent = [];
  page.on("request", (r) => { if ((r.postData() ?? "").includes("animator-edit")) sent.push(r.postData()); });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "みみ", selectionStart: 2, selectionEnd: 2 });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1500);
  assert.equal(sent.length, 0, "変換中の Enter では足さない");
  await cdp.send("Input.insertText", { text: "耳フラグ" });
  await page.keyboard.press("Enter");
  const row = page.locator('[class*="animParam"] [class*="animListName"]').filter({ hasText: "耳フラグ" });
  await row.waitFor({ timeout: 120000 });
  await page.waitForTimeout(3000);
  await page.mouse.click(g.x + 20, g.y + 20); // 欄の中の Ctrl+Z は文字を戻すので、図に焦点を移す
  assert.match(await undone(page), /耳フラグ/);
  await row.waitFor({ state: "detached", timeout: 120000 });
  await ctx.close();
  console.log("ok animatorEditing");
}

/** History: 続いた Unity の窓の操作は1行にまとめ、Undo の行は表示の言語で出す（履歴の返事は差し替え） */
async function historyWindowInputs(locale) {
  const { ctx, page } = await openProject(locale);
  const entry = (i, job, detail, label = null) => ({ id: `e${i}`, jobId: `j${i}`, at: new Date(2026, 11, 7, 12, 0, 30 - i).toISOString(), job, assetPath: job === "undo-op" ? "Assets/a.unity" : null, assetKind: null, detail, label, snapshot: job === "undo-op" ? "files/a.unity" : null, snapshotError: null, sha256Before: null, sha256After: null, changed: false, chainBroken: false, state: "completed", error: null });
  const input = { kind: "editor-window-input", windowId: 1, events: [], truncated: false };
  const entries = [entry(0, "editor-window-input", input), entry(1, "editor-window-input", input), entry(2, "editor-window-input", input), entry(3, "undo-op", { kind: "undo-op", action: "undo" }, "元に戻す（Unity の Undo）")];
  await page.route((u) => u.pathname === "/api/history", (route) => route.fulfill({ json: { projectId: PROJECT, entries, current: {}, revert: {}, maxEntries: 200 } }));
  await page.getByRole("tab", { name: /^(History|履歴|操作履歴)/ }).click();
  // 差し替える前に読んでいることがあるので、読み直させる
  await page.getByRole("button", { name: /^(更新|Refresh)$/ }).click();
  const grouped = page.locator("[data-history-inputs]");
  await grouped.waitFor({ timeout: 60000 });
  assert.equal(await grouped.count(), 1);
  assert.equal(await grouped.getAttribute("data-history-inputs"), "3");
  assert.match(await grouped.innerText(), locale === "ja" ? /ウィンドウの操作（3 回）/ : /3 Unity window inputs/);
  await page.getByText(locale === "ja" ? "元に戻す（Unity の Undo）" : "Undo (Unity)").waitFor();
  await page.getByText(locale === "ja" ? /1件（上限200件）/ : /\b1\b.*200/).waitFor();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/history-${locale}.png` });
  await ctx.close();
  console.log(`ok historyWindowInputs ${locale}`);
}

/** History から .controller を戻すと、開いている Animator の図が自分で読み直す（足して、その直前に戻すので差し引き変化なし） */
async function historyRevertReloads() {
  const { ctx, page } = await openProject("ja");
  await openAnimator(page);
  await page.getByPlaceholder("名前で探す").first().fill("Salt_FX_Kisekae");
  await page.locator('[data-entry-path$="Salt_FX_Kisekae.controller"]').first().click({ timeout: 60000 });
  await page.getByRole("tab", { name: "Layers", exact: true }).click({ timeout: 120000 });
  await page.getByRole("button", { name: /^Kemono_Ear Weight/ }).first().click({ timeout: 60000 });
  await page.waitForTimeout(3000);
  const states = page.locator('svg[role="img"] g').filter({ hasText: /^New State( \d+)?$/ });
  const before = await states.count();
  const g = await page.locator('[class*="animGraph"]').first().boundingBox();
  await page.mouse.click(g.x + 130, g.y + g.height - 60, { button: "right" });
  await page.getByRole("menuitem", { name: "ステートを追加" }).click();
  await states.nth(before).waitFor({ timeout: 120000 });
  await page.getByRole("tab", { name: /^履歴/ }).click();
  const row = page.locator('[class*="historyEntry"]').filter({ hasText: "ステートを追加" }).first();
  await row.waitFor({ timeout: 60000 });
  await page.waitForTimeout(2000);
  await row.getByRole("button").first().click();
  await row.getByRole("button", { name: "この操作の直前に戻す" }).click({ timeout: 60000 });
  await row.getByRole("button", { name: "戻す", exact: true }).click();
  await states.nth(before).waitFor({ state: "detached", timeout: 120000 });
  assert.equal(await states.count(), before);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/history-revert.png` });
  await ctx.close();
  console.log("ok historyRevertReloads");
}

/**
 * 絵の欄に打ってすぐ Ctrl+S: 打った字が保存より先に Unity へ届き、.asset に入る。
 * 最後は Ctrl+Z と Ctrl+S で元の中身に戻す。API=画面の裏の backend（既定 http://localhost:3001）
 */
async function ctrlSSavesTypedField() {
  const { ctx, page } = await openProject("ja");
  const api = process.env.API ?? "http://localhost:3001";
  const asset = "Assets/Amatousagi/Salt/Animation/Expression/Salt_EXParameters.asset";
  const read = async () => (await fetch(`${api}/api/files/download?path=${asset}`, { headers: { "X-Unibridge-Project": PROJECT } })).text();
  const orig = await read();
  await page.getByPlaceholder("名前で探す").first().fill("Salt_EXParameters");
  await page.locator(`[data-entry-path="${asset}"]`).first().click({ timeout: 60000 });
  const layer = page.locator('img[class*="nativeLayer"]').first();
  await layer.waitFor({ timeout: 120000 });
  await page.waitForTimeout(12000);
  const box = await layer.boundingBox();
  const k = box.width / (await layer.evaluate((el) => parseFloat(el.style.width)));
  await page.mouse.click(box.x + 74 * k, box.y + 270 * k); // 3 行目の Name
  await page.waitForTimeout(5000);
  const save = async () => {
    const done = page.waitForResponse(async (r) => {
      if (!/\/api\/jobs\/[^/]+$/.test(r.url())) return false;
      const j = await r.json().catch(() => null);
      return j?.name === "scene-save" && j.state === "completed";
    }, { timeout: 120000 });
    await page.keyboard.press("Control+s");
    await done;
    await page.waitForTimeout(2000);
  };
  await page.keyboard.type("ubsave");
  await page.keyboard.press("Enter");
  await save(); // 待たずに押す
  assert.ok((await read()).includes("ubsave"), "打った名前が .asset に保存される");
  assert.match(await undone(page), /name/);
  await page.waitForTimeout(3000);
  await save();
  assert.equal(await read(), orig, "元の中身に戻る");
  await ctx.close();
  console.log("ok ctrlSSavesTypedField");
}

/**
 * Files の実操作: 画面の下で開いたメニューは下の階層を開いても窓に収まる／新規フォルダはすぐ名前の欄が開く／
 * 変換を確定する Enter では決めない／フォルダも Ctrl+D でまとめて複製できる。作った物は最後に消す
 */
async function filesCreateDuplicate() {
  const { ctx, page } = await openProject("ja");
  const row = (p) => page.locator(`li[data-entry-path="${p}"]`);
  const button = (p) => row(p).locator('button[class*="fileRowButton"]');
  const name = "_ube2e名前";
  await row("Assets").click({ button: "right" });
  await page.getByRole("menuitem", { name: /新規作成/ }).click();
  const menu = page.getByRole("menu").first().locator("xpath=..");
  await page.waitForTimeout(500);
  const box = await menu.boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= page.viewportSize().height, `メニューが窓に収まる: ${JSON.stringify(box)}`);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/files-new-menu.png` });
  await page.getByRole("menuitem", { name: "フォルダ", exact: true }).click();
  const input = page.locator("li[data-entry-path] input");
  await input.waitFor({ timeout: 120000 });
  await page.waitForTimeout(1500);
  assert.equal(await input.count(), 1, "名前の欄が開いたまま");
  await page.keyboard.press("Control+a");
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: name, selectionStart: name.length, selectionEnd: name.length });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1000);
  assert.equal(await input.count(), 1, "変換中の Enter では決めない");
  await cdp.send("Input.insertText", { text: name });
  await page.keyboard.press("Enter");
  const made = `Assets/${name}`;
  await button(made).waitFor({ timeout: 120000 });
  await page.waitForTimeout(1500);
  await page.keyboard.press("Control+d");
  await button(`${made} 1`).waitFor({ timeout: 120000 });
  await page.waitForTimeout(1500);
  await button(made).click({ modifiers: ["Control"] });
  await page.keyboard.press("Delete");
  await page.getByRole("dialog").or(page.getByRole("alertdialog")).getByRole("button", { name: "削除", exact: true }).click();
  await button(made).waitFor({ state: "detached", timeout: 120000 });
  await button(`${made} 1`).waitFor({ state: "detached", timeout: 120000 });
  await ctx.close();
  console.log("ok filesCreateDuplicate");
}

/** Unity が別の作業中で Scene の配信を断られても、すぐ開き直すのを繰り返さない（断る返事は差し替え） */
async function busyStreamNoStorm() {
  const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
  await ctx.addCookies([{ name: "unibridge-locale", value: "ja", url: FRONT }]);
  const page = await ctx.newPage();
  const pack = (header) => {
    const head = Buffer.from(JSON.stringify(header));
    const out = Buffer.alloc(8 + head.length);
    out.writeUInt32BE(head.length, 0);
    head.copy(out, 4);
    return out;
  };
  let opened = 0;
  await page.route("**/api/preview/stream?**", (route) => {
    opened += 1;
    return route.fulfill({
      contentType: "application/octet-stream",
      body: Buffer.concat([
        pack({ type: "hello", sid: `e2e-${opened}`, codec: "jpeg" }),
        pack({ type: "error", error: "busy", code: "editor_window_unity_busy", params: { activity: "other" } }),
      ]),
    });
  });
  await page.goto(`${FRONT}/project/${PROJECT}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("status").filter({ hasText: /Unity/ }).first().waitFor({ timeout: 300000 });
  const before = opened;
  await page.waitForTimeout(15000);
  assert.ok(opened - before <= 6, `15 秒で開き直したのは ${opened - before} 回（状態の見回りの間隔まで）`);
  assert.ok(opened - before >= 1, "空いたら開き直す");
  await ctx.close();
  console.log(`ok busyStreamNoStorm (${opened - before})`);
}

/** タブの多い帯で「＋」から足したパネルのタブが見える。文を並べるパネルは枠から離れている */
async function manyTabsActiveVisible() {
  const { ctx, page } = await openProject("en");
  const center = page.locator(".dv-groupview").filter({ has: page.getByRole("tab", { name: /^Scene/ }) }).first();
  await center.evaluate((e) => (e.dataset.ub = "center"));
  const group = page.locator("[data-ub=center]");
  const names = ["Animation", "Animator", "Bake", "Hierarchy", "History", "Git", "Console", "Settings", "Library", "Timeline", "Text", "Menus", "Recipes", "Window List"];
  for (const name of names) {
    await group.getByRole("button", { name: /Add a panel/ }).first().click();
    await page.getByRole("menuitem", { name, exact: true }).click();
    await page.waitForTimeout(700);
    const seen = await group.evaluate((g) => {
      const strip = g.querySelector(".dv-tabs-container");
      const tab = strip.querySelector(":scope > .dv-active-tab");
      const s = strip.getBoundingClientRect();
      const r = tab.getBoundingClientRect();
      return { ok: r.width > 20 && r.left >= s.left - 1 && r.right <= s.right + 1, s: [s.left, s.right], r: [r.left, r.right] };
    });
    assert.ok(seen.ok, `${name} のタブが帯の中に見える: ${JSON.stringify(seen)}`);
    if (name === "Menus") {
      const gap = await group.evaluate((g) => {
        const box = g.getBoundingClientRect();
        const input = [...g.querySelectorAll("input")].find((i) => i.getBoundingClientRect().width > 0);
        return input.getBoundingClientRect().left - box.left;
      });
      assert.ok(gap >= 6, `Menus の欄が枠から離れている: ${gap}`);
    }
  }
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/many-tabs.png` });
  await ctx.close();
  console.log("ok manyTabsActiveVisible");
}

/** 低い窓でも Console の上の帯（検索・絞り込み）が見えたまま、一覧は末尾を追う */
async function consoleToolbarStays() {
  const { ctx, page } = await openProject("en", { width: 800, height: 600 });
  const center = page.locator(".dv-groupview").filter({ has: page.getByRole("tab", { name: /^Scene/ }) }).first();
  await center.evaluate((e) => (e.dataset.ub = "center"));
  await page.locator("[data-ub=center]").getByRole("button", { name: /Add a panel/ }).first().click();
  await page.getByRole("menuitem", { name: "Console", exact: true }).click();
  const search = page.locator('[data-ub=center] input[class*="logSearch"]');
  await search.waitFor({ timeout: 30000 });
  await page.waitForTimeout(5000);
  const box = await search.boundingBox();
  const group = await page.locator("[data-ub=center]").boundingBox();
  assert.ok(box.y >= group.y && box.y + box.height <= group.y + group.height, `検索欄がパネルの中に見える: ${box.y} / ${group.y}`);
  const rest = await page.locator('[data-ub=center] [class*="logList"]').evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight);
  assert.ok(rest < 24, `一覧は末尾: ${rest}`);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/console-800.png` });
  await ctx.close();
  console.log("ok consoleToolbarStays");
}

/** キーボードでタブを移ると枠が見える。低い窓の右下で開いた右クリックのメニューは窓の中に収まる */
async function keyboardTabsAndEdgeMenus() {
  const { ctx, page } = await openProject("ja");
  const scene = page.getByRole("tab", { name: /^Scene/ }).first();
  await scene.focus();
  await page.keyboard.press("ArrowRight");
  const ring = await page.evaluate(() => {
    const s = getComputedStyle(document.activeElement, "::after");
    return `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`;
  });
  assert.ok(ring.startsWith("solid 2px") && !ring.includes("rgba(0, 0, 0, 0)"), `タブの枠: ${ring}`);
  await ctx.close();

  const low = await openProject("ja", { width: 900, height: 600 });
  const box = await low.page.locator(".dv-groupview").filter({ has: low.page.getByRole("tab", { name: /^Hierarchy/ }) }).first().boundingBox();
  await low.page.mouse.click(box.x + box.width - 40, Math.min(box.y + box.height, 600) - 20, { button: "right" });
  const menu = low.page.locator('[role="menu"]').first();
  await menu.waitFor();
  await low.page.waitForTimeout(500);
  const r = await menu.evaluate((m) => m.parentElement.getBoundingClientRect().toJSON());
  assert.ok(r.top >= 0 && r.left >= 0 && r.bottom <= 600 && r.right <= 900, `メニューは窓の中: ${JSON.stringify(r)}`);
  // 子のあるメニューを矢印で開いても、はみ出さない
  const parent = menu.locator('[aria-expanded="false"]').first();
  if (await parent.count()) {
    await parent.focus();
    await low.page.keyboard.press("ArrowRight");
    await low.page.waitForTimeout(500);
    // 外の枠（スクロールする箱）が窓の中。中の項目は送って押せる
    const q = await low.page.locator('[class*="popupMenu"]').first().evaluate((m) => m.getBoundingClientRect().toJSON());
    assert.ok(q.top >= 0 && q.bottom <= 600 && q.right <= 900, `開いた後も窓の中: ${JSON.stringify(q)}`);
    await low.page.keyboard.press("End");
    await low.page.waitForTimeout(300);
    const f = await low.page.evaluate(() => document.activeElement.getBoundingClientRect().toJSON());
    assert.ok(f.top >= q.top - 1 && f.bottom <= q.bottom + 1, `末尾の項目まで送れる: ${JSON.stringify(f)}`);
  }
  if (process.env.SHOT) await low.page.screenshot({ path: `${process.env.SHOT}/edge-menu-low.png` });
  await low.ctx.close();
  console.log("ok keyboardTabsAndEdgeMenus");
}

/** コンパイルエラーの箱は、アセットが変わると自分で読み直して消える（返事は差し替え。プロジェクトは変えない） */
async function compileErrorBoxClears() {
  const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
  await ctx.addCookies([{ name: "unibridge-locale", value: "ja", url: FRONT }]);
  const page = await ctx.newPage();
  let broken = true;
  let listed = 0;
  await page.route((u) => u.pathname === "/api/editor-windows", (route) => {
    if (route.request().method() === "GET") listed += 1;
    if (!broken || route.request().method() !== "GET") return route.continue();
    return route.fulfill({ status: 400, json: { error: "compile", code: "unity_compile_error", params: { detail: "E2E.cs(1,1): error CS0101" } } });
  });
  await page.goto(`${FRONT}/project/${PROJECT}`, { waitUntil: "domcontentloaded" });
  const box = page.getByRole("alert").filter({ hasText: "error CS0101" }).first();
  await box.waitFor({ timeout: 300000 });
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/compile-error.png` });
  broken = false;
  await page.evaluate(() => window.dispatchEvent(new Event("unibridge:assets-changed")));
  await box.waitFor({ state: "detached", timeout: 120000 });
  await page.waitForTimeout(25000);
  const settled = listed;
  await page.waitForTimeout(10000);
  assert.ok(listed - settled <= 2, `読み直しは繰り返さない（10 秒で ${listed - settled} 回）`);
  if (process.env.SHOT) { await page.waitForTimeout(8000); await page.screenshot({ path: `${process.env.SHOT}/compile-error-cleared.png` }); }
  await ctx.close();
  console.log("ok compileErrorBoxClears");
}

/** ダイアログの窓が最初の一覧にまだ無くても、小窓は出る（状態と窓の一覧は差し替え。Unity は触らない） */
async function dialogWindowFoundLate() {
  const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
  await ctx.addCookies([{ name: "unibridge-locale", value: "ja", url: FRONT }]);
  const page = await ctx.newPage();
  let modal = false;
  let listed = 0;
  await page.route((u) => u.pathname === "/api/unity/status", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: modal ? { ...body, state: "running", inModal: true, dialog: null } : body });
  });
  await page.route((u) => u.pathname.startsWith("/api/editor-windows"), (route) => {
    if (!modal) return route.continue();
    if (new URL(route.request().url()).pathname !== "/api/editor-windows") return route.fulfill({ status: 404, json: { error: "e2e" } });
    listed += 1;
    const other = { id: 999998, type: "E2E.Other", title: "E2E Other", capturable: true, x: 0, y: 0, width: 400, height: 200 };
    const items = listed <= 2 ? [other] : [{ ...other, id: 999999, type: "E2E.Tool", title: "E2E Tool", focused: true }, other];
    return route.fulfill({ json: { items } });
  });
  await page.goto(`${FRONT}/project/${PROJECT}`, { waitUntil: "domcontentloaded" });
  await page.getByText(AVATAR, { exact: false }).first().waitFor({ timeout: 300000 });
  modal = true;
  await page.getByRole("dialog", { name: /E2E Tool/ }).waitFor({ timeout: 60000 });
  await ctx.close();
  console.log(`ok dialogWindowFoundLate (一覧 ${listed} 回)`);
}

async function openProject(locale, viewport = { width: 1500, height: 950 }) {
  const ctx = await b.newContext({ viewport });
  await ctx.addCookies([{ name: "unibridge-locale", value: locale, url: FRONT }]);
  const page = await ctx.newPage();
  await page.goto(`${FRONT}/project/${PROJECT}`, { waitUntil: "domcontentloaded" });
  const avatar = page.getByText(AVATAR, { exact: false }).first();
  await avatar.waitFor({ timeout: 300000 });
  return { ctx, page, avatar };
}

// ONLY=名前,名前 で一部だけ走らせる
const checks = { operationErrorStays: ["ja", "en"], openFoldersReload: ["ja", "en"], inspectorImeEnter: ["ja"], sceneViewMenuFits: ["ja", "en"], dropPrefabOnScene: ["ja"], inspectorFitsNarrow: ["ja"], thumbnailsLoad: ["ja"], hierarchyArrows: ["ja"], filesArrows: ["ja"], menusByKeys: ["ja", "en"], inspectorRetargets: ["ja", "en"], createEmptySearchTree: ["ja", "en"], uploadFiles: ["ja", "en"], paneWidths: ["ja"], oneToolWindow: ["ja"], layoutsFit: ["ja"], addComponentPopup: ["ja", "en"], componentMenu: ["ja", "en"], dragFieldHighlight: ["ja"], objectPicker: ["ja"], sceneStreamStarts: ["ja"], sceneFrameThenMove: ["ja"], sceneFocusNoteClears: ["ja"], hierarchyDeepNames: ["ja"], inspectorStaleWhileRetargeting: ["ja"], faceEmoOpens: ["ja"], faceEmoTargetAvatar: ["ja"], filesMenuEnter: ["ja"], pictureFieldTyping: ["ja"], expressionMenuName: ["ja"], animatorOpensReadable: ["ja"], animatorEditing: ["ja"], historyWindowInputs: ["ja", "en"], historyRevertReloads: ["ja"], ctrlSSavesTypedField: ["ja"], filesCreateDuplicate: ["ja"], busyStreamNoStorm: ["ja"], manyTabsActiveVisible: ["en"], consoleToolbarStays: ["en"], keyboardTabsAndEdgeMenus: ["ja"], compileErrorBoxClears: ["ja"], dialogWindowFoundLate: ["ja"] };
const run = { operationErrorStays, openFoldersReload, inspectorImeEnter, sceneViewMenuFits, dropPrefabOnScene, inspectorFitsNarrow, thumbnailsLoad, hierarchyArrows, filesArrows, menusByKeys, inspectorRetargets, createEmptySearchTree, uploadFiles, paneWidths, oneToolWindow, layoutsFit, addComponentPopup, componentMenu, dragFieldHighlight, objectPicker, sceneStreamStarts, sceneFrameThenMove, sceneFocusNoteClears, hierarchyDeepNames, inspectorStaleWhileRetargeting, faceEmoOpens, faceEmoTargetAvatar, filesMenuEnter, pictureFieldTyping, expressionMenuName, animatorOpensReadable, animatorEditing, historyWindowInputs, historyRevertReloads, ctrlSSavesTypedField, filesCreateDuplicate, busyStreamNoStorm, manyTabsActiveVisible, consoleToolbarStays, keyboardTabsAndEdgeMenus, compileErrorBoxClears, dialogWindowFoundLate };
try {
  for (const [name, locales] of Object.entries(checks)) {
    if (process.env.ONLY && !process.env.ONLY.split(",").includes(name)) continue;
    for (const locale of locales) await run[name](locale);
  }
} finally {
  await b.close();
}
