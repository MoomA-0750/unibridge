// ブラウザパネルの「読むモード」（packages/backend/src/browser/readable.ts）を確かめる。
//   cd packages/backend && npx tsx ../../dev/checks/browser-readable.check.mts
// 偽の MHTML（Blink の出力と同じ形: multipart/related・base64 と quoted-printable）で、次を確かめる:
//   - 部品に分かれる・CSS（link/style/@import/url()）と画像・フォントが data: URL で埋め込まれる
//   - スクリプト・iframe・on… 属性・meta refresh・base が除かれ、CSP が付く（外へ読みに行かない）
//   - リンク・フォームの行き先が絶対 URL になる（javascript: は無効化）
//   - 大きすぎる画像は埋め込まない・遅延読み込み（data-src）の画像を拾う
import assert from "node:assert/strict";
import { registerUrl, urlRef, isResourceId, putResource, getResource } from "../../packages/backend/src/browser/resource-store.ts";
import { withFontFallback, withUiFont, withUiFontDecls, loadedWebFamilies, MAX_IMAGE_BYTES, MAX_TOTAL_BYTES, fetchFonts, clearFontCache, isPublicHost, parseMhtml, toReadable, staticDefinedSelectors, applyFormState } from "../../packages/backend/src/browser/readable.ts";

const B = "----MultipartBoundary--abc123";
const page = "https://shop.example.com/items/1?x=1";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const big = Buffer.alloc(MAX_IMAGE_BYTES + 10, 1);

