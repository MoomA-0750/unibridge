#!/usr/bin/env node
// Claude パネルの試験を流す（2026-11-20）。
//
//   node packages/backend/assistant/evals/run.mjs --base https://to-fu.zonkey-musical.ts.net --project salt-avatar \
//        [--only toggle-hat,hat-fit] [--repeat 2] [--model sonnet] [--keep] [--slow] [--label 指示を整理した後]
//   --slow: 時間のかかる場面（"slow": true。Quest・iOS のビルドなど）も流す
//   --regrade results/<日時>.json: 流し直さず、その記録を今の採点で採点し直す（記録を残すようにした回から）
//
// 本物の Claude パネルと同じ backend の口（POST /api/assistant/sessions…）で会話を立てるので、指示・skill・フック・
// 道具は本番と同じ。モードは「手動」で流し、変える道具の許可はすべて断る（シーンもファイルも変わらない）。
// 断った呼び出しも記録に残るので、「何をしようとしたか」で採点できる。
// 結果は results/<日時>.json に置き、前の結果と並べて出す。会話は終わったら消す（--keep で残す）。
// Claude の使用量を使う。同じプロジェクトで本人が Claude パネルを使っている間は、終わるまで待つ。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gradeScenario, JAPANESE_CHECK } from "./grade.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true]);
    return acc;
  }, []),
);
const base = String(args.base ?? "http://127.0.0.1:3001").replace(/\/$/, "");
const project = String(args.project ?? "salt-avatar");
const repeat = Number(args.repeat ?? 1);
const timeoutMs = Number(args.timeout ?? 20) * 60_000;
const headers = { "Content-Type": "application/json", "X-Unibridge-Project": project };

async function api(method, p, body) {
  const res = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!res.ok) throw Object.assign(new Error(`${method} ${p} → ${res.status} ${text.slice(0, 200)}`), { status: res.status, json });
  return json;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadScenarios() {
  const dir = path.join(here, "scenarios");
  const only = args.only ? String(args.only).split(",") : null;
  return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")))
    .filter((s) => (only ? only.includes(s.id) : !s.slow || args.slow));
}

async function waitIdle() {
  for (;;) {
    const { running } = await api("GET", "/api/assistant/sessions");
    if (!running) return;
    process.stderr.write(`  （ほかの会話が返答中。待ちます）\n`);
    await sleep(15_000);
  }
}

async function runOnce(scenario) {
  await waitIdle();
  const session = await api("POST", "/api/assistant/sessions");
  const id = session.id;
  const denied = [];
  const t0 = Date.now();
  try {
    await api("POST", `/api/assistant/sessions/${id}/messages`, {
      message: scenario.prompt,
      mode: "manual",
      ...(args.model ? { model: String(args.model) } : {}),
    });
    let sawRunning = false;
    for (;;) {
      await sleep(3000);
      const v = await api("GET", `/api/assistant/sessions/${id}`);
      for (const p of v.permissions ?? []) {
        denied.push({ tool: p.toolName, summary: p.summary });
        await api("POST", `/api/assistant/permission/${p.id}/decide`, { allow: false }).catch(() => {});
      }
      if (v.running) sawRunning = true;
      if (!v.running && (sawRunning || Date.now() - t0 > 20_000)) break;
      if (Date.now() - t0 > timeoutMs) {
        await api("POST", "/api/assistant/cancel", { sessionId: id }).catch(() => {});
        throw new Error("timeout");
      }
    }
    const trace = await api("GET", `/api/assistant/sessions/${id}/trace`);
    return { ok: true, seconds: Math.round((Date.now() - t0) / 1000), denied, trace, grade: gradeScenario(scenario, trace) };
  } catch (e) {
    return { ok: false, seconds: Math.round((Date.now() - t0) / 1000), denied, error: String(e.message ?? e) };
  } finally {
    if (!args.keep) await api("DELETE", `/api/assistant/sessions/${id}`).catch(() => {});
  }
}

