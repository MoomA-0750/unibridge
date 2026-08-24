// L4: ルートと**投入の入口**を、Unityを起こさずに測る。使い捨て。
//
//   1. `GET /api/tool-adapters` が4つの状態を全部返すか（読めないものを落とさない）
//   2. `POST /api/jobs` が、実行できないレシピを**キューに積む前に**断るか
//   3. idにパスを書いて tool-data の外を読ませられないか
import fs from "fs";
import os from "os";
import path from "path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4-td-"));
process.env.UNIBRIDGE_TOOL_DATA_DIR = dir;
process.env.SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "l4-shots-"));

const adapters = path.join(dir, "adapters");
fs.mkdirSync(adapters, { recursive: true });
fs.writeFileSync(path.join(adapters, "good.json"), JSON.stringify({
  schemaVersion: 1, name: "ok", writes: "scene",
  steps: [{ op: "add-component", typeId: "A.B, C" }],
}));
fs.writeFileSync(path.join(adapters, "bad.json"), "{ oops");

const { toolAdaptersRouter } = await import("../src/routes/tool-adapters.js");
const { jobsRouter } = await import("../src/routes/jobs.js");

async function call(router: any, method: string, url: string, body?: unknown) {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "content-type": "application/json" };
  }
  const res = await router.request(url, init);
  let parsed: any = null;
  try { parsed = JSON.parse(await res.text()); } catch { /* 本文なし */ }
  return { status: res.status, body: parsed };
}

console.log("\n==== 1. 一覧（読めないものも出るか）====");
const list = await call(toolAdaptersRouter, "GET", "/");
console.log(`  HTTP ${list.status} / ${list.body.adapters.length}件`);
for (const a of list.body.adapters) {
  console.log(`    ${a.id}: ${a.state}` + (a.errorLine ? ` (行${a.errorLine})` : ""));
}

console.log("\n==== 2. 投入の入口（Unityもキューも触る前に断るか）====");
for (const [label, adapterId] of [
  ["読めないレシピ", "bad"],
  ["無いレシピ", "nope"],
  ["パスを書いた", "../known-tools"],
] as const) {
  const r = await call(jobsRouter, "POST", "/", {
    name: "tool-adapter-run", adapterId, targetId: "GlobalObjectId_V1-x",
  });
  console.log(`  ${label}（${adapterId}）→ HTTP ${r.status} / ${r.body?.code ?? r.body?.error ?? ""}`);
}

console.log("\n==== 3. 対象を書かずに投入したら ====");
const noTarget = await call(jobsRouter, "POST", "/", {
  name: "tool-adapter-run", adapterId: "good", targetId: "",
});
console.log(`  → HTTP ${noTarget.status}`);

process.exit(0);
