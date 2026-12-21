#!/usr/bin/env node
import readline from "node:readline";
import fs from "node:fs";
if (process.argv[2] === "models") {
  if (process.env.FAKE_AGY_AUTH_ERROR) {
    process.stderr.write("Please sign in to view available models.\n");
    process.exit(1);
  }
  process.stdout.write("gemini-test-high\tGemini Test (High)\ngemini-test-low\tGemini Test (Low)\n");
  process.exit(0);
}
const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
let promptId;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const req = JSON.parse(line);
  if (process.env.FAKE_AGENTS_LOG) fs.appendFileSync(process.env.FAKE_AGENTS_LOG, JSON.stringify(req) + "\n");
  if (req.method === "initialize") send({ id: req.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  if (req.method === "session/new") send({ id: req.id, result: { sessionId: "agy1" } });
  if (req.method === "session/set_mode") send({ id: req.id, result: {} });
  if (req.method === "session/set_config_option") send({ id: req.id, result: {} });
  if (req.method === "session/load") {
    send({ method: "session/update", params: { sessionId: req.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "old" } } } });
    send({ id: req.id, result: {} });
  }
  if (req.method === "session/prompt") {
    if (process.env.FAKE_PERMISSION) {
      promptId = req.id;
      send({ id: "permission1", method: "session/request_permission", params: { sessionId: process.env.FAKE_OTHER_SESSION ? "other" : req.params.sessionId, toolCall: { title: "Edit" }, options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Deny", kind: "reject_once" }] } });
      return;
    }
    send({ method: "session/update", params: { sessionId: req.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello" } } } });
    send({ id: req.id, result: { stopReason: "end_turn" } });
  }
  if (req.id === "permission1" && req.result) {
    send({ method: "session/update", params: { sessionId: "agy1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(req.result.outcome) } } } });
    send({ id: promptId, result: { stopReason: "end_turn" } });
  }
});
