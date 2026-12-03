// 読むモードの見た目を元のページと比べる: 画面のパネルで URL を読むモードで開き、サーバーの Chromium の元のページ（同じ幅）と
// data-ubn ごとの位置・大きさを比べて、ずれの大きい要素を並べる。スクショも両方残す。
//   node dev/checks/read-layout-compare.e2e.mjs <URL> [...URL]
//   環境: VIEW=1400x950（画面の大きさ） FRONT=http://localhost:3107 PROJECT=batch-flow OUT=<スクショの置き場> TOL=2（許すずれ px） STRICT=1（ずれがあれば失敗）
// 前提: 手元の backend と画面が動いている（サーバーの Chromium に ~/.unibridge/browser/profile/DevToolsActivePort でつなぐ）
import { createRequire } from "module";
import fs from "fs";
const pwDir = process.env.PW_CORE ?? fs.readdirSync(`${process.env.HOME}/.npm/_npx`).map((d) => `${process.env.HOME}/.npm/_npx/${d}/node_modules/`).find((d) => fs.existsSync(`${d}playwright-core`));
const { chromium } = createRequire(pwDir)("playwright-core");
const FRONT = process.env.FRONT ?? "http://localhost:3107";
const PROJECT = process.env.PROJECT ?? "batch-flow";
const OUT = process.env.OUT;
const TOL = Number(process.env.TOL ?? 2);
const urls = process.argv.slice(2);
if (!urls.length) { console.error("URL を渡す"); process.exit(2); }

const b = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
const [VW, VH] = (process.env.VIEW ?? "1400x950").split("x").map(Number);
const ctx = await b.newContext({ viewport: { width: VW, height: VH }, locale: "ja-JP" });
const page = await ctx.newPage();
await page.goto(`${FRONT}/project/${PROJECT}`, { waitUntil: "domcontentloaded" });
const tabs = page.getByRole("tab", { name: /^(Browser|ブラウザ)/ });
await tabs.first().waitFor({ timeout: 90000 });
await tabs.first().click();
await page.waitForTimeout(800);
const panel = page.locator("[class*=browserPanel]").filter({ visible: true }).first();
const port = fs.readFileSync(`${process.env.HOME}/.unibridge/browser/profile/DevToolsActivePort`, "utf8").split("\n")[0];
const sb = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);

// 要素ごとの位置（文書の座標）。見えない要素（大きさ 0・display:none）は除く
const collect = () => {
  const out = {};
  const sx = scrollX, sy = scrollY;
  for (const el of document.querySelectorAll("[data-ubn]")) {
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) continue;
    const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
    out[el.getAttribute("data-ubn")] = { x: r.x + sx, y: r.y + sy, w: r.width, h: r.height, d: `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${cls ? "." + cls : ""}`, t: (el.textContent ?? "").trim().slice(0, 30), ...(el.localName === "select" ? { sel: el.selectedIndex } : el.localName === "input" || el.localName === "textarea" ? { val: el.type === "checkbox" || el.type === "radio" ? el.checked : el.value } : {}) };
  }
  return out;
};

