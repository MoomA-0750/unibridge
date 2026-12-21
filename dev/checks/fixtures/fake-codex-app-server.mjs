#!/usr/bin/env node
import readline from "node:readline";
const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const req = JSON.parse(line);
  if (req.method === "initialize") send({ id: req.id, result: {} });
  if (req.method === "thread/start" || req.method === "thread/resume") {
    send({ id: req.id, result: { thread: { id: process.env.FAKE_WRONG_THREAD ? "wrong" : (req.params.threadId ?? "thread1"), cwd: req.params.cwd } } });
  }
  if (req.method === "turn/start") {
    send({ method: "turn/started", params: { turn: { id: "turn1" } } });
    send({ id: req.id, result: {} });
    send({ method: "item/agentMessage/delta", params: { delta: "hello" } });
    if (!process.env.FAKE_WAIT) send({ method: "turn/completed", params: { turn: { status: "completed" } } });
  }
  if (req.method === "turn/interrupt") {
    send({ id: req.id, result: {} });
    send({ method: "turn/completed", params: { turn: { status: "interrupted" } } });
  }
});
