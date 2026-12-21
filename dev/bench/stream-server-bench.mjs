// 映像の配信を直接受けて測る（復号はしない）。node sb.mjs <project> <w> <h> <秒>
//   OBJECT=<GlobalObjectId か Assets/...> を付けると Preview タブの配信（選んだ物）を測る
//   SCENE=<Assets/...unity> で Scene の配信のシーンを決める（OBJECT のシーンの物にも使う）
//   開いてから hello・最初の config・最初の1枚が届くまでも出す（startup）
const [project, W, H, SEC] = [process.argv[2], +process.argv[3], +process.argv[4], +(process.argv[5] ?? 20)];
const BASE = process.env.BASE ?? "http://127.0.0.1:3000";
const OBJECT = process.env.OBJECT ?? "";
const SCENE = process.env.SCENE ?? "";
const hdr = { "X-Unibridge-Project": project };
const q0 = new URLSearchParams({ codec: "h264", width: String(W), height: String(H) });
if (SCENE) q0.set("scenePath", SCENE);
if (OBJECT) {
  q0.set("object", "1");
  q0.set(OBJECT.startsWith("Assets/") ? "assetPath" : "targetId", OBJECT);
  q0.set("rev", "bench");
  q0.set("yaw", "210"); q0.set("pitch", "10"); q0.set("distance", "1");
}
const opened = Date.now();
const startup = {};
const res = await fetch(`${BASE}/api/preview/stream?${q0}`, { headers: hdr });
startup.headers = Date.now() - opened;
const reader = res.body.getReader();
let buf = Buffer.alloc(0), sid = null, n = 0, pose = null;
const sentAt = new Map(); // poseN -> 送った時刻
const frames = []; let configs = 0;
const post = (body) => fetch(`${BASE}/api/preview/stream/${sid}`, { method: "POST", headers: { ...hdr, "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => {});
let lastSeq = 0; const t0 = Date.now(); let started = 0;
let timer = null;
function startOrbit() {
  started = Date.now();
  timer = setInterval(() => {
    if (!pose) return;
    n += 1;
    const p = { ...pose, yaw: pose.yaw + ((Date.now() - started) / 1000) * 40 };
    sentAt.set(n, Date.now());
    void post({ n, pose: p, ack: lastSeq, fps: 60 });
  }, 1000 / 60);
}
outer: for (;;) {
  const { value, done } = await reader.read();
  if (done) break;
  buf = Buffer.concat([buf, Buffer.from(value)]);
  for (;;) {
    if (buf.length < 4) break;
    const hl = buf.readUInt32BE(0);
    if (buf.length < 4 + hl + 4) break;
    const bl = buf.readUInt32BE(4 + hl);
    if (buf.length < 8 + hl + bl) break;
    const h = JSON.parse(buf.subarray(4, 4 + hl).toString("utf-8"));
    buf = buf.subarray(8 + hl + bl);
    if (h.type === "hello") { sid = h.sid; startup.hello = Date.now() - opened; console.log("codec", h.codec); }
    else if (h.type === "config") { configs++; startup.config ??= Date.now() - opened; }
    else if (h.type === "error") { console.log("error", h.error); break outer; }
    else if (h.type === "frame") {
      const now = Date.now();
      lastSeq = h.seq;
      if (startup.frame === undefined) startup.frame = now - opened;
      if (OBJECT && !pose) { pose = { targetX: 0, targetY: 0, targetZ: 0, yaw: 210, pitch: 10, distance: 1 }; startOrbit(); }
      if (h.pose && !pose) { pose = h.pose; startOrbit(); }
      if (started && now - started > 2000) frames.push({ at: now, bytes: bl, poseN: h.poseN, lat: h.poseN && sentAt.get(h.poseN) ? now - sentAt.get(h.poseN) : null, renderMs: h.renderMs, unityMs: h.unityMs, encodeMs: h.encodeMs, readbackMs: h.readbackMs, queueMs: h.queueMs, w: h.width, h: h.height, unacked: h.unacked, ticking: h.ticking });
      if (pose && !started) {}
      if (started && now - started > SEC * 1000 + 2000) break outer;
      if (!pose && now - t0 > 60000) { console.log("no pose"); break outer; }
    }
  }
}
clearInterval(timer); reader.cancel().catch(() => {});
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
const gaps = frames.slice(1).map((f, i) => f.at - frames[i].at);
const dur = (frames.at(-1)?.at - frames[0]?.at) / 1000;
const lat = frames.map((f) => f.lat).filter((x) => x !== null);
const avg = (k) => Math.round(frames.reduce((s, f) => s + (f[k] ?? 0), 0) / Math.max(1, frames.length) * 10) / 10;
console.log(JSON.stringify({
  size: frames[0] ? `${frames[0].w}x${frames[0].h}` : null, frames: frames.length, fps: Math.round(frames.length / dur * 10) / 10,
  kbps: Math.round(frames.reduce((s, f) => s + f.bytes, 0) / 1024 / dur),
  latency: { p50: q(lat, 0.5), p90: q(lat, 0.9), p99: q(lat, 0.99) },
  gap: { p50: q(gaps, 0.5), p90: q(gaps, 0.9), max: Math.max(...gaps), over100: gaps.filter((g) => g > 100).length, over250: gaps.filter((g) => g > 250).length },
  avg: { renderMs: avg("renderMs"), unityMs: avg("unityMs"), encodeMs: avg("encodeMs"), readbackMs: avg("readbackMs"), queueMs: avg("queueMs"), unacked: avg("unacked") },
  configs,
  startup,
}));
process.exit(0);
