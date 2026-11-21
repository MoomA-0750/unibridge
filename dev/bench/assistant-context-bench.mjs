#!/usr/bin/env node
// Claude パネルの会話が始めに読む文脈（トークン）の内訳を測る。
// パネルと同じ起動の引数で `claude -p` を1回ずつ呼び、組み込みの道具・unibridge の MCP の道具・プラグイン・指示を
// 1つずつ外したときの、最初の呼び出しの入力トークン（input + cache_creation + cache_read）を比べる。
// Claude の使用量を少し使う（1回 約 70k トークンの入力 × 変え方の数）。
//
//   node dev/bench/assistant-context-bench.mjs [--model opus] [--only full,noBuiltin]
//
// MCP の道具は backend が無くても一覧は出る（呼ばないので）。cwd は空の一時フォルダ（プロジェクトの CLAUDE.md を読ませない）。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i >= 0 ? process.argv[i + 1] : d;
};
const model = arg("--model", "opus");
const only = arg("--only", "")?.split(",").filter(Boolean);

const src = fs.readFileSync(path.join(root, "packages/backend/src/assistant/claude.ts"), "utf8");
// パネルの指示は assistant/guide.md から（claude.ts の panelGuide と同じ読み方。<!-- outside --> の中と1行の注記を除く）
const systemPrompt = (() => {
  const out = [];
  let skip = false;
  for (const line of fs.readFileSync(path.join(root, "packages/backend/assistant/guide.md"), "utf8").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (line === "<!-- outside -->") skip = true;
    else if (line === "<!-- /outside -->") skip = false;
    else if (!skip && !/^<!--.*-->$/.test(line)) out.push(line);
  }
  return out.join("\n").trim();
})();
// パネルの起動の引数から --tools を読む（無ければ既定の組み込みの道具）
const toolsMatch = /"--tools",\s*"([^"]*)"/.exec(src);
const panelTools = toolsMatch ? toolsMatch[1] : null;
// パネルの組み込みの道具（claude.ts の PANEL_BUILTIN_TOOLS）
const builtinMatch = /PANEL_BUILTIN_TOOLS = \[([^\]]*)\]/.exec(src);
const panelBuiltin = (builtinMatch ? [...builtinMatch[1].matchAll(/"(\w+)"/g)].map((x) => x[1]) : [])
  .concat(process.platform === "win32" ? ["PowerShell"] : []).join(",");

const mcpConfig = {
  mcpServers: {
    unibridge: {
      command: process.execPath,
      args: [path.join(root, "packages/backend/assistant/unibridge-mcp.mjs")],
      env: { UNIBRIDGE_URL: "http://127.0.0.1:9", UNIBRIDGE_PERMISSION_UI: "1", UNIBRIDGE_ALWAYS_LOAD: "1", UNIBRIDGE_PROJECT: "bench" },
    },
  },
};
// パネルの外の Claude Code に登録したときの形（alwaysLoad なし・instructions と get_guide）
const outsideMcpConfig = {
  mcpServers: {
    unibridge: { command: process.execPath, args: [path.join(root, "packages/backend/assistant/unibridge-mcp.mjs")], env: { UNIBRIDGE_URL: "http://127.0.0.1:9" } },
  },
};
const pluginDir = path.join(root, "packages/backend/assistant/plugin");

