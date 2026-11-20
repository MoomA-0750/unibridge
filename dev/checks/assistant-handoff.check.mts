// Claude パネルの会話の自動の引き継ぎを、偽の claude（fixtures/fake-claude.mjs）で確かめる。
//   cd packages/backend && npx tsx ../../dev/checks/assistant-handoff.check.mts
// 1. 前の整理が始めより 10k 以上大きく残した会話は、区切りで /compact でなく要点を書かせ、Claude Code の会話を替える。
//    画面の会話（messages）は一続きのまま、次の起動は --resume を付けず、要点を決まりの文に入れて渡す
// 2. 前の整理の残りが小さい（または整理していない）会話は、今までどおり /compact
// 設定の置き場は一時フォルダ（本物の会話に触らない）
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ub-handoff-"));
const logFile = path.join(dir, "claude.log");
process.env.UNIBRIDGE_CONFIG_DIR = dir;
process.env.CLAUDE_BIN = path.join(here, "fixtures", "fake-claude.mjs");
process.env.FAKE_CLAUDE_LOG = logFile;
process.env.FAKE_CLAUDE_TOKENS = "160000";
delete process.env.UNIBRIDGE_ASSISTANT_HANDOFF;

let dbg: (() => unknown) | undefined;
const wait = async (cond: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`待ちきれなかった: ${JSON.stringify(dbg?.())}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
const readLog = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

try {
  const m = await import("../../packages/backend/src/assistant/claude.ts");
  const idle = (id: string) => () => {
    const v = m.sessionView(id);
    return !!v && !v.running && !v.compacting;
  };

  dbg = () => { const v = m.sessionView(s?.id ?? ""); return v && { running: v.running, compacting: v.compacting, sid: v.sessionId, n: v.messages.length }; };
  // 1. 引き継ぐ会話
  var s = m.createSession(null);
  s.sessionId = "old-session";
  s.context = { tokens: 100000, at: new Date().toISOString(), compactions: 1, base: 40000, afterCompact: 62000 };
  fs.writeFileSync(path.join(dir, "assistant", "sessions", `${s.id}.json`), JSON.stringify(s));
  m.askAssistant(s.id, "帽子を被せて", "default", null);
  await wait(() => readLog().some((e) => e.user?.includes("引き継ぎの要点")));
  await wait(idle(s.id));
  await new Promise((r) => setTimeout(r, 300));
  let v = m.sessionView(s.id)!;
  assert.equal(v.sessionId, null, "Claude Code の会話を替える");
  assert.match(v.handoff?.text ?? "", /帽子を被せた/);
  assert.equal(v.context?.handoffs, 1);
  assert.equal(v.messages.length, 2, "画面の会話に引き継ぎのやり取りを足さない");
  assert.ok(!readLog().some((e) => e.user?.startsWith("/compact")), "/compact は送らない");
  assert.ok(readLog()[0].argv.includes("--resume"), "1回目は前の会話の続き");
  console.log("引き継ぐ: ok");

  // 続きの発言は、新しい会話（--resume なし）に要点を渡して始める
  process.env.FAKE_CLAUDE_TOKENS = "45000";
  fs.writeFileSync(logFile, "");
  m.askAssistant(s.id, "次は肩", "default", null);
  await wait(() => readLog().length > 0);
  await wait(idle(s.id));
  const argv: string[] = readLog()[0].argv;
  assert.ok(!argv.includes("--resume"), "新しい会話は --resume なし");
  assert.match(argv[argv.indexOf("--append-system-prompt") + 1], /前の会話からの引き継ぎ[\s\S]*帽子を被せた/);
  v = m.sessionView(s.id)!;
  assert.equal(v.context?.base, 45000, "新しい会話の始めの大きさを測る");
  assert.equal(v.messages.length, 4);
  console.log("新しい会話で続ける: ok");

  // 引き継ぎの最中に来た発言は、古い会話に流さず、新しい会話で答える
  process.env.FAKE_CLAUDE_TOKENS = "160000";
  process.env.FAKE_CLAUDE_HANDOFF_DELAY = "800";
  fs.writeFileSync(logFile, "");
  const u = m.createSession(null);
  u.sessionId = "old-3";
  u.context = { tokens: 100000, at: new Date().toISOString(), compactions: 1, base: 40000, afterCompact: 62000 };
  fs.writeFileSync(path.join(dir, "assistant", "sessions", `${u.id}.json`), JSON.stringify(u));
  m.askAssistant(u.id, "一つめ", "default", null);
  await wait(() => readLog().some((e) => e.user?.includes("引き継ぎの要点")));
  assert.equal(m.sessionView(u.id)!.compacting, true, "引き継ぎの間は整理中と同じ表示");
  assert.equal(m.sessionView(u.id)!.handingOff, true);
  process.env.FAKE_CLAUDE_TOKENS = "45000";
  m.askAssistant(u.id, "二つめ", "default", null);
  await wait(() => readLog().filter((e) => e.argv).length === 2);
  await wait(idle(u.id));
  const log3 = readLog();
  const second = log3.filter((e) => e.argv)[1].argv as string[];
  assert.ok(!second.includes("--resume"), "二つめは新しい会話で");
  assert.equal(log3.filter((e) => e.user === "二つめ").length, 1, "二つめは1回だけ送る");
  assert.ok(log3.findIndex((e) => e.user === "二つめ") > log3.findIndex((e) => e.argv && e !== log3[0]), "二つめは新しいプロセスに送る");
  assert.equal(m.sessionView(u.id)!.messages.length, 4);
  delete process.env.FAKE_CLAUDE_HANDOFF_DELAY;
  console.log("引き継ぎ中の発言: ok");

  // 2. 整理の残りが小さい会話は /compact
  process.env.FAKE_CLAUDE_TOKENS = "160000";
  fs.writeFileSync(logFile, "");
  const t = m.createSession(null);
  t.sessionId = "old-2";
  t.context = { tokens: 100000, at: new Date().toISOString(), compactions: 1, base: 40000, afterCompact: 45000 };
  fs.writeFileSync(path.join(dir, "assistant", "sessions", `${t.id}.json`), JSON.stringify(t));
  m.askAssistant(t.id, "こんにちは", "default", null);
  await wait(() => readLog().some((e) => e.user?.startsWith("/compact")));
  await wait(idle(t.id));
  v = m.sessionView(t.id)!;
  assert.equal(v.sessionId?.startsWith("fake-"), true, "同じ会話のまま");
  assert.equal(v.handoff, undefined);
  assert.equal(v.context?.compactions, 2);
  console.log("整理する: ok");
  process.exit(0);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
