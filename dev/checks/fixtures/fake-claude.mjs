#!/usr/bin/env node
// Claude パネルの確かめ用の偽の claude（stream-json の口だけまねる）。
// 起動の引数を FAKE_CLAUDE_LOG に1行ずつ書き、発言ごとに init・assistant（usage は FAKE_CLAUDE_TOKENS）・result を返す。
// 引き継ぎの頼み（「引き継ぎの要点」）には要点の文を、/compact には compact_boundary を返す。入力が閉じたら終わる。
import fs from "node:fs";
import readline from "node:readline";
const log = process.env.FAKE_CLAUDE_LOG;
if (log) fs.appendFileSync(log, `${JSON.stringify({ argv: process.argv.slice(2) })}\n`);
const tokens = Number(process.env.FAKE_CLAUDE_TOKENS ?? 160000);
const sid = `fake-${process.pid}`;
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const usage = (n) => ({ input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: n - 10 });
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const ev = JSON.parse(line);
  if (ev.type !== "user") return;
  const c = ev.message.content;
  const text = typeof c === "string" ? c : c.map((b) => b.text ?? "").join("");
  if (log) fs.appendFileSync(log, `${JSON.stringify({ user: text.slice(0, 200) })}\n`);
  if (text.startsWith("/compact")) {
    out({ type: "system", subtype: "compact_boundary", session_id: sid });
    out({ type: "result", subtype: "success", is_error: false, result: "", session_id: sid });
    return;
  }
  if (text.includes("引き継ぎの要点")) {
    out({ type: "assistant", message: { content: [{ type: "text", text: "要点" }], usage: usage(tokens + 1000) } });
    pending++;
    setTimeout(() => {
      out({ type: "result", subtype: "success", is_error: false, result: "要点: 帽子を被せた。肩はまだ。", session_id: sid });
      if (--pending === 0 && closed) process.exit(0);
    }, Number(process.env.FAKE_CLAUDE_HANDOFF_DELAY ?? 0));
    return;
  }
  out({ type: "system", subtype: "init", session_id: sid, model: "fake" });
  out({ type: "user", isReplay: true, message: { role: "user", content: text } });
  out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "はい" } } });
  out({ type: "assistant", message: { content: [{ type: "text", text: "はい" }], usage: usage(tokens) } });
  out({ type: "result", subtype: "success", is_error: false, result: "はい", session_id: sid });
});
// 入力が閉じても、書きかけの結果を返してから終わる（本物の claude と同じ）
let pending = 0;
let closed = false;
rl.on("close", () => {
  closed = true;
  if (pending === 0) process.exit(0);
});