let bad = 0;
for (const raw of urls) {
  const mark = `ubcmp=${Date.now()}`;
  const url = raw + (raw.includes("#") ? "" : (raw.includes("?") ? "&" : "?") + mark);
  const input = panel.locator("input[inputmode=url]");
  await input.click();
  await input.fill(url);
  await input.press("Enter");
  // リダイレクトで URL が変わるので、読む側に新しい文書が入ったことで待つ
  const before = await panel.locator("iframe[sandbox]").evaluate((f) => f.contentDocument?.title ?? "").catch(() => "");
  // 読む側の上に出たエラーの知らせを拾う（開くたびに一瞬出るものも）
  const notes = new Set();
  for (let i = 0; i < 10; i++) {
    for (const t of await panel.locator("[class*=browserRead] > :not([class*=browserReadBar]):not([class*=browserReadStage])").allTextContents().catch(() => [])) if (/エラー|Error|失敗|できません/.test(t)) notes.add(t.trim().slice(0, 120));
    await page.waitForTimeout(300);
  }
  if (notes.size) console.log(`   知らせ: ${[...notes].join(" / ")}`);
  await page.waitForFunction(() => [...document.querySelectorAll("[class*=browserPanel]")].some((p) => p.offsetParent && p.querySelector("iframe[sandbox]")?.contentDocument?.querySelector("[data-ubn]")), null, { timeout: 60000 });
  await page.waitForTimeout(6000);
  const frame = panel.locator("iframe[sandbox]");
  const shown = await panel.locator("input[inputmode=url]").inputValue();
  const sp = sb.contexts().flatMap((c) => c.pages()).find((p) => p.url() === shown) ?? sb.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes(mark));
  void before;
  if (!sp) { console.log(`✗ ${raw}: サーバーのページが見つからない`); bad++; continue; }
  await frame.evaluate((f) => f.contentWindow.scrollTo(0, 0));
  await sp.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(1500);
  const a = await sp.evaluate(collect);
  const fr = await (await frame.elementHandle()).contentFrame();
  const bb = await fr.evaluate(collect);
  const dims = () => `${innerWidth}x${innerHeight}(sb ${innerWidth - document.documentElement.clientWidth})`;
  const widths = { server: await sp.evaluate(dims), read: await fr.evaluate(dims) };
  const diffs = [];
  let missing = 0;
  let formDiffs = 0;
  for (const [k, v] of Object.entries(a)) {
    const w = bb[k];
    if (!w) { if (missing++ < 3) console.log(`   読む側に無い #${k} ${v.d} 「${v.t}」 ${[v.x, v.y, v.w, v.h].map(Math.round)}`); continue; }
    if (v.sel !== w.sel || v.val !== w.val) { formDiffs++; console.log(`   値が違う #${k} ${v.d} 元 ${v.sel ?? JSON.stringify(v.val)} 読 ${w.sel ?? JSON.stringify(w.val)}`); }
    const d = Math.max(Math.abs(v.x - w.x), Math.abs(v.y - w.y), Math.abs(v.w - w.w), Math.abs(v.h - w.h));
    if (d > TOL) diffs.push({ k, d: Math.round(d), orig: [v.x, v.y, v.w, v.h].map(Math.round), read: [w.x, w.y, w.w, w.h].map(Math.round), el: v.d, t: v.t });
  }
  // 親がずれると子も全部ずれるので、最初にずれた（文書の順で前の）ものが原因に近い
  diffs.sort((x, y) => Number(x.k) - Number(y.k));
  const n = Object.keys(a).length;
  console.log(`${diffs.length ? "✗" : "✓"} ${raw}  幅 ${widths.server}/${widths.read}  要素 ${n}・ずれ ${diffs.length}・読む側に無い ${missing}`);
  for (const x of diffs.slice(0, Number(process.env.SHOW ?? 15))) console.log(`   #${x.k} ${x.el} 「${x.t}」 元 ${x.orig} 読 ${x.read} (${x.d}px)`);
  // STYLE=1: ずれた要素のうち先頭いくつかの、計算済みスタイルの違いを出す（原因の当たりを付ける）
  if (process.env.STYLE) {
    const styleOf = (ids) => Object.fromEntries(ids.map((id) => {
      const el = document.querySelector(`[data-ubn="${id}"]`);
      if (!el) return [id, null];
      const cs = getComputedStyle(el);
      return [id, Object.fromEntries([...cs].map((k) => [k, cs.getPropertyValue(k)]))];
    }));
    // PROBE=<文字>: その文字だけを持つ要素も見る（位置は合うが見た目が違うもの用）
    const probe = process.env.PROBE ? Object.entries(a).filter(([, v]) => v.t === process.env.PROBE).map(([k]) => k) : [];
    const ids = [...probe, ...diffs.slice(0, Number(process.env.STYLE)).map((x) => x.k)];
    const sa = await sp.evaluate(styleOf, ids);
    const sr = await fr.evaluate(styleOf, ids);
    for (const id of ids) {
      if (!sa[id] || !sr[id]) continue;
      const keys = Object.keys(sa[id]).filter((k) => sa[id][k] !== sr[id][k] && !/^(-webkit-locale|font-family)$/.test(k) || (k === "font-family" && sa[id][k] !== sr[id][k]));
      console.log(`   style #${id}: ${keys.slice(0, 20).map((k) => `${k}: ${sa[id][k]} → ${sr[id][k]}`).join(" | ")}`);
    }
  }
  if (diffs.length || formDiffs) bad++;
  if (OUT) {
    fs.mkdirSync(OUT, { recursive: true });
    const name = new URL(raw).hostname + new URL(raw).pathname.replace(/\W+/g, "_").slice(0, 40);
    await sp.screenshot({ path: `${OUT}/${name}-orig.png` });
    await frame.screenshot({ path: `${OUT}/${name}-read.png` });
  }
}
await b.close();
console.log(bad ? `ずれのあるページ ${bad}` : "read-layout-compare: ok");
process.exit(bad && process.env.STRICT ? 1 : 0);