function run(name, { builtin = true, mcp = true, mcpCfg = mcpConfig, plugin = true, prompt = true, tools, env = {} } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ub-ctx-"));
  const args = ["-p", "「OK」とだけ返してください。道具は使わないでください。", "--output-format", "json", "--model", model,
    "--setting-sources", "project", "--strict-mcp-config", "--permission-mode", "default"];
  if (mcp) args.push("--mcp-config", JSON.stringify(mcpCfg));
  if (plugin) args.push("--plugin-dir", pluginDir);
  if (!builtin) args.push("--tools", "");
  else if (tools !== undefined) args.push("--tools", tools);
  if (prompt) args.push("--append-system-prompt", `${systemPrompt}\nいま unibridge で開いているプロジェクト: bench。`);
  const r = spawnSync(process.env.CLAUDE_BIN || "claude", args, { cwd, encoding: "utf8", timeout: 300_000, env: { ...process.env, ...env } });
  fs.rmSync(cwd, { recursive: true, force: true });
  let total = null;
  try {
    const j = JSON.parse(r.stdout);
    const u = j.usage ?? {};
    total = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  } catch {
    console.error(name, "失敗", r.stderr?.slice(-400), r.stdout?.slice(-400));
  }
  return total;
}

const variants = {
  full: {},
  panelTools: panelTools !== null ? { tools: panelTools } : {},
  noBuiltin: { builtin: false },
  noMcp: { mcp: false },
  noPlugin: { plugin: false },
  noPrompt: { prompt: false },
  bare: { builtin: false, mcp: false, plugin: false, prompt: false },
  // パネルと同じく ToolSearch を切る（道具の説明を最初から全部読む）
  noSearch: { env: { ENABLE_TOOL_SEARCH: "false" } },
  noSearchNoMcp: { mcp: false, env: { ENABLE_TOOL_SEARCH: "false" } },
  noSearchPanelTools: { tools: "Read,Glob,Grep,Skill,Bash,Edit,Write", env: { ENABLE_TOOL_SEARCH: "false" } },
  // 今のパネルの形（よく使う道具だけ最初から・組み込みはパネルが使う物だけ）
  proposed: { tools: panelBuiltin, env: { ENABLE_TOOL_SEARCH: "true" } },
  // パネルの外（素の Claude Code に unibridge だけ登録。指示・プラグインなし）と、比べる台の unibridge なし
  outside: { mcpCfg: outsideMcpConfig, plugin: false, prompt: false },
  outsideNoMcp: { mcp: false, plugin: false, prompt: false },
};
// --probe-deferred: 後から読む道具（upload_status）を ToolSearch で見つけられるか
if (process.argv.includes("--probe-deferred")) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ub-ctx-"));
  const r = spawnSync(process.env.CLAUDE_BIN || "claude", ["-p", "unibridge の upload_status という道具の入力の形（引数の名前）を調べて、名前だけ答えてください。道具そのものは呼ばないでください。",
    "--output-format", "stream-json", "--verbose", "--model", model, "--setting-sources", "project", "--strict-mcp-config", "--mcp-config", JSON.stringify(mcpConfig),
    "--tools", panelBuiltin], { cwd, encoding: "utf8", timeout: 300_000, env: { ...process.env, ENABLE_TOOL_SEARCH: "true" } });
  fs.rmSync(cwd, { recursive: true, force: true });
  const used = [...r.stdout.matchAll(/"type":"tool_use","id":"[^"]+","name":"([^"]+)"/g)].map((x) => x[1]);
  const last = r.stdout.trim().split("\n").pop();
  console.log("使った道具:", used.join(", ") || "なし", "／答え:", (() => { try { return JSON.parse(last).result; } catch { return last.slice(0, 200); } })());
  process.exit(0);
}
const results = {};
for (const [k, v] of Object.entries(variants)) {
  if (only?.length && !only.includes(k)) continue;
  results[k] = run(k, v);
  console.log(`${k.padEnd(11)} ${results[k]}`);
}
if (results.full != null) {
  for (const [k, label] of [["noBuiltin", "組み込みの道具"], ["noMcp", "unibridge の MCP の道具"], ["noPlugin", "プラグイン（skill の一覧・フック）"], ["noPrompt", "unibridge の指示"]]) {
    if (results[k] != null) console.log(`${label}: 約 ${results.full - results[k]} トークン`);
  }
  if (results.bare != null) console.log(`残り（Claude Code 自身の指示など）: 約 ${results.bare} トークン`);
}
