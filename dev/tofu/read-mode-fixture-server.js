// 読むモード（ブラウザパネル）の試験用ページと、本物の POST の受け口（試験用。tofu の中で動かす）。
// 使い方: tofu で `node read-mode-fixture-server.js`（127.0.0.1:3190）。サーバーのブラウザで http://127.0.0.1:3190/ を開き、
//   手元から dev/tofu/read-mode-panel.mjs（playwright-core が要る。ssh -L 3120/3121 で試験用の口へ）で操作を確かめる。
//   ダウンロードの試験は、downloads が本物へのジャンクションなので、落ちたファイル（fixture-*）を終わりに消す。
//   リンク／ボタン: #dl #jsdl（ファイル）・#blm #blmjs（BLM の deeplink）・#blobdl #datadl（blob は未対応）
// 試験用（コミットしない）: 読むモードの操作の転送を確かめるページと、本物の POST の受け口
const http = require("http");
const page = `<!doctype html><html><head><meta charset="utf-8"><title>fixture</title><style>body{font:16px sans-serif;padding:12px} #hvmenu{border:1px solid #888;padding:6px;background:#eef} [hidden]{display:none} #tall{height:2200px}</style></head><body>
<h1>fixture</h1>
<div id="hv" style="display:inline-block;padding:10px;border:1px solid #333">Hover me<ul id="hvmenu" hidden><li>menu item A</li><li>menu item B</li></ul></div>
<script>
 const hv=document.getElementById('hv'), m=document.getElementById('hvmenu');
 hv.addEventListener('mouseenter',()=>{m.hidden=false}); hv.addEventListener('mouseleave',()=>{m.hidden=true});
</script>
<hr>
<label>typing <input id="t" autocomplete="off"></label> <span id="echo">typed: </span>
<script>document.getElementById('t').addEventListener('input',e=>{document.getElementById('echo').textContent='typed: '+e.target.value})</script>
<hr>
<label>key <input id="k"></label> <span id="keyout">no key</span>
<script>document.getElementById('k').addEventListener('keydown',e=>{if(e.key==='Enter')document.getElementById('keyout').textContent='enter pressed'})</script>
<hr>
<form id="login"><input name="u" id="u" placeholder="user"><input type="password" name="p" id="p" placeholder="pass"><button id="lb">Login (JS)</button> <span id="res">not logged in</span></form>
<script>document.getElementById('login').addEventListener('submit',e=>{e.preventDefault();document.getElementById('res').textContent='login '+e.target.u.value+'/'+e.target.p.value.length})</script>
<hr>
<form id="post" method="post" action="/post"><input name="user" id="pu"><input type="password" name="pw" id="pp"><label><input type="checkbox" name="remember" value="yes" id="rm"> remember</label><button id="pb">Post</button></form>
<hr>
<a id="dl" href="/file.bin">file link</a>
<button id="jsdl" type="button" onclick="location.href='/file.bin?js=1'">JS download</button>
<a id="blm" href="/deeplink">BLM link (https→302→scheme)</a>
<button id="blmjs" type="button" onclick="location.href='/deeplink?js=1'">BLM JS</button>
<button id="blobdl" type="button" onclick="const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['hello blob file'],{type:'text/plain'}));a.download='fixture-blob.txt';document.body.appendChild(a);a.click()">blob download</button>
<button id="datadl" type="button" onclick="const a=document.createElement('a');a.href='data:text/plain;base64,aGVsbG8gZGF0YQ==';a.download='fixture-data.txt';document.body.appendChild(a);a.click()">data download</button>
<div id="sc">scrollY=0</div>
<script>window.addEventListener('scroll',()=>{document.getElementById('sc').textContent='scrollY='+Math.round(scrollY)})</script>
<div id="tall"></div>
</body></html>`;
http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/post") {
    let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Set-Cookie": "fx=posted; Path=/" });
      res.end(`<!doctype html><title>posted</title><p id="r">POSTED: ${b}</p><a href="/cookie">cookie</a>`);
    });
    return;
  }
  if (req.url.startsWith("/file.bin")) { res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Disposition": 'attachment; filename="fixture-file.bin"' }); res.end(Buffer.alloc(2048, 7)); return; }
  if (req.url.startsWith("/deeplink")) { res.writeHead(302, { Location: "booth-library-manager://open?item=1&token=TESTTOKEN" }); res.end(); return; }
  if (req.url === "/canvas") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(`<!doctype html><title>canvas</title><p>2d</p><canvas id="c2" width="200" height="100"></canvas><p>webgl</p><canvas id="cg" width="200" height="100"></canvas><script>const c=document.getElementById("c2").getContext("2d");c.fillStyle="#e33";c.fillRect(0,0,200,100);c.fillStyle="#fff";c.font="30px sans-serif";c.fillText("CANVAS",20,60);const g=document.getElementById("cg").getContext("webgl");g.clearColor(0.1,0.4,0.9,1);g.clear(g.COLOR_BUFFER_BIT);</script>`); return; }
  if (req.url === "/clock") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(`<!doctype html><title>clock</title><p>count <b id="n">0</b></p><script>let n=0;setInterval(()=>{document.getElementById("n").textContent=String(++n)},1000)</script>`); return; }
  if (req.url === "/cookie") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(`<!doctype html><title>cookie</title><p id="r">COOKIE: ${req.headers.cookie || "none"}</p>`); return; }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(page);
}).listen(3190, "127.0.0.1");
