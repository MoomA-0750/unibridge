// Scene の配信を開いてから・大きさを変えてから絵が出るまでを、内訳つきで測る（復号はしない）。
//   node dev/bench/scene-startup-bench.mjs <project> <scenePath> [回数]
// 画面（PreviewPanel.tsx）と同じく、開いたあと覚えている視点と大きさを POST で送る。
//   POSE_IN_QUERY=1 で、視点を開くときの頼みに載せる（直したあとの画面の形）
// 1回ごとに:
//   open: 頼んでから応答の頭・hello・最初の config・最初の1枚・頼んだ視点の1枚が届くまで（ms）と、最初の数枚の中身
//   resize: 大きさを変えてから、新しい大きさの1枚が届くまで（3回）
const [project, scenePath, times = "3"] = process.argv.slice(2);
const BASE = process.env.BASE ?? "http://100.95.237.11:3001";
const hdr = { "X-Unibridge-Project": project };
const W = 1600, H = 900;
const POSE = { targetX: 0, targetY: 0.6, targetZ: 0, yaw: 200, pitch: 10, distance: 2.2, ortho: false };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function once(i) {
  const t0 = Date.now();
  const q = new URLSearchParams({ codec: "h264", width: String(W), height: String(H), quality: "75", scenePath });
  if (process.env.POSE_IN_QUERY) for (const [k, v] of Object.entries(POSE)) q.set(k, String(v === false ? 0 : v));
  const res = await fetch(`${BASE}/api/preview/stream?${q}`, { headers: hdr });
  const marks = { headers: Date.now() - t0 };
  const reader = res.body.getReader();
  let buf = Buffer.alloc(0), sid = null, n = 0;
  const post = (b) => fetch(`${BASE}/api/preview/stream/${sid}`, { method: "POST", headers: { ...hdr, "Content-Type": "application/json" }, body: JSON.stringify(b) }).catch(() => {});
  const first = [];
  let size = `${W}x${H}`;
  const resizes = [];
  let resizeAt = 0, resizeTo = "";
  let resizeShape = null;
  const done = () => resizes.length >= 3;
  let stableSince = 0;
  outer: for (;;) {
    const { value, done: end } = await reader.read();
    if (end) break;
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
      if (h.type === "hello") {
        sid = h.sid;
        marks.hello = now - t0;
        // 画面と同じく、開いてすぐ覚えている視点を送る
        if (!process.env.POSE_IN_QUERY) void post({ n: ++n, pose: POSE, width: W, height: H });
      } else if (h.type === "config") {
        marks.config ??= now - t0;
      } else if (h.type === "error") {
        console.log("error", h.error);
        break outer;
      } else if (h.type === "frame") {
        void post({ n: ++n, ack: h.seq });
        marks.frame ??= now - t0;
        if (marks.posed === undefined && (h.poseN >= 1 || process.env.POSE_IN_QUERY)) marks.posed = now - t0;
        if (first.length < 3) first.push({ at: now - t0, pushed: h.pushed, newEncoder: h.newEncoder ?? false, key: h.key, job: h.jobMs, unity: h.unityMs, enc: h.encodeMs, size: `${h.width}x${h.height}` });
        const fsz = `${h.width}x${h.height}`;
        // 新しい枠の縦横比で描いた最初の1枚（大きさは前のままで、画面が引き伸ばす）と、本当の大きさの1枚
        if (resizeAt && resizeShape === null && (h.want ?? fsz) === resizeTo) resizeShape = now - resizeAt;
        if (resizeAt && fsz === resizeTo) {
          resizes.push({ shapeMs: resizeShape ?? now - resizeAt, fullMs: now - resizeAt, newEncoder: h.newEncoder ?? false, enc: h.encodeMs, job: h.jobMs, key: h.key });
          resizeAt = 0;
          resizeShape = null;
          size = fsz;
          stableSince = now;
        }
        if (!stableSince && marks.posed !== undefined) stableSince = now;
        if (done()) break outer;
        if (!resizeAt && stableSince && now - stableSince > 1000) {
          // 大きさを変える（パネルの境目を引いた1回分）
          const k = resizes.length;
          const nw = [1440, 1280, 1600][k], nh = [810, 720, 900][k];
          resizeTo = `${nw}x${nh}`;
          resizeAt = Date.now();
          void post({ n: ++n, width: nw, height: nh });
        }
        // 止まっている間も絵を流させる（視点を少し動かす）
        if (stableSince && !resizeAt) void post({ n: ++n, pose: { ...POSE, yaw: POSE.yaw + ((now % 4000) / 4000) * 2 } });
      }
    }
    if (Date.now() - t0 > 30000) break;
  }
  reader.cancel().catch(() => {});
  console.log(JSON.stringify({ run: i, open: marks, first, resizes }));
}

for (let i = 0; i < Number(times); i++) {
  await once(i);
  await sleep(1500);
}
process.exit(0);
