// 画面の中のブラウザの配信を直接受けて測る（復号はしない）。
//   node dev/bench/browser-stream-bench.mjs [秒] [URL]
// 試験用のタブ（tab=ubbench。本人のパネルのページとは別）で長いページを開き、60Hz でホイールを送り続け、
// 届いた枚数・間隔・量と、スクロールを始めてから最初の1枚が届くまでを出す。
// 入力は画面と同じく「同時に1件、返るまでの分は1件にまとめる」で送る（BrowserPanel.tsx の pump）
const SEC = +(process.argv[2] ?? 8);
const PAGE = process.argv[3] ?? "https://ja.wikipedia.org/wiki/Unity_(%E3%82%B2%E3%83%BC%E3%83%A0%E3%82%A8%E3%83%B3%E3%82%B8%E3%83%B3)";
const BASE = process.env.BASE ?? "http://100.95.237.11:3001";
const TAB = process.env.TAB ?? "ubbench";
const W = +(process.env.W ?? 1280), H = +(process.env.H ?? 800);
const q = `tab=${TAB}`;
const post = (p, body) => fetch(`${BASE}/api/browser/${p}?${q}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

await post("start", {});
await post("resize", { width: W, height: H });
await post("navigate", { url: PAGE, wait: true });

const opened = Date.now();
const res = await fetch(`${BASE}/api/browser/stream?${q}&codec=${process.env.CODEC ?? "h264"}`);
const reader = res.body.getReader();
let buf = Buffer.alloc(0), sid = null, codec = null, configAt = null;
const frames = [];
let scrolling = false, scrollStart = 0, firstAfterScroll = null;

// 入力: 同時に1件。間に来た分は1件にまとめる
let pendingDy = 0, busy = false, sentInputs = 0;
const pump = async () => {
  if (busy || pendingDy === 0) return;
  busy = true;
  const dy = pendingDy;
  pendingDy = 0;
  sentInputs++;
  await post("input", { events: [{ type: "wheel", x: W / 2, y: H / 2, deltaX: 0, deltaY: dy }] }).catch(() => {});
  busy = false;
  void pump();
};
let dir = 1;
const startScroll = () => {
  scrolling = true;
  scrollStart = Date.now();
  const t = setInterval(() => {
    if (!scrolling) return clearInterval(t);
    // 2 秒ごとに向きを変える（ページの端で止まらない）
    if (Math.floor((Date.now() - scrollStart) / 2000) % 2 === 1) dir = -1; else dir = 1;
    pendingDy += 40 * dir;
    void pump();
  }, 1000 / 60);
  setTimeout(() => (scrolling = false), SEC * 1000);
};

outer: for (;;) {
  const { value, done } = await reader.read();
  if (done) break;
  buf = Buffer.concat([buf, Buffer.from(value)]);
  for (;;) {
    if (buf.length < 4) break;
    const hl = buf.readUInt32BE(0);
    if (buf.length < 8 + hl) break;
    const bl = buf.readUInt32BE(4 + hl);
    if (buf.length < 8 + hl + bl) break;
    const h = JSON.parse(buf.subarray(4, 4 + hl).toString());
    buf = buf.subarray(8 + hl + bl);
    const now = Date.now();
    if (h.type === "hello") { sid = h.sid; codec = h.codec; }
    else if (h.type === "config") configAt ??= now - opened;
    else if (h.type === "frame") {
      void fetch(`${BASE}/api/browser/stream/${sid}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ack: h.seq, delay: h.sentAt ? now - h.sentAt : null }) }).catch(() => {});
      if (!scrolling && !scrollStart && frames.length === 0) { frames.push({ at: now, bytes: bl, first: true }); startScroll(); continue; }
      if (scrolling) {
        if (firstAfterScroll === null) firstAfterScroll = now - scrollStart;
        frames.push({ at: now, bytes: bl, src: h.src, encodeMs: h.encodeMs, waitMs: h.waitMs });
      }
      if (scrollStart && !scrolling && now - scrollStart > SEC * 1000 + 300) break outer;
    }
  }
  if (scrollStart && !scrolling && Date.now() - scrollStart > SEC * 1000 + 1500) break;
}
reader.cancel().catch(() => {});
const f = frames.filter((x) => !x.first);
const gaps = f.slice(1).map((x, i) => x.at - f[i].at);
const qq = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
const dur = f.length > 1 ? (f.at(-1).at - f[0].at) / 1000 : 0;
const srcs = new Set(f.map((x) => x.src).filter((x) => x !== undefined));
const avg = (k) => { const v = f.map((x) => x[k]).filter((x) => typeof x === "number"); return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null; };
console.log(JSON.stringify({
  codec, size: `${W}x${H}`, frames: f.length, fps: dur ? Math.round((f.length / dur) * 10) / 10 : 0,
  distinctSourceFrames: srcs.size || null, sourceFps: srcs.size && dur ? Math.round((srcs.size / dur) * 10) / 10 : null,
  kbps: dur ? Math.round(f.reduce((s, x) => s + x.bytes, 0) / 1024 / dur) : 0,
  gap: { p50: qq(gaps, 0.5), p90: qq(gaps, 0.9), max: gaps.length ? Math.max(...gaps) : null, over100: gaps.filter((g) => g > 100).length },
  firstFrameAfterScrollMs: firstAfterScroll, inputsPerSec: Math.round(sentInputs / SEC),
  avg: { encodeMs: avg("encodeMs"), waitMs: avg("waitMs") },
  startup: { configMs: configAt },
}));
process.exit(0);
