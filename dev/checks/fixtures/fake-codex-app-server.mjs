#!/usr/bin/env node
import readline from "node:readline";
import fs from "node:fs";
const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const req = JSON.parse(line);
  if (process.env.FAKE_AGENTS_LOG) fs.appendFileSync(process.env.FAKE_AGENTS_LOG, JSON.stringify(req) + "\n");
  if (req.method === "initialize") send({ id: req.id, result: {} });
  if (req.method === "model/list") send({ id: req.id, result: { data: [{ model: "model1", displayName: "Model 1", hidden: false }] } });
  if (req.method === "thread/start" || req.method === "thread/resume") {
    send({ id: req.id, result: { approvalPolicy: "untrusted", sandbox: { type: "readOnly" }, thread: { id: process.env.FAKE_WRONG_THREAD ? "wrong" : (req.params.threadId ?? "thread1"), cwd: req.params.cwd } } });
  }
  if (req.method === "turn/start") {
    send({ method: "turn/started", params: { turn: { id: "turn1" } } });
    send({ id: req.id, result: {} });
    if (process.env.FAKE_MCP_APPROVAL) {
      send({ id: "mcp-approval", method: "mcpServer/elicitation/request", params: { serverName: "unibridge", mode: "form", message: 'Allow the unibridge MCP server to run tool "get_status"?', requestedSchema: { type: "object", properties: {} } } });
      return;
    }
    send({ method: "item/agentMessage/delta", params: { delta: "hello" } });
    if (!process.env.FAKE_WAIT) setTimeout(() => send({ method: "turn/completed", params: { turn: { status: "completed" } } }), Number(process.env.FAKE_DELAY ?? 0));
  }
  if (req.id === "mcp-approval") {
    send({ method: "item/agentMessage/delta", params: { delta: req.result?.action ?? "denied" } });
    send({ method: "turn/completed", params: { turn: { status: "completed" } } });
  }
  if (req.method === "turn/interrupt") {
    send({ id: req.id, result: {} });
    send({ method: "turn/completed", params: { turn: { status: "interrupted" } } });
  }
});
