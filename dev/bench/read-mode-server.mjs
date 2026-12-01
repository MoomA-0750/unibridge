// 読むモードのサーバー側の時間（Server-Timing）と大きさを測る。backend が動いている前提。
//   node dev/bench/read-mode-server.mjs [backend=http://localhost:3001]
// 各ページ: 開いて読み込みを待つ → 1 回目（prep あり）→ 2 回目（prep なし＝変化での取り直し）
const B = process.argv[2] ?? "http://localhost:3001";
const TAB = "bench";
const PAGES = [
  "https://ja.wikipedia.org/wiki/VRChat",
  "https://booth.pm/ja/items/4035411",
  "https://developer.mozilla.org/ja/docs/Web/HTML/Element/iframe",
  "https://news.ycombinator.com/",
  "https://github.com/vrchat-community/creator-companion",
];
const post = async (path, body) => {
  const t0 = performance.now();
  const r = await fetch(`${B}/api/browser${path}?tab=${TAB}`, { method: "POST", headers: { "Content-Type": "application/json", "Accept-Encoding": "gzip" }, body: JSON.stringify(body ?? {}) });
  const text = await r.text();
  return { ms: performance.now() - t0, status: r.status, timing: r.headers.get("server-timing") ?? "", bytes: text.length, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
};
await post("/start");
for (const url of PAGES) {
  const nav = await post("/navigate", { url, wait: true });
  await new Promise((r) => setTimeout(r, 1500));
  for (const prep of [true, false]) {
    const r = await post("/readable", { prep, width: 1000, height: 800 });
    console.log(JSON.stringify({ url, prep, total: Math.round(r.ms), status: r.status, htmlKB: Math.round((r.json?.html?.length ?? 0) / 1024), timing: r.timing, navMs: Math.round(nav.ms) }));
  }
}
