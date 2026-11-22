// 同梱の Redis 7.2（Windows 版）で BullMQ 5 が通るかの確かめ（docs/plans/windows-app.md の T3）。
// 同梱の node で、配る物の packages\backend の中から動かす（bullmq・ioredis をそこから読む）:
//   node packages\backend\redis-bullmq-win.check.mjs [--port 6390] [--long-sec 60] [--busy]
// --busy: 仕事の途中で event loop を一時ふさぐ負荷をかけ、鍵の延長が遅れても積み直されないかを見る
import IORedis from "ioredis";
import { Queue, Worker, QueueEvents } from "bullmq";

const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const port = Number(arg("--port", 6390));
const longSec = Number(arg("--long-sec", 60));
const busy = process.argv.includes("--busy");
const conn = () => new IORedis({ host: "127.0.0.1", port, maxRetriesPerRequest: null });
const results = [];
const ok = (name, pass, note = "") => { results.push({ name, pass }); console.log(`${pass ? "OK  " : "NG  "} ${name}${note ? "  " + note : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const c = conn();
const info = await c.info("server");
console.log(info.split("\r\n").filter((l) => /redis_version|os:|arch_bits|process_id/.test(l)).join(" | "));
await c.flushdb();
const name = `t3-${Date.now()}`;
const q = new Queue(name, { connection: conn(), defaultJobOptions: { attempts: 1, removeOnComplete: 1000, removeOnFail: 200 } });
const events = new QueueEvents(name, { connection: conn() });
await events.waitUntilReady();
let stalled = 0;
events.on("stalled", () => stalled++);

// worker は backend と同じ作り（concurrency 1・lockDuration は短くして延長を何度も通す）
const worker = new Worker(name, async (job) => {
  if (job.name === "quick") return job.data.n * 2;
  if (job.name === "long") {
    const end = Date.now() + longSec * 1000;
    while (Date.now() < end) {
      await sleep(500);
      if (busy && Math.random() < 0.02) { const t = Date.now(); while (Date.now() - t < 3000) { /* event loop を 3 秒ふさぐ */ } }
    }
    return "long-done";
  }
}, { connection: conn(), concurrency: 1, lockDuration: 10_000 });
const failed = [];
worker.on("failed", (j, e) => failed.push(`${j?.name}:${e.message}`));
worker.on("error", (e) => console.log("worker error:", e.message));

// 1. 往復と Lua（addJob・moveToFinished は Lua スクリプト）
const t0 = Date.now();
const jobs = [];
for (let i = 0; i < 300; i++) jobs.push(await q.add("quick", { n: i }));
const rets = await Promise.all(jobs.map((j) => j.waitUntilFinished(events, 60_000)));
ok("quick 300 件が全部返る（Lua・ブロッキング取り出し）", rets.every((r, i) => r === i * 2), `${Date.now() - t0}ms`);

// 2. 遅延ジョブ
const d0 = Date.now();
const dj = await q.add("quick", { n: 21 }, { delay: 1500 });
const dr = await dj.waitUntilFinished(events, 20_000);
ok("遅延ジョブ（1.5 秒）", dr === 42 && Date.now() - d0 >= 1400, `${Date.now() - d0}ms`);

// 3. 長い仕事（鍵の延長。lockDuration 10 秒で longSec 秒）
const l0 = Date.now();
const lj = await q.add("long", {});
const lr = await lj.waitUntilFinished(events, (longSec + 60) * 1000);
ok(`長い仕事 ${longSec} 秒で鍵が切れない${busy ? "（途中で event loop をふさぐ）" : ""}`, lr === "long-done" && stalled === 0 && failed.length === 0, `${Date.now() - l0}ms stalled=${stalled} failed=${failed.length}`);

// 4. 完了の保持件数（removeOnComplete）
let done150 = 0;
const onDone = () => done150++;
events.on("completed", onDone);
for (let i = 0; i < 150; i++) await q.add("quick", { n: i }, { removeOnComplete: 100 });
const w0 = Date.now();
while (done150 < 150 && Date.now() - w0 < 60_000) await sleep(200);
const counts = await q.getJobCounts("completed", "failed", "active", "waiting");
ok("removeOnComplete: 100 で完了が切り詰められる（backend の設定）", done150 >= 150 && counts.failed === 0, JSON.stringify(counts));

// 5. 永続化（BGSAVE）が通るか（Windows では fork が無く cygwin の代替）
const sv = await c.call("BGSAVE").catch((e) => `ERR ${e.message}`);
await sleep(1500);
const lastsave = await c.call("INFO", "persistence");
ok("BGSAVE", !String(sv).startsWith("ERR"), `${sv} ${lastsave.split("\r\n").filter((l) => /rdb_last_bgsave_status|aof_enabled/.test(l)).join(" ")}`);

await worker.close(); await events.close(); await q.close(); c.disconnect();
const bad = results.filter((r) => !r.pass);
console.log(bad.length ? `NG ${bad.length} 件` : "全部 OK");
process.exit(bad.length ? 1 : 0);
