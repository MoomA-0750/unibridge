import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ub-agents-"));
process.env.UNIBRIDGE_CONFIG_DIR = dir;
process.env.CODEX_BIN = path.join(here, "fixtures/fake-codex-app-server.mjs");
process.env.AGY_BIN = path.join(here, "fixtures/fake-agy-acp.mjs");
const m = await import("../../packages/backend/src/assistant/claude.ts");
const { assistantRouter } = await import("../../packages/backend/src/routes/assistant.ts");
const wait = async (test: () => boolean) => {
  const end = Date.now() + 10_000;
  while (!test()) { if (Date.now() > end) throw new Error("Timed out"); await new Promise((resolve) => setTimeout(resolve, 25)); }
};
try {
  const created = await assistantRouter.request("/sessions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agent: "codex" }) });
  assert.equal(created.status, 201);
  assert.equal((await created.json()).agent, "codex");
  const invalid = await assistantRouter.request("/sessions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agent: "unknown" }) });
  assert.equal(invalid.status, 400);
  for (const agent of ["codex", "agy"] as const) {
    const session = m.createSession(null, agent);
    m.askAssistant(session.id, "first", "manual", null);
    await wait(() => !m.sessionView(session.id)!.running);
    let view = m.sessionView(session.id)!;
    assert.equal(view.agent, agent);
    assert.equal(view.messages[1].text, "hello");
    assert.equal(view.messages[1].error, undefined);
    assert.ok(view.sessionId);
    const previous = view.sessionId;
    m.askAssistant(session.id, "second", "manual", null);
    await wait(() => !m.sessionView(session.id)!.running);
    view = m.sessionView(session.id)!;
    assert.equal(view.sessionId, previous);
    assert.equal(view.messages[3].text, "hello");
    assert.equal(view.messages[3].error, undefined);
  }
  process.env.FAKE_DELAY = "250";
  const queued = m.createSession(null, "codex");
  m.askAssistant(queued.id, "first", "manual", null);
  m.askAssistant(queued.id, "second", "manual", null);
  await wait(() => { const v = m.sessionView(queued.id)!; return !v.running && v.messages.length === 4; });
  assert.deepEqual(m.sessionView(queued.id)!.messages.map((v) => v.role), ["user", "assistant", "user", "assistant"]);
  delete process.env.FAKE_DELAY;
  process.env.FAKE_WAIT = "1";
  const cancelled = m.createSession(null, "codex");
  m.askAssistant(cancelled.id, "first", "manual", null);
  assert.equal(m.cancelAssistant(cancelled.id), true);
  await wait(() => !m.sessionView(cancelled.id)!.running);
  assert.equal(m.sessionView(cancelled.id)!.messages.at(-1)?.error, "cancelled");
  delete process.env.FAKE_WAIT;
  console.log("assistant multi-agent: OK");
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
process.exit(0);
