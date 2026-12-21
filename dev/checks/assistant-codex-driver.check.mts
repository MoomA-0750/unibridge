import assert from "node:assert/strict";
import path from "node:path";
import { CodexDriver } from "../../packages/backend/src/assistant/codex-driver.js";
import type { AgentEvent } from "../../packages/backend/src/assistant/agent-events.js";

const bin = path.resolve("../../dev/checks/fixtures/fake-codex-app-server.mjs");
const cwd = process.cwd();
const events: AgentEvent[] = [];
let finished!: () => void;
const done = new Promise<void>((resolve) => { finished = resolve; });
const driver = new CodexDriver((event) => { events.push(event); if (event.type === "done") finished(); }, { bin });
try {
  assert.equal(await driver.start(cwd), "thread1");
  await driver.sendMessage("hi");
  await done;
  assert.deepEqual(events, [{ type: "text", text: "hello" }, { type: "done" }]);
} finally { driver.close(); }

const resumed = new CodexDriver(() => {}, { bin });
try { assert.equal(await resumed.start(cwd, "original"), "original"); } finally { resumed.close(); }
const wrong = new CodexDriver(() => {}, { bin, env: { ...process.env, FAKE_WRONG_THREAD: "1" } });
try { await assert.rejects(wrong.start(cwd, "original"), /wrong thread/); } finally { wrong.close(); }

let interrupted!: (event: AgentEvent) => void;
const stopped = new Promise<AgentEvent>((resolve) => { interrupted = resolve; });
const waiting = new CodexDriver((event) => { if (event.type === "done") interrupted(event); }, { bin, env: { ...process.env, FAKE_WAIT: "1" } });
try {
  await waiting.start(cwd);
  await waiting.sendMessage("hi");
  await waiting.interrupt();
  assert.deepEqual(await stopped, { type: "done", error: "interrupted" });
} finally { waiting.close(); }
console.log("assistant Codex driver: OK");