function previousResult() {
  const dir = path.join(here, "results");
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  return files.length ? JSON.parse(fs.readFileSync(path.join(dir, files.at(-1)), "utf8")) : null;
}

// --regrade <results の JSON>: 流し直さず、残した記録を今の採点で採点し直して表に出す
if (args.regrade) {
  const old = JSON.parse(fs.readFileSync(String(args.regrade), "utf8"));
  const byId = Object.fromEntries(loadScenarios().map((s) => [s.id, s]));
  for (const os of old.scenarios) {
    const s = byId[os.id];
    if (!s) continue;
    const grades = os.runs.filter((r) => r.trace).map((r) => gradeScenario(s, r.trace));
    for (const c of grades[0]?.checks ?? []) {
      const n = grades.filter((g) => g.checks.find((x) => x.id === c.id)?.pass).length;
      console.log(`| ${s.id} | ${c.desc} | ${n}/${grades.length} |`);
    }
  }
  process.exit(0);
}

const scenarios = loadScenarios();
const prev = previousResult();
const out = { at: new Date().toISOString(), label: args.label ?? null, base, project, model: args.model ?? null, repeat, scenarios: [] };
for (const s of scenarios) {
  const runs = [];
  for (let i = 0; i < repeat; i++) {
    process.stderr.write(`${s.id} (${i + 1}/${repeat}) …\n`);
    const r = await runOnce(s);
    runs.push(r);
    process.stderr.write(r.ok ? `  ${r.grade.passed}/${r.grade.total} ${r.seconds}s\n` : `  失敗: ${r.error}\n`);
  }
  // check ごとの合格率（何回中何回）
  const checks = (s.japanese === false ? s.checks : [...s.checks, JAPANESE_CHECK]).map((c) => ({
    id: c.id,
    desc: c.desc,
    passed: runs.filter((r) => r.ok && r.grade.checks.find((g) => g.id === c.id)?.pass).length,
    runs: runs.length,
    details: runs.map((r) => (r.ok ? r.grade.checks.find((g) => g.id === c.id)?.detail : r.error)),
  }));
  out.scenarios.push({
    id: s.id,
    title: s.title,
    checks,
    runs: runs.map(({ trace, ...r }) => ({
      ...r,
      tools: trace?.toolCalls?.map((c) => c.name.replace(/^mcp__unibridge__/, "") + (c.name === "Skill" ? `(${c.input?.skill})` : "") + (c.error ? "✗" : "")),
      answer: trace?.texts?.at(-1)?.slice(0, 1500),
      // 採点を変えたときに採点し直せるよう、記録を残す（--regrade）
      trace: trace ? { toolCalls: trace.toolCalls.map((c) => ({ name: c.name, input: c.input, error: c.error })), texts: trace.texts.slice(-3) } : undefined,
    })),
  });
}
fs.mkdirSync(path.join(here, "results"), { recursive: true });
const file = path.join(here, "results", `${out.at.replace(/[:.]/g, "-")}.json`);
fs.writeFileSync(file, JSON.stringify(out, null, 2));

// 表にして出す（前の結果と並べる）
const rate = (c) => `${c.passed}/${c.runs}`;
let total = 0, passed = 0;
console.log(`\n試験の結果 ${out.at}${out.label ? `（${out.label}）` : ""}  前回: ${prev ? prev.at + (prev.label ? `（${prev.label}）` : "") : "なし"}\n`);
console.log("| 場面 | 確かめること | 今回 | 前回 |\n| --- | --- | --- | --- |");
for (const s of out.scenarios) {
  const ps = prev?.scenarios.find((x) => x.id === s.id);
  for (const c of s.checks) {
    total += c.runs; passed += c.passed;
    const pc = ps?.checks.find((x) => x.id === c.id);
    console.log(`| ${s.id} | ${c.desc} | ${rate(c)} | ${pc ? rate(pc) : "—"} |`);
  }
}
console.log(`\n合計 ${passed}/${total}。記録: ${path.relative(process.cwd(), file)}`);
