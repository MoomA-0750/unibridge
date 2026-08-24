// 5. 画面が崩れている理由を測る（横に溢れているのは誰か）
import { connect, sleep } from "./lib.mjs";
const { browser, page } = await connect();

const r = await page.evaluate(() => {
  const out = [];
  const bodies = [...document.querySelectorAll("[class*=dockPanelBody]")];
  const panel = bodies.find((b) => b.innerText.includes("置き場"));
  if (!panel) return { error: "レシピパネルが見つからない" };
  out.push({ what: "panel", cls: panel.className, clientW: panel.clientWidth, scrollW: panel.scrollWidth, clientH: panel.clientHeight, scrollH: panel.scrollHeight });
  const items = [...panel.querySelectorAll("li")];
  items.forEach((li, i) => {
    const main = li.children[0], badges = li.children[1];
    out.push({
      what: `li[${i}]`,
      text: li.innerText.slice(0, 28).replace(/\n/g, " / "),
      liW: li.clientWidth, liScrollW: li.scrollWidth,
      liRect: [Math.round(li.getBoundingClientRect().left), Math.round(li.getBoundingClientRect().right)],
      mainRect: main ? [Math.round(main.getBoundingClientRect().left), Math.round(main.getBoundingClientRect().right)] : null,
      badgeRect: badges ? [Math.round(badges.getBoundingClientRect().left), Math.round(badges.getBoundingClientRect().right)] : null,
      liStyle: (({display,flexWrap,alignItems,gap,minWidth,overflow}) => ({display,flexWrap,alignItems,gap,minWidth,overflow}))(getComputedStyle(li)),
      mainStyle: main ? (({flex,minWidth,overflow,display,flexDirection}) => ({flex,minWidth,overflow,display,flexDirection}))(getComputedStyle(main)) : null,
      badgeStyle: badges ? (({flex,minWidth,flexShrink,display,flexWrap}) => ({flex,minWidth,flexShrink,display,flexWrap}))(getComputedStyle(badges)) : null,
    });
  });
  const ul = panel.querySelector("ul");
  if (ul) out.push({ what: "ul", clientW: ul.clientWidth, scrollW: ul.scrollWidth, style: (({display,overflow,minWidth}) => ({display,overflow,minWidth}))(getComputedStyle(ul)) });
  return out;
});
console.log(JSON.stringify(r, null, 1));
await browser.disconnect();