const qp = (s: string) => Buffer.from(s, "utf8").toString("latin1").replace(/[^\x20-\x7e\r\n]/g, (c) => "=" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")).replace(/=3D/g, "=3D");
// quoted-printable: "=" を =3D に、日本語は UTF-8 のバイトを =XX に
function toQp(s: string): string {
  let out = "";
  for (const b of Buffer.from(s, "utf8")) out += b === 0x3d ? "=3D" : b >= 0x20 && b < 0x7f || b === 0x0a || b === 0x0d ? String.fromCharCode(b) : "=" + b.toString(16).toUpperCase().padStart(2, "0");
  return out;
}
void qp;

const html = `<!DOCTYPE html><html lang="ja"><head><title>商品</title>
<base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example/">
<link rel="stylesheet" href="https://shop.example.com/a.css" media="screen">
<link rel="stylesheet" href="https://cdn.example.com/missing.css">
<link rel="icon" href="/favicon.ico"><link rel="preload" href="/x.js" as="script">
<style>.hero{background:url("/bg.png")} @font-face{font-family:F;src:url(/f.woff2)}</style>
<script>alert(1)</script></head><body onload="alert(2)">
<h1 onclick="alert(3)" style="background:url(/bg.png)">こんにちは</h1>
<img src="/p.png" srcset="/p.png 1x, /p2.png 2x" alt="a"><img src="/huge.png" alt="b"><img src="/ph.gif" data-src="/p.png" alt="c">
<picture><source srcset="/p.png"><img src="/p.png"></picture>
<a href="/items/2" target="_blank">次</a> <a href="javascript:alert(4)">js</a> <a href="#frag">frag</a> <a href="mailto:a@b.c">m</a>
<form action="/search" method="get"><input name="q" value="x"></form>
<iframe src="https://ads.example.com/"></iframe><noscript>no js</noscript><object data="x.swf"></object>
</body></html>`;
const css = "@import url('https://shop.example.com/b.css'); .x{background:url(p.png)}";
const css2 = ".y{color:red}";

const mhtml = [
  `From: <Saved by Blink>`,
  `Snapshot-Content-Location: ${page}`,
  `MIME-Version: 1.0`,
  `Content-Type: multipart/related; type="text/html"; boundary="${B}"`,
  ``,
  `--${B}`,
  `Content-Type: text/html`,
  `Content-ID: <frame-1@mhtml.blink>`,
  `Content-Transfer-Encoding: quoted-printable`,
  `Content-Location: ${page}`,
  ``,
  toQp(html),
  `--${B}`,
  `Content-Type: text/css`,
  `Content-Transfer-Encoding: quoted-printable`,
  `Content-Location: https://shop.example.com/a.css`,
  ``,
  toQp(css),
  `--${B}`,
  `Content-Type: text/css`,
  `Content-Transfer-Encoding: quoted-printable`,
  `Content-Location: https://shop.example.com/b.css`,
  ``,
  toQp(css2),
  `--${B}`,
  `Content-Type: image/png`,
  `Content-Transfer-Encoding: base64`,
  `Content-Location: https://shop.example.com/p.png`,
  ``,
  png.toString("base64"),
  `--${B}`,
  `Content-Type: image/png`,
  `Content-Transfer-Encoding: base64`,
  `Content-Location: https://shop.example.com/bg.png`,
  ``,
  png.toString("base64"),
  `--${B}`,
  `Content-Type: image/png`,
  `Content-Transfer-Encoding: base64`,
  `Content-Location: https://shop.example.com/huge.png`,
  ``,
  big.toString("base64"),
  `--${B}`,
  `Content-Type: font/woff2`,
  `Content-Transfer-Encoding: base64`,
  `Content-Location: https://shop.example.com/f.woff2`,
  ``,
  Buffer.from("fontdata").toString("base64"),
  `--${B}--`,
  ``,
].join("\r\n");

const parts = parseMhtml(mhtml);
assert.equal(parts.length, 7, "部品に分かれる");
assert.equal(parts[0].type, "text/html");
assert.ok(parts[0].body.toString("utf8").includes("こんにちは"), "quoted-printable の日本語を戻せる");
assert.deepEqual(parts.find((p) => p.location.endsWith("p.png"))!.body, png, "base64 を戻せる");

const r = toReadable(mhtml, page, "商品");
const h = r.html;
assert.equal(r.url, page);
// 除かれる
assert.equal(/<script/i.test(h), false, "script なし");
assert.equal(/alert\(/.test(h), false, "スクリプトの中身・on… なし");
assert.equal(/\son\w+=/i.test(h), false, "on… 属性なし");
assert.equal(/<iframe/i.test(h) || /ads\.example/.test(h), false, "iframe なし");
assert.ok(h.includes("[embedded content]"));
assert.equal(/<noscript|<object|<base\b|http-equiv="refresh"|evil\.example/i.test(h), false, "noscript・object・base・meta refresh なし");
assert.equal(/<link\b/i.test(h), false, "link は style になる（icon・preload は消える）");
assert.equal(/<source\b|srcset/i.test(h), false, "source・srcset なし");
// 埋め込まれる
assert.ok(/<style media="screen">/.test(h), "link の CSS が style に");
assert.ok(h.includes(".y{color:red}"), "@import の CSS も埋め込まれる");
assert.ok(h.includes(`url("data:image/png;base64,${png.toString("base64")}")`), "CSS の url() が data: に");
assert.ok(h.includes("data:font/woff2;base64,"), "フォントが data: に");
assert.equal(/url\(\s*["']?\/?(bg|f)\.|https:\/\/shop\.example\.com\/(bg|f|p)\./.test(h), false, "外の URL が残らない");
assert.ok(h.includes(`<img src="data:image/png;base64,${png.toString("base64")}" alt="a">`), "img が data: に");
assert.ok(/<img src="data:image\/gif;base64,[^"]+" alt="b">/.test(h), "大きすぎる画像は透明の 1 画素に");
assert.ok(h.includes(`src="data:image/png;base64,${png.toString("base64")}" alt="c"`), "遅延読み込みの画像（data-src）を拾う");
assert.equal(r.stats.skipped >= 1, true);
// リンク・フォーム
assert.ok(h.includes('<a href="https://shop.example.com/items/2">次</a>'), "リンクは絶対 URL・target は外す");
assert.ok(h.includes('<a href="#">js</a>'), "javascript: は無効化");
assert.ok(h.includes('<a href="#frag">frag</a>'), "ページ内リンクはそのまま");
assert.ok(h.includes('<a href="mailto:a@b.c">m</a>'));
assert.ok(h.includes('<form action="https://shop.example.com/search" method="get">'), "フォームの行き先も絶対 URL");
// CSP・文字コード
assert.ok(/<head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:;/.test(h), "head の先頭に文字コードと CSP");
assert.ok(/^<!doctype html>/i.test(h));
assert.ok(h.includes("こんにちは"), "日本語は壊れない");
// 形が違う入力
assert.equal(toReadable("", page).html, "");
assert.equal(toReadable("not mhtml", page).html, "");
// 全体の上限（大量の画像）
const many = Array.from({ length: 12 }, (_, i) => [`--${B}`, "Content-Type: image/png", "Content-Transfer-Encoding: base64", `Content-Location: https://shop.example.com/m${i}.png`, "", Buffer.alloc(1_900_000, i + 1).toString("base64")].join("\r\n")).join("\r\n");
const htmlMany = `<html><head></head><body>${Array.from({ length: 12 }, (_, i) => `<img src="/m${i}.png">`).join("")}</body></html>`;
// MHTML に入らないフォント（CDP で別に取ったもの）を埋め込む
const withFont = toReadable(mhtml, page, "商品", [{ url: "https://shop.example.com/f.woff2", type: "font/woff2", body: Buffer.from("x") }]);
assert.ok(withFont.html.includes("data:font/woff2;base64,"));
// 宣言的 Shadow DOM の古い属性名を今の名前に
const sd = toReadable(
  [`Content-Type: multipart/related; boundary="${B}"`, "", `--${B}`, "Content-Type: text/html", "Content-Transfer-Encoding: quoted-printable", `Content-Location: ${page}`, "", toQp('<html><head></head><body><x-menu><template shadowmode="open"><slot name="b"></slot></template><button slot="b">m</button></x-menu></body></html>'), `--${B}--`, ""].join("\r\n"),
  page,
);
assert.ok(sd.html.includes('<template shadowrootmode="open">') && !sd.html.includes("shadowmode="), "shadowmode → shadowrootmode");
// フォントの取得: 公開のホストだけ・Cookie なし・大きすぎるものは取らない
for (const h of ["localhost", "127.0.0.1", "10.1.2.3", "192.168.0.5", "172.16.0.1", "100.100.1.1", "169.254.1.1", "foo.local", "[::1]", "2001:db8::1"]) assert.equal(isPublicHost(h), false, `取りに行かない: ${h}`);
for (const h of ["fonts.gstatic.com", "static.booth.pm", "8.8.8.8"]) assert.equal(isPublicHost(h), true, h);
const calls: { url: string; headers: Record<string, string> }[] = [];
const got = await fetchFonts(
  [{ url: "https://fonts.gstatic.com/a.woff2", mime: "font/woff2" }, { url: "http://192.168.1.1/x.woff2", mime: "font/woff2" }, { url: "https://cdn.example.com/big.woff2", mime: "font/woff2" }, { url: "file:///etc/passwd", mime: "font/woff2" }],
  "https://shop.example.com/",
  async (url, init) => {
    calls.push({ url, headers: init.headers });
    const big2 = url.includes("big");
    return { ok: true, headers: { get: (n: string) => (n === "content-length" && big2 ? String(5_000_000) : null) }, arrayBuffer: async () => new Uint8Array(big2 ? 10 : 4).buffer };
  },
);
assert.deepEqual(calls.map((c) => c.url), ["https://fonts.gstatic.com/a.woff2", "https://cdn.example.com/big.woff2"], "私用アドレス・file: は取りに行かない");
assert.equal(calls.every((c) => !Object.keys(c.headers).some((k) => /cookie|authorization/i.test(k))), true, "Cookie を付けない");
assert.deepEqual(got.map((g) => g.url), ["https://fonts.gstatic.com/a.woff2"], "大きすぎるフォントは取らない");
// 取ったフォントは URL で覚える（2 回目はネットへ行かない。取れなかったものも、しばらく取りに行かない）
calls.length = 0;
const again2 = await fetchFonts([{ url: "https://fonts.gstatic.com/a.woff2", mime: "font/woff2" }, { url: "https://cdn.example.com/big.woff2", mime: "font/woff2" }], "https://shop.example.com/", async (url) => {
  calls.push({ url, headers: {} });
  return { ok: true, headers: { get: () => null }, arrayBuffer: async () => new Uint8Array(4).buffer };
});
assert.equal(calls.length, 0, "覚えたフォント・取れなかったフォントは取りに行かない");
assert.deepEqual(again2.map((g) => g.url), ["https://fonts.gstatic.com/a.woff2"]);
clearFontCache();
// split（配る形）: 画像・フォントは埋め込まず、内容の印で参照し、中身は onResource に渡す（上限は 1 つの大きさだけ）
const served = new Map<string, { type: string; len: number }>();
const sp = toReadable(mhtml, page, "商品", [], { split: true, onResource: (id, type, body) => served.set(id, { type, len: body.length }) });
assert.equal(/data:image\/png;base64,iVBOR/.test(sp.html), false, "split では画像の中身は HTML に入らない");
const ids = [...sp.html.matchAll(/ub-res:\/\/([0-9a-f]{16})/g)].map((m) => m[1]);
assert.ok(ids.length >= 3, "画像・CSS の url() が印になる");
for (const id of ids) assert.ok(served.has(id), "印ごとに中身を渡す");
assert.ok(sp.html.includes("__UB_ORIGIN__"), "CSP に画面の生まれの置き場所");
assert.ok(/<img[^>]*loading="lazy"[^>]*>/.test(sp.html), "画像はネイティブの遅延読み込み");
const sp2 = toReadable(mhtml, page, "商品", [], { split: true });
assert.equal(sp2.html, sp.html, "HTML は同じ（印は内容で決まる）");
// 大きい画像（埋め込みでは上限を超える）も配る形なら欠けない。ただし 1 つの上限（8MB）は超えない
const bigPart = (n: number, kb: number) => [`--${B}`, "Content-Type: image/jpeg", "Content-Transfer-Encoding: base64", `Content-Location: https://shop.example.com/b${n}.jpg`, "", Buffer.alloc(kb * 1024, n + 1).toString("base64")].join("\r\n");
const htmlBig = `<html><head></head><body>${Array.from({ length: 30 }, (_, i) => `<img src="/b${i}.jpg">`).join("")}<img src="/b99.jpg"></body></html>`;
const m4 = [`Content-Type: multipart/related; boundary="${B}"`, "", `--${B}`, "Content-Type: text/html", "Content-Transfer-Encoding: quoted-printable", `Content-Location: ${page}`, "", toQp(htmlBig), ...Array.from({ length: 30 }, (_, i) => bigPart(i, 700)), bigPart(99, 9000), `--${B}--`, ""].join("\r\n");
const given = new Map<string, number>();
const r4 = toReadable(m4, page, "", [], { split: true, onResource: (id, _t, body) => given.set(id, body.length) });
assert.equal(given.size, 30, "700KB × 30 枚（21MB）でも全部配る（埋め込みなら上限で欠ける）");
assert.equal(r4.stats.skipped, 1, "9MB の 1 枚だけは上限（8MB）で配らない");
// 同じ画像を何度使っても、上限は 1 回しか消費しない（下の方の画像が欠けない）
const one = [`--${B}`, "Content-Type: image/png", "Content-Transfer-Encoding: base64", `Content-Location: https://shop.example.com/same.png`, "", Buffer.alloc(1_400_000, 7).toString("base64")].join("\r\n");
const htmlSame = `<html><head></head><body>${Array.from({ length: 20 }, () => `<img src="/same.png">`).join("")}</body></html>`;
const m3 = [`Content-Type: multipart/related; boundary="${B}"`, "", `--${B}`, "Content-Type: text/html", "Content-Transfer-Encoding: quoted-printable", `Content-Location: ${page}`, "", toQp(htmlSame), one, `--${B}--`, ""].join("\r\n");
const r3 = toReadable(m3, page);
assert.equal(r3.stats.skipped, 0, "同じ画像 20 回でも、欠けない");
assert.equal(r3.stats.inlined, 1, "埋め込みの消費は 1 回");
// 要素の印（data-ubn。画面で押された要素をサーバーのページの同じ要素に結ぶ）は残る（Shadow DOM の中も）
const un = toReadable(
  [`Content-Type: multipart/related; boundary="${B}"`, "", `--${B}`, "Content-Type: text/html", "Content-Transfer-Encoding: quoted-printable", `Content-Location: ${page}`, "", toQp('<html><head></head><body data-ubn="0"><button data-ubn="1" class="burger">m</button><x-menu data-ubn="2"><template shadowmode="open"><nav data-ubn="3"><a data-ubn="4" href="/x">x</a></nav></template></x-menu></body></html>'), `--${B}--`, ""].join("\r\n"),
  page,
  "",
  [],
  { split: true },
);
assert.ok(un.html.includes('<button data-ubn="1" class="burger"') && un.html.includes('<nav data-ubn="3">') && un.html.includes('<a data-ubn="4" href="https://shop.example.com/x">'), "data-ubn が残る");
const m2 = [`Content-Type: multipart/related; boundary="${B}"`, "", `--${B}`, "Content-Type: text/html", "Content-Transfer-Encoding: quoted-printable", `Content-Location: ${page}`, "", toQp(htmlMany), many, `--${B}--`, ""].join("\r\n");
const r2 = toReadable(m2, page);
assert.ok(r2.stats.bytes < MAX_TOTAL_BYTES * 1.5, "全体の上限を（HTML 自体を除いて）超えない");
assert.ok(r2.stats.skipped > 0, "上限を超えた分は埋め込まない");
// 埋め込み（iframe）: MHTML の中身（cid:frame-…）を入れ子の静的なコピー（srcdoc・スクリプトなし）で出す。見えない枠は除く
{
  const FB = "----fb";
  const top = `<html><body><iframe src="cid:frame-2@mhtml.blink" width="300" height="200" onload="x()"></iframe><iframe src="cid:frame-3@mhtml.blink" style="display:none"></iframe><iframe src="https://ads.example/"></iframe></body></html>`;
  const inner = `<html><head><script>evil()</script></head><body><p onclick="y()">中の文</p><img src="/p.png"><a href="/next">次</a></body></html>`;
  const m = [`Content-Type: multipart/related; boundary="${FB}"`, ``,
    `--${FB}`, `Content-Type: text/html`, `Content-ID: <frame-1@mhtml.blink>`, `Content-Transfer-Encoding: quoted-printable`, `Content-Location: ${page}`, ``, toQp(top),
    `--${FB}`, `Content-Type: text/html`, `Content-ID: <frame-2@mhtml.blink>`, `Content-Transfer-Encoding: quoted-printable`, `Content-Location: https://embed.example.com/w`, ``, toQp(inner),
    `--${FB}`, `Content-Type: text/html`, `Content-ID: <frame-3@mhtml.blink>`, `Content-Transfer-Encoding: quoted-printable`, `Content-Location: https://ads.example/hidden`, ``, toQp("<p>hidden</p>"),
    `--${FB}`, `Content-Type: image/png`, `Content-Transfer-Encoding: base64`, `Content-Location: https://embed.example.com/p.png`, ``, png.toString("base64"),
    `--${FB}--`, ``].join("\r\n");
  const fr = toReadable(m, page, "", [], { split: true });
  const frames = [...fr.html.matchAll(/<iframe\b[^>]*>/g)].map((x) => x[0]);
  assert.equal(frames.length, 1, "中身のある見える枠だけ iframe に（見えない枠は除く・中身の無い枠は箱）");
  assert.ok(/sandbox="allow-same-origin"/.test(frames[0]) && /srcdoc="/.test(frames[0]) && !/onload/.test(frames[0]), "srcdoc・スクリプトなし・on 属性なし");
  assert.ok(fr.html.includes("[embedded content]"), "中身の無い枠は箱");
  assert.ok(!fr.html.includes("hidden"), "見えない枠の中身は出さない");
  const doc = frames[0].match(/srcdoc="([^"]*)"/)![1].replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  assert.ok(doc.includes("中の文") && !/<script/i.test(doc) && !/onclick/.test(doc), "中身も消毒する");
  assert.ok(/Content-Security-Policy/.test(doc), "中身にも CSP");
  assert.ok(doc.includes('href="https://embed.example.com/next"'), "中身のリンクは枠の URL で絶対 URL に");
  assert.ok(/ub-res:\/\/[0-9a-f]{16}/.test(doc), "中身の画像も配る印に");
}
// URL の印: MHTML に無い画像（まだ読んでいなかった遅延読み込み）は、配る形なら URL の印（u…）にして、画面が近づいたらサーバーが取る
{
  const asked: string[] = [];
  const r = toReadable(mhtml, page, "", [], { split: true, onUrl: (u) => (asked.push(u), registerUrl("t1", u, page)) });
  assert.ok(asked.includes("https://shop.example.com/huge.png") || asked.length > 0, "MHTML に無い画像の URL を頼む");
  assert.ok(/ub-res:\/\/u[0-9a-f]{15}/.test(r.html), "URL の印が入る");
  assert.ok(!asked.some((u) => !/^https?:/.test(u)), "http(s) だけ");
  const id = registerUrl("t1", "https://cdn.example.com/a.png", page);
  assert.ok(isResourceId(id) && id.startsWith("u"));
  assert.deepEqual(urlRef(id), { tab: "t1", url: "https://cdn.example.com/a.png", referer: page }, "登録した URL だけ引ける");
  assert.notEqual(registerUrl("t2", "https://cdn.example.com/a.png", page), id, "タブが違えば別の印");
  assert.equal(urlRef("u000000000000000"), null, "登録していない印は引けない");
  putResource(id, { type: "text/html", body: Buffer.from("<script>") });
  assert.equal(getResource(id), null, "画像・フォント以外は置かない");
  putResource(id, { type: "image/png", body: png });
  assert.ok(getResource(id), "URL の印で取ったものを置ける");
}
// canvas・video: サーバーで撮った絵があれば、同じ印・大きさの画像に置き換える（無ければそのまま）
{
  const H = "----sh";
  const m = [`Content-Type: multipart/related; boundary="${H}"`, ``, `--${H}`, `Content-Type: text/html`, `Content-Transfer-Encoding: quoted-printable`, `Content-Location: ${page}`, ``,
    toQp(`<html><body><canvas data-ubn="5" width="300" height="150" class="c">fallback</canvas><video data-ubn="6" src="/v.mp4">no video</video><canvas data-ubn="7"></canvas></body></html>`), `--${H}--`, ``].join("\r\n");
  const r = toReadable(m, page, "", [], { split: true, shots: new Map([["5", "ub-res://aaaaaaaaaaaaaaaa"], ["6", "ub-res://bbbbbbbbbbbbbbbb"]]) });
  assert.ok(/<img [^>]*data-ubn="5"[^>]*src="ub-res:\/\/aaaaaaaaaaaaaaaa"/.test(r.html), "canvas → 絵");
  assert.ok(/<img [^>]*data-ubn="6"[^>]*src="ub-res:\/\/bbbbbbbbbbbbbbbb"/.test(r.html), "video → 絵");
  assert.ok(!r.html.includes("fallback") && !r.html.includes("no video"), "中の代わりの文は出さない");
  assert.ok(/<canvas data-ubn="7"/.test(r.html), "絵の無い canvas はそのまま");
  // 名前が video で始まる独自の部品（video-player）は置き換えない（中の本物の video に絵が当たる）
  const m2 = m.replace("<canvas data-ubn=3D\"5\"", "<video-player data-ubn=3D\"9\"><video data-ubn=3D\"8\"></video></video-player><canvas data-ubn=3D\"5\"");
  const r5 = toReadable(m2, page, "", [], { split: true, shots: new Map([["8", "ub-res://cccccccccccccccc"]]) });
  assert.ok(/<video-player data-ubn="9"><img [^>]*data-ubn="8"[^>]*src="ub-res:\/\/cccccccccccccccc"/.test(r5.html), "video-player の中の video に絵: " + r5.html.slice(0, 300));
}
// Blink の MHTML の癖（12-03 BOOTH の崩れ）: (1) <style> を全部 <head> の先頭へ cid: の link として移し、本物の <link> は
// その場に残す → 撮る前に付けた印（data-ub-sheet・data-ub-sheets）で元の順に戻す (2) Shadow DOM の中の <style> を落とす
// → 撮る前に集めた CSS（opts.shadowCss・持ち主の data-ub-sc）を宣言的 Shadow DOM の先頭へ戻す (3) 独自の部品は全部
// 「未定義」になる → :defined を「元で未定義だった印」（data-ub-undef）に置き換える
{
  const H = "----ord";
  const part = (type: string, loc: string, body: string, cid = "") => [`--${H}`, `Content-Type: ${type}`, ...(cid ? [`Content-ID: <${cid}>`] : []), `Content-Transfer-Encoding: quoted-printable`, `Content-Location: ${loc}`, ``, toQp(body)];
  const doc = `<html data-ub-sheets="2"><head><link rel="stylesheet" type="text/css" href="cid:css-1@mhtml.blink" /><link rel="stylesheet" type="text/css" href="cid:css-2@mhtml.blink" />` +
    `<link rel="stylesheet" href="https://shop.example.com/base.css" data-ub-sheet="0"><link rel="stylesheet" href="https://shop.example.com/late.css" data-ub-sheet="2"></head>` +
    `<body><x-icon class="block" data-ub-sc="k1"><template shadowmode="open"><svg></svg></template></x-icon><y-thing data-ub-undef=""></y-thing></body></html>`;
  const m = [`Content-Type: multipart/related; boundary="${H}"`, ``,
    ...part("text/html", page, doc),
    ...part("text/css", "cid:css-1@mhtml.blink", ".inl1{position:static}", "css-1@mhtml.blink"),
    ...part("text/css", "cid:css-2@mhtml.blink", ".inl2{color:red}", "css-2@mhtml.blink"),
    ...part("text/css", "https://shop.example.com/base.css", ".base{position:absolute}"),
    ...part("text/css", "https://shop.example.com/late.css", ".late{color:blue} x-icon:not(:defined){display:inline-flex} y-thing:defined{color:green}"),
    `--${H}--`, ``].join("\r\n");
  const r = toReadable(m, page, "", [], { split: true, shadowCss: { k1: ":host{display:inline-flex} svg{width:16px}" } });
  const at = (k: string) => r.html.indexOf(k);
  assert.ok(at(".base{") >= 0 && at(".inl1{") >= 0 && at(".inl2{") >= 0 && at(".late{") >= 0, "4 つとも入る");
  assert.ok(at(".base{") < at(".inl1{") && at(".inl1{") < at(".inl2{") && at(".inl2{") < at(".late{"), "元の順（link → style → style → link）に戻る: " + [".base{", ".inl1{", ".inl2{", ".late{"].map(at).join(","));
  assert.ok(/<x-icon[^>]*data-ub-sc="k1"[^>]*><template shadowrootmode="open"><style>:host\{display:inline-flex\} svg\{width:16px\}<\/style><svg>/.test(r.html), "Shadow DOM の CSS を戻す");
  assert.ok(r.html.includes("x-icon[data-ub-undef]{display:inline-flex}"), ":not(:defined) → 元で未定義の印");
  assert.ok(r.html.includes("y-thing:not([data-ub-undef]){color:green}"), ":defined → 印が無いもの");
  // 印が無い（frame の中・数が合わない）ときは並べ替えない
  const r2 = toReadable(m.replace('data-ub-sheets=3D"2"', 'data-ub-sheets=3D"3"'), page, "", [], { split: true });
  assert.ok(r2.html.indexOf(".inl1{") < r2.html.indexOf(".base{"), "数が合わなければそのまま");
  // ページが自分で置いた印（constructor など、Object の継承したプロパティの名前）で落ちない
  const r3 = toReadable(m.replace('data-ub-sc=3D"k1"', 'data-ub-sc=3D"constructor"'), page, "", [], { split: true, shadowCss: { k1: "a{}" } });
  assert.ok(r3.html.includes("<x-icon") && !r3.html.includes("<style>a{}"), "継承したプロパティは引かない");
  // 同じ部品が多くても、戻す CSS の合計は上限まで（MAX_SHADOW_CSS_BYTES）
  const many = m.replace(/<x-icon class=3D"block" data-ub-sc=3D"k1">/, "<x-icon class=3D\"block\" data-ub-sc=3D\"k1\">".repeat(1)).replace("</body>", '<i-c data-ub-sc=3D"big"><template shadowmode=3D"open"></template></i-c>'.repeat(200) + "</body>");
  const r4 = toReadable(many, page, "", [], { split: true, shadowCss: { k1: "a{}", big: "b{}".repeat(20_000) } });
  assert.ok(r4.stats.bytes < 5 * 1024 * 1024, "出力が膨らまない: " + r4.stats.bytes);
  assert.equal(staticDefinedSelectors("a:hover{}"), "a:hover{}");
  assert.equal(staticDefinedSelectors("p-a:not( :defined ), p-b:defined-x{}"), "p-a[data-ub-undef], p-b:defined-x{}");
}
// UI の字体は、読み込めたウェブフォントの直後・端末の字体（Meiryo など）より前に挟む（端末の字体に負けない）
const wf = new Set(["barlow", "font awesome 6"]);
const fam = (s: string) => s.split(",").map((x) => x.trim().replace(/"/g, ""));
assert.deepEqual(fam(withUiFont('"Hiragino Kaku Gothic ProN", Meiryo, sans-serif', wf)!), ["UBMurecho", "Hiragino Kaku Gothic ProN", "Meiryo", "sans-serif"], "端末の字体より前");
assert.deepEqual(fam(withUiFont("Barlow, Meiryo, sans-serif", wf)!), ["Barlow", "UBMurecho", "Meiryo", "sans-serif"], "ウェブフォントの後ろ");
assert.deepEqual(fam(withUiFont('"Font Awesome 6"', wf)!), ["Font Awesome 6", "UBMurecho"], "アイコンフォントは先頭のまま");
assert.deepEqual(fam(withUiFont("Consolas, monospace", wf)!), ["UBCode", "UBMurecho", "Consolas", "monospace"], "等幅は UI の等幅");
assert.equal(withUiFont("inherit", wf), null);
assert.equal(withUiFont("var(--f)", wf), null);
assert.ok(/!important$/.test(withUiFont("Arial, sans-serif !important", wf)!), "!important を残す");
// font の一括指定と style 属性
assert.ok(/font:700 13px\/1.5 "UBMurecho",\s*Arial, sans-serif/.test(withUiFontDecls("a{font:700 13px/1.5 Arial, sans-serif}", wf)), withUiFontDecls("a{font:700 13px/1.5 Arial, sans-serif}", wf));
assert.ok(/font: bold 1em "UBMurecho",\s*Meiryo/.test(withUiFontDecls("font: bold 1em Meiryo", wf)), withUiFontDecls("font: bold 1em Meiryo", wf));
assert.equal(withUiFontDecls("a{font:inherit}", wf), "a{font:inherit}");
// 読み込めたウェブフォントの名前（url が配る印・data: のものだけ。取れずに url() になったものは入らない）
assert.deepEqual([...loadedWebFamilies('@font-face{font-family:"Barlow";src:url("ub-res://ab")} @font-face{font-family:Gone;src:url()}')], ["barlow"]);
// 字体の代わり（UBMurecho）は、規則の font-family には足すが、@font-face の宣言（1 つの名前）には足さない
const ff = withFontFallback('@font-face{font-family:"booth font";src:url(x.ttf)} body{font-family:Barlow,sans-serif} @font-face{font-family:Barlow;src:url(y.woff2)}');
assert.ok(ff.includes('@font-face{font-family:"booth font";src:url(x.ttf)}') && ff.includes("@font-face{font-family:Barlow;src:url(y.woff2)}"), "@font-face は触らない");
assert.ok(/body\{font-family:Barlow, "UBMurecho",sans-serif\}/.test(ff) || ff.includes('"UBMurecho"'), "規則には足す");
// 入力欄・選択欄・チェックの今の値（撮る前に印 data-ubn ごとに集めたもの）が、写しの属性になる
{
  const f = applyFormState(`<select class="a" data-ubn="1"><option value="x" selected>X</option><option class="a selected b">Y</option><option value="z">Z</option></select>`
    + `<input type="text" value="old" data-ubn="2"><input type="checkbox" checked data-ubn="3"><input type="radio" data-ubn="4">`
    + `<textarea name="t" data-ubn="5">old</textarea><select data-ubn="6"><option selected>A</option></select><input data-ubn="7" value="keep">`,
    { 1: { s: 2 }, 2: { v: `new & "q" &lt;b&gt; <x>` }, 3: { c: false }, 4: { c: true }, 5: { v: "a</textarea>b" }, 6: { s: -1 } });
  assert.ok(f.includes(`<select class="a" data-ubn="1"><option value="x">X</option><option class="a selected b">Y</option><option value="z" selected>Z</option></select>`), "選択欄は n 番目を選ぶ（class の中の語は消さない）");
  assert.ok(f.includes(`<input type="text" data-ubn="2" value="new &amp; &quot;q&quot; &amp;lt;b&amp;gt; &lt;x&gt;">`), "入力欄の今の値（打った文字のまま）");
  assert.ok(f.includes(`<input type="checkbox" data-ubn="3">`) && f.includes(`<input type="radio" data-ubn="4" checked>`), "チェックの今の状態");
  assert.ok(f.includes(`<textarea name="t" data-ubn="5">a&lt;/textarea>b</textarea>`), "textarea の中身（閉じ札を作らせない）");
  assert.ok(f.includes(`<select data-ubn="6"><option>A</option></select>`), "何も選ばない選択欄");
  assert.ok(f.includes(`<input data-ubn="7" value="keep">`), "集めていない欄はそのまま");
}
console.log("browser-readable: ok");
