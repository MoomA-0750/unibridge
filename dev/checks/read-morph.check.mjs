// 読むモードの差分更新（packages/frontend/lib/dom-morph.ts）を、本物の Chromium で確かめる。
//   node dev/checks/read-morph.check.mjs   （playwright-core と /usr/bin/chromium を使う）
// 確かめること: 同じ要素が残る（印で結ぶ）・入力中の値とフォーカスと選択が残る・並べ替えは要素を動かす・
// 増減・属性・文字が反映される・Shadow DOM の中も直る（新しく出た要素の影も）・textarea／select の中身は触らない
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import url from "node:url";
const here = path.dirname(url.fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const require = createRequire(path.join(root, "packages/frontend/package.json"));
let ts;
try { ts = require("typescript"); } catch { ts = createRequire(path.join(root, "package.json"))("typescript"); }
const src = fs.readFileSync(path.join(root, "packages/frontend/lib/dom-morph.ts"), "utf8");
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/export /g, "");
let chromium;
const npxCache = path.join(os.homedir(), ".npm", "_npx");
const cachedModules = fs.existsSync(npxCache) ? fs.readdirSync(npxCache).map((entry) => path.join(npxCache, entry, "node_modules") + path.sep) : [];
for (const base of [process.env.PLAYWRIGHT_CORE_DIR, path.join(root, "node_modules/"), ...cachedModules]) {
  if (!base) continue;
  try { ({ chromium } = createRequire(base)("playwright-core")); break; } catch { /* 次 */ }
}
assert.ok(chromium, "playwright-core が見つからない");
const browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/chromium", headless: true });
const page = await browser.newPage();
await page.setContent("<html><body></body></html>");
const result = await page.evaluate(async (code) => {
  const lib = new Function(`${code}; return { morphDocument, parseSnapshot };`)();
  const out = {};
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  const first = `<!doctype html><html><head><style data-ubn="1">p{color:red}</style></head><body data-ubn="2" class="a"><nav data-ubn="3"><button data-ubn="4" class="burger">m</button><ul data-ubn="5" hidden><li data-ubn="6">one</li><li data-ubn="7">two</li></ul></nav><input data-ubn="8" type="text" id="q"><textarea data-ubn="9">tx</textarea><x-card data-ubn="10"><template shadowrootmode="open"><span data-ubn="11" class="s">in</span></template></x-card><p data-ubn="12">hello</p></body></html>`;
  frame.srcdoc = first;
  await new Promise((r) => (frame.onload = r));
  const d = frame.contentDocument;
  const el = (n) => d.querySelector(`[data-ubn="${n}"]`);
  const q = el(8);
  q.focus(); q.value = "typed text"; q.setSelectionRange(2, 5);
  el(9).value = "edited";
  const ul = el(5), li6 = el(6), li7 = el(7), p = el(12);
  const second = `<!doctype html><html><head><style data-ubn="1">p{color:blue}</style></head><body data-ubn="2" class="a open"><nav data-ubn="3"><button data-ubn="4" class="burger">m</button><ul data-ubn="5"><li data-ubn="7">two</li><li data-ubn="6">ONE</li><li data-ubn="20">three</li></ul></nav><input data-ubn="8" type="text" id="q" placeholder="p"><textarea data-ubn="9">server value</textarea><x-card data-ubn="10"><template shadowrootmode="open"><span data-ubn="11" class="s t">changed</span><b data-ubn="21">new</b></template></x-card><p data-ubn="12">hello world</p><footer data-ubn="22">f<y-icon data-ubn="23"><template shadowrootmode="open"><style>:host{display:inline-flex}</style><svg data-ubn="24"></svg></template></y-icon></footer></body></html>`;
  lib.morphDocument(d, lib.parseSnapshot(second));
  out.sameInput = el(8) === q;
  out.valueKept = q.value;
  out.focusKept = d.activeElement === q;
  out.selection = [q.selectionStart, q.selectionEnd];
  out.placeholder = q.getAttribute("placeholder");
  out.textareaKept = el(9).value;
  out.sameUl = el(5) === ul;
  out.hiddenRemoved = !ul.hasAttribute("hidden");
  out.order = [...ul.children].map((c) => c.textContent + ":" + c.getAttribute("data-ubn"));
  out.movedNotRecreated = el(6) === li6 && el(7) === li7;
  out.bodyClass = d.body.className;
  out.text = p.textContent;
  out.sameP = el(12) === p;
  out.style = d.querySelector("style").textContent;
  const host = el(10);
  out.shadow = [...host.shadowRoot.children].map((c) => c.getAttribute("data-ubn") + ":" + c.textContent + ":" + c.className);
  out.footer = !!el(22);
  // 差分で新しく出た要素の Shadow DOM（importNode では写らない）
  out.newShadow = el(23)?.shadowRoot ? [...el(23).shadowRoot.childNodes].map((c) => c.nodeName.toLowerCase()) : null;
  // 要素が消える・属性が消える
  const third = `<!doctype html><html><head><style data-ubn="1">p{color:blue}</style></head><body data-ubn="2"><nav data-ubn="3"><button data-ubn="4">m</button></nav><p data-ubn="12" title="t">x</p></body></html>`;
  lib.morphDocument(d, lib.parseSnapshot(third));
  out.removed = [!!el(5), !!el(8), !!el(10), !!el(22)];
  out.bodyClass2 = d.body.className;
  out.buttonClass = el(4).getAttribute("class");
  out.title = el(12).getAttribute("title");
  return out;
}, js);
assert.equal(result.sameInput, true, "同じ入力欄が残る");
assert.equal(result.valueKept, "typed text", "打った値が残る");
assert.equal(result.focusKept, true, "フォーカスが残る");
assert.deepEqual(result.selection, [2, 5], "選択が残る");
assert.equal(result.placeholder, "p", "属性は直る");
assert.equal(result.textareaKept, "edited", "textarea の中身は触らない");
assert.equal(result.sameUl, true);
assert.equal(result.hiddenRemoved, true, "hidden が外れる");
assert.deepEqual(result.order, ["two:7", "ONE:6", "three:20"], "並べ替え・文字・追加");
assert.equal(result.movedNotRecreated, true, "並べ替えは要素を動かす（作り直さない）");
assert.equal(result.bodyClass, "a open");
assert.equal(result.text, "hello world");
assert.equal(result.sameP, true);
assert.equal(result.style, "p{color:blue}", "style の中身が直る");
assert.deepEqual(result.shadow, ["11:changed:s t", "21:new:"], "Shadow DOM の中も直る");
assert.equal(result.footer, true);
assert.deepEqual(result.newShadow, ["style", "svg"], "新しく出た要素の Shadow DOM の中身も入る");
assert.deepEqual(result.removed, [false, false, false, false], "無くなった要素は消える");
assert.equal(result.bodyClass2, "", "属性が消える");
assert.equal(result.buttonClass, null);
assert.equal(result.title, "t");
await browser.close();
console.log("read-morph: ok");
