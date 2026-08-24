// 10. 保存していない編集があるときに実行を押したら断られるか
import { connect, shot, findByText, sleep } from "./lib.mjs";
const { browser, page } = await connect();
page.on("pageerror", (e) => console.log("  [pageerror]", String(e)));

// InspectorのLocal Positionの X に触って未保存の編集を作る
const input = await page.evaluate(() => {
  const bodies = [...document.querySelectorAll("[class*=dockPanelBody]")];
  const insp = bodies.find((b) => b.innerText.includes("Local Position"));
  const inputs = [...(insp?.querySelectorAll("input") ?? [])];
  return inputs.length;
});
console.log("Inspectorの入力欄の数:", input);
const handle = await page.evaluateHandle(() => {
  const bodies = [...document.querySelectorAll("[class*=dockPanelBody]")];
  const insp = bodies.find((b) => b.innerText.includes("Local Position"));
  return [...(insp?.querySelectorAll("input") ?? [])].find((i) => i.type !== "checkbox") ?? null;
});
const el = handle.asElement();
if (!el) { console.log("★入力欄が無い"); await browser.disconnect(); process.exit(1); }
await el.click({ clickCount: 3 });
await page.keyboard.type("0.5");
await page.keyboard.press("Tab");
await sleep(800);
await shot(page, "10a-未保存の編集あり");

const run1 = await findByText(page, "button", "実行", true);
if (!run1) { console.log("★実行ボタンが無い"); }
else {
  await run1.click(); await sleep(200);
  const run2 = await findByText(page, "button", "もう一度押すと実行", true);
  await run2.click();
  await sleep(1200);
  await shot(page, "10b-断られたか");
  const t = (await page.$$eval("[class*=dockPanelBody]", (els) =>
    els.map((e) => e.innerText).filter((x) => x.includes("置き場"))))[0];
  console.log("---- 押したあと ----");
  console.log(t.split("\n").slice(-8).join("\n"));
}
await browser.disconnect();
