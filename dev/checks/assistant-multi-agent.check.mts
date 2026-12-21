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
  const catalog = await (await assistantRouter.request("/models")).json();
  assert.deepEqual(catalog.codex, [{ id: "model1", name: "Model 1" }]);
  assert.deepEqual(catalog.agy, [{ id: "gemini-test", name: "Gemini Test" }]);
  assert.equal(catalog.status.agy, "ok");
  process.env.FAKE_AGY_AUTH_ERROR = "1";
  const unavailable = await (await assistantRouter.request("/models")).json();
  assert.deepEqual(unavailable.agy, catalog.agy);
  assert.equal(unavailable.status.agy, "auth_required");
  assert.equal(unavailable.cached.agy, true);
  delete process.env.FAKE_AGY_AUTH_ERROR;
  const recovered = await (await assistantRouter.request("/models")).json();
  assert.equal(recovered.status.agy, "ok");
  assert.equal(recovered.cached.agy, false);
  for (const agent of ["codex", "agy"] as const) {
    const log = path.join(dir, `${agent}.log`);
    process.env.FAKE_AGENTS_LOG = log;
    fs.mkdirSync(path.join(dir, "assistant", "images"), { recursive: true });
    fs.writeFileSync(path.join(dir, "assistant", "images", "abc.jpg"), Buffer.from("picture"));
    const session = m.createSession(null, agent);
    m.askAssistant(session.id, "first\n\n[[unibridge-image:abc]]", "manual", null, undefined, "model1");
    await wait(() => !m.sessionView(session.id)!.running);
    let view = m.sessionView(session.id)!;
    assert.equal(view.agent, agent);
    assert.equal(view.messages[1].text, "hello");
    assert.equal(view.messages[1].error, undefined);
    const frames = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    if (agent === "codex") {
      const turn = frames.find((v) => v.method === "turn/start");
      assert.equal(turn.params.model, "model1");
      assert.equal(turn.params.input[1].url, `data:image/jpeg;base64,${Buffer.from("picture").toString("base64")}`);
    } else {
      assert.equal(frames.find((v) => v.method === "session/set_config_option").params.value, "model1");
      assert.equal(frames.find((v) => v.method === "session/set_mode").params.modeId, "default");
      const prompt = frames.find((v) => v.method === "session/prompt");
      assert.deepEqual(prompt.params.prompt[1], { type: "image", mimeType: "image/jpeg", data: Buffer.from("picture").toString("base64") });
    }
    assert.ok(view.sessionId);
    const previous = view.sessionId;
    m.askAssistant(session.id, "second", "manual", null);
    await wait(() => !m.sessionView(session.id)!.running);
    view = m.sessionView(session.id)!;
    assert.equal(view.sessionId, previous);
    assert.equal(view.messages[3].text, "hello");
    assert.equal(view.messages[3].error, undefined);
  }
  delete process.env.FAKE_AGENTS_LOG;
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
