// 9. 蓄積した警告のバッジ（Assetsに作った/申告より広い/Play Modeに入った）が
//    どう並ぶか。行の幅がどうなるかも見る
import { connect, shot, findByText, sleep } from "./lib.mjs";
const { browser, page } = await connect();
await (await findByText(page, "button", "再読み込み", true)).click();
await sleep(1200);
await shot(page, "09a-警告バッジ");
const info = await page.evaluate(() => {
  const bodies = [...document.querySelectorAll("[class*=dockPanelBody]")];
  const panel = bodies.find((b) => b.innerText.includes("置き場"));
  const li = [...panel.querySelectorAll("li")].find((e) => e.innerText.includes("途中で落ちる"));
  return {
    行: li?.innerText.replace(/\n/g, " | "),
    行の幅: li?.clientWidth, 行の中身の幅: li?.scrollWidth,
    パネル: [panel.clientWidth, panel.scrollWidth],
    バッジ: [...(li?.querySelectorAll("[class*=menuBadge]") ?? [])].map((b) => b.textContent.trim()),
  };
});
console.log(JSON.stringify(info, null, 1));
await browser.disconnect();
