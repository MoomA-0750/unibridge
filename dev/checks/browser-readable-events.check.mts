// 読むモードの操作の転送（POST /api/browser/readable/events・/readable/click）の検証を確かめる。
//   cd packages/backend && npx tsx ../../dev/checks/browser-readable-events.check.mts
// 別の口・空の HOME で backend を起こし、不正な操作が（ブラウザを起こす前に）断られることだけを見る。
// 本物の操作（hover・入力・送信・スクロール）は、tofu の試験用の口のパネルで確かめる（docs/decisions.md 11-24）
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ub-readev-"));
const home = path.join(dir, "home");
fs.mkdirSync(path.join(home, ".unibridge"), { recursive: true });
fs.mkdirSync(path.join(dir, "proj"));
const port = 3230 + Math.floor(Math.random() * 9);
const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, PORT: String(port), PROJECTS_ROOT: path.join(dir, "proj"), REDIS_PORT: "6399" };
delete env.UNIBRIDGE_CONFIG_DIR;
delete env.BROWSER_DIR;
const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], { cwd: path.resolve("."), env, stdio: "ignore" });
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* 起きるまで */ } await new Promise((r) => setTimeout(r, 500)); }
  const post = (p: string, body: unknown) => fetch(`http://127.0.0.1:${port}/api/browser${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const bad: unknown[] = [
    {},
    { events: [] },
    { events: [{ t: "nope" }] },
    { events: [{ t: "input", id: -1, value: "x" }] },
    { events: [{ t: "input", id: 1.5, value: "x" }] },
    { events: [{ t: "input", id: 1, value: "x".repeat(200_001) }] },
    { events: [{ t: "key", id: 1, type: "keypress", key: "a", code: "KeyA" }] },
    { events: [{ t: "key", id: 1, type: "keydown", key: "x".repeat(33), code: "" }] },
    { events: [{ t: "hover", id: "1" }] },
    { events: [{ t: "scroll", x: -1, y: 0 }] },
    { events: [{ t: "submit", formId: 1, fields: Array.from({ length: 501 }, (_, i) => ({ id: i, value: "v" })) }] },
    { events: Array.from({ length: 61 }, () => ({ t: "focus", id: 1 })) },
    { events: [{ t: "input", id: 1, value: "x", extra: 1 }, { t: "eval", code: "alert(1)" }] },
  ];
  for (const b of bad) assert.equal((await post("/readable/events", b)).status, 400, `断る: ${JSON.stringify(b).slice(0, 80)}`);
  assert.equal((await post("/readable/click", { id: "1" })).status, 400, "click の id は数");
  console.log("browser-readable-events: ok");
} finally {
  child.kill();
  await new Promise((r) => setTimeout(r, 1200));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 });
}
