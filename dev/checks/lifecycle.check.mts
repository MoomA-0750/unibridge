// アプリの「止まる準備」「今止めてよいか」の口（packages/backend/src/routes/lifecycle.ts）を確かめる。
//   cd packages/backend && npx tsx ../../dev/checks/lifecycle.check.mts
// 別の口・空の HOME で backend を起こす（本物のデータ・今動いている backend には触れない。Redis は無くてよい）。
// 落ちれば例外で止まる
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ub-lifecycle-"));
const port = 3190 + Math.floor(Math.random() * 9);
fs.mkdirSync(path.join(dir, "home"));
fs.mkdirSync(path.join(dir, "proj"));
const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
  cwd: path.resolve("."),
  env: { ...process.env, HOME: path.join(dir, "home"), USERPROFILE: path.join(dir, "home"), PORT: String(port), PROJECTS_ROOT: path.join(dir, "proj"), REDIS_PORT: "6399" },
  stdio: "ignore",
});
let exitCode: number | null | undefined;
child.on("exit", (c) => { exitCode = c; });
const base = `http://127.0.0.1:${port}/api/lifecycle`;
const H = { "X-Unibridge-Lifecycle": "1" };
const call = (p: string, init: RequestInit = {}) => fetch(base + p, init);

try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* 起きるまで待つ */ } await new Promise((r) => setTimeout(r, 500)); }

  // 印の無い呼び出し・中継を通った呼び出し・別のページからの呼び出しは断る
  assert.equal((await call("/can-stop")).status, 403, "印が無ければ断る");
  assert.equal((await call("/can-stop", { headers: { ...H, "X-Forwarded-For": "100.64.0.1" } })).status, 403, "中継を通ったものは断る");
  assert.equal((await call("/can-stop", { headers: { ...H, Origin: "http://evil.example" } })).status, 403, "別のページからは断る");
  assert.equal((await call("/stop", { method: "POST" })).status, 403, "止めるのも印が要る");
  assert.equal(child.exitCode, null, "断った呼び出しで止まらない");

  // 仕事が無ければ止めてよい
  const ok = await (await call("/can-stop", { headers: H })).json() as { canStop: boolean; blockers: unknown[] };
  assert.equal(ok.canStop, true);
  assert.deepEqual(ok.blockers, []);
  assert.equal((await call("/prepare-stop", { method: "POST", headers: H })).status, 200);
  assert.equal(child.exitCode, null, "prepare-stop では終わらない");

  // stop は返事を返してから終わる
  const r = await call("/stop", { method: "POST", headers: H });
  assert.equal(r.status, 200);
  for (let i = 0; i < 40 && exitCode === undefined; i++) await new Promise((r2) => setTimeout(r2, 250));
  assert.equal(exitCode, 0, "stop のあとプロセスが 0 で終わる");
  console.log("lifecycle (http): ok");
} finally {
  if (exitCode === undefined) child.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}

// 止めてはいけないものがあれば blockers に出る（同じ木の中で直に）
const { startTask, finishTask } = await import("../../packages/backend/src/tasks/registry.ts");
const { stopBlockers } = await import("../../packages/backend/src/lifecycle.ts");
assert.deepEqual(await stopBlockers(), []);
const t = startTask("extract", "x.zip");
assert.deepEqual(await stopBlockers(), [{ kind: "task", count: 1 }]);
finishTask(t, {});
assert.deepEqual(await stopBlockers(), []);
console.log("lifecycle (blockers): ok");
process.exit(0);
