/**
 * 画面の「Claude」パネルから、開いている Unity プロジェクトについて Claude Code に聞く・頼む。
 *
 * Claude Code をヘッドレス（`claude -p`、stream-json）で、プロジェクトのフォルダを作業場所にして
 * 1回の発言ごとに起動する。続きの会話は `--resume` で同じセッションに繋ぐ。
 *
 * 許可の扱いは Claude Code と同じモード（毎回聞く / 編集は自動で許可 / Auto / Plan）から画面で選ぶ。
 * 既定は Auto。Claude Code がふだん使う道具（Bash・編集など）に、unibridge の MCP サーバー
 * （`assistant/unibridge-mcp.mjs`）の Unity の道具を足して渡す。Unity の道具はどれも仕事の列を通って
 * 操作履歴に載る（戻せる）。
 * ★許可が要る場面では、Claude Code が MCP の `approve` を呼ぶ（--permission-prompt-tool）。
 *   backend が画面に「許可 / 拒否」を出し、押されるまで待つ。
 * ★利用者の Claude Code の設定（hook・他の MCP・プラグイン）は読ませない。夜間の hook などが
 *   この会話の中で動くと、画面から頼んだことと関係の無いことが起きる。
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config.js";
import { reportLog } from "../logs/bus.js";

export type AssistantToolCall = {
  id: string;
  name: string;
  /** 画面に出す短い説明（引数の要約） */
  summary: string;
  ok?: boolean;
};

export type AssistantMessage = {
  role: "user" | "assistant";
  text: string;
  tools?: AssistantToolCall[];
  /** 失敗・中止で終わった返答 */
  error?: string;
  at: string;
};

type Transcript = {
  sessionId: string | null;
  messages: AssistantMessage[];
};

/** Claude Code の許可モード（画面の選択肢と同じ並び） */
export const ASSISTANT_MODES = ["manual", "acceptEdits", "auto", "plan"] as const;
export type AssistantMode = (typeof ASSISTANT_MODES)[number];

export type AssistantPermission = { id: string; summary: string; toolName: string };

export type AssistantEvent =
  | { type: "permission"; permission: AssistantPermission }
  | { type: "permission_decided"; id: string; allow: boolean }
  | { type: "text"; text: string }
  | { type: "tool"; tool: AssistantToolCall }
  | { type: "tool_result"; id: string; ok: boolean }
  | { type: "done"; ok: boolean; error?: string };

const MCP_SCRIPT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../assistant/unibridge-mcp.mjs",
);

const SYSTEM_PROMPT = `あなたは unibridge（VRChat アバターの Unity プロジェクトをブラウザから操作する道具）の「Claude」パネルにいます。
作業フォルダは、利用者がいま unibridge で開いている Unity プロジェクトです。
- Unity の中身（シーンの GameObject・コンポーネント・プロパティ・メニュー）を読む・変えるには mcp__unibridge の道具を使ってください。Read / Glob / Grep はファイルを読むだけです。
- GameObject は get_hierarchy が出す「/」区切りの道筋で指定します。アバターの骨は深いので、find で名前から探すと早いです。
- 変更は unibridge の操作履歴に残り、利用者は History パネルから戻せます。それでも、頼まれていない変更はしないでください。
- run_menu_item の結果は保存されません。残すなら save_scene を呼んでください（set_property・add_prefab・delete_gameobject・remove_component は保存まで行います）。
- アップロード（VRChat への公開）は unibridge の Upload パネルで利用者が行います。代わりに行わないでください。
- Unity が開いている間にプロジェクトのファイル（Packages・ProjectSettings・Assets のスクリプトなど）を書き換えると、unibridge が Unity を起動し直します。シーンの中身を変えるときは、ファイルを直接書き換えず mcp__unibridge の道具を使ってください。
- 返答は利用者と同じ言語で、短く。内部の ID や道具の名前ではなく、画面で見える名前で話してください。
- 道具を使う前後の独り言（「まず形式を確かめます」など）は書かず、終わったら結果だけを書いてください。
- 画面は文字をそのまま出すので、表・見出し・太字などの Markdown は使わず、短い文と「- 」の箇条書きで書いてください。`;

/** いま走っている返答（1つだけ。Unity の操作は1列なので並べても速くならない） */
let running: { projectId: string; child: ChildProcess; cancelled: boolean } | null = null;

// --- 許可を聞く（MCP の approve → 画面 → 押された答え） --------------------------

type PendingPermission = AssistantPermission & { input: unknown; allow?: boolean };
const permissions = new Map<string, PendingPermission>();
let emitPermission: ((e: AssistantEvent) => void) | null = null;
let permissionSeq = 0;

/** MCP の approve から呼ばれる。画面に出し、id を返す（答えは pollPermission で見る） */
export function requestPermission(toolName: string, input: unknown): string {
  const id = `perm-${Date.now()}-${++permissionSeq}`;
  const p: PendingPermission = {
    id,
    toolName,
    input,
    summary: summarize(toolName, (input ?? {}) as Record<string, unknown>),
  };
  permissions.set(id, p);
  if (!running || !emitPermission) {
    p.allow = false; // 返答中でなければ誰も押せない
  } else {
    emitPermission({ type: "permission", permission: { id, summary: p.summary, toolName } });
  }
  return id;
}

export function pollPermission(id: string): { decided: boolean; allow: boolean; input?: unknown } {
  const p = permissions.get(id);
  if (!p) return { decided: true, allow: false };
  if (p.allow === undefined) return { decided: false, allow: false };
  permissions.delete(id);
  return { decided: true, allow: p.allow, input: p.input };
}

export function decidePermission(id: string, allow: boolean): boolean {
  const p = permissions.get(id);
  if (!p || p.allow !== undefined) return false;
  p.allow = allow;
  emitPermission?.({ type: "permission_decided", id, allow });
  return true;
}

/** 返答が終わった・止めたときに、待っている許可を全部断る */
function denyAllPermissions(): void {
  for (const p of permissions.values()) if (p.allow === undefined) p.allow = false;
}

function transcriptPath(projectId: string): string {
  return path.join(config.configDir, "assistant", `${projectId}.json`);
}

export function loadTranscript(projectId: string): Transcript {
  try {
    return JSON.parse(fs.readFileSync(transcriptPath(projectId), "utf-8")) as Transcript;
  } catch {
    return { sessionId: null, messages: [] };
  }
}

function saveTranscript(projectId: string, t: Transcript): void {
  const p = transcriptPath(projectId);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(t, null, 2), "utf-8");
}

/** 会話を最初からにする（Claude Code 側のセッションは残るが、もう繋がない） */
export function resetTranscript(projectId: string): void {
  saveTranscript(projectId, { sessionId: null, messages: [] });
}

export function isAssistantRunning(): boolean {
  return running !== null;
}

export function cancelAssistant(): boolean {
  if (!running) return false;
  running.cancelled = true;
  denyAllPermissions();
  running.child.kill("SIGTERM");
  return true;
}

/** 道具の呼び出しを、画面に出す短い文にする */
function summarize(name: string, input: Record<string, unknown>): string {
  const short = name.replace(/^mcp__unibridge__/, "");
  const parts = ["path", "propertyPath", "value", "prefabPath", "parentPath", "menuPath", "find", "pattern", "file_path", "command", "url"]
    .filter((k) => input[k] !== undefined && input[k] !== "")
    .map((k) => String(input[k]));
  return parts.length ? `${short}: ${parts.join(" / ")}` : short;
}

/** Claude Code に渡す環境。いまのセッションの印（CLAUDECODE など）は外す（入れ子と見なされる） */
function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if ((k === "CLAUDECODE" || k.startsWith("CLAUDE_CODE_") || k === "CLAUDE_PID" || k === "CLAUDE_EFFORT")) continue;
    env[k] = v;
  }
  return env;
}

/**
 * 1回の発言を Claude Code に渡し、返ってくる流れを onEvent で返す。
 * 会話の控え（画面を開き直したときに出すもの）もここで書く
 */
export async function askAssistant(
  project: { id: string; path: string },
  message: string,
  mode: AssistantMode,
  onEvent: (e: AssistantEvent) => void,
): Promise<void> {
  if (running) throw new Error("assistant_busy");

  const transcript = loadTranscript(project.id);
  transcript.messages.push({ role: "user", text: message, at: new Date().toISOString() });
  const reply: AssistantMessage = { role: "assistant", text: "", tools: [], at: new Date().toISOString() };
  transcript.messages.push(reply);
  saveTranscript(project.id, transcript);

  const mcpConfig = {
    mcpServers: {
      unibridge: {
        command: process.execPath,
        args: [MCP_SCRIPT],
        env: { UNIBRIDGE_URL: `http://localhost:${config.port}` },
      },
    },
  };
  const args = [
    "-p",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--setting-sources", "project",
    "--mcp-config", JSON.stringify(mcpConfig),
    "--strict-mcp-config",
    "--permission-mode", mode,
    // 許可が要る場面は画面で聞く（approve 自身は聞かない）
    "--permission-prompt-tool", "mcp__unibridge__approve",
    // 読むだけの道具は、Claude Code でファイルを読むのと同じく聞かない
    "--allowedTools",
    "Read", "Glob", "Grep",
    "mcp__unibridge__get_status", "mcp__unibridge__list_scenes", "mcp__unibridge__list_prefabs",
    "mcp__unibridge__get_hierarchy", "mcp__unibridge__get_inspector", "mcp__unibridge__list_menu_items",
    "mcp__unibridge__list_history",
    "--append-system-prompt", SYSTEM_PROMPT,
  ];
  if (transcript.sessionId) args.push("--resume", transcript.sessionId);

  const bin = process.env.CLAUDE_BIN || "claude";
  const child = spawn(bin, args, { cwd: project.path, env: childEnv(), stdio: ["pipe", "pipe", "pipe"] });
  const state = { projectId: project.id, child, cancelled: false };
  running = state;
  emitPermission = (e) => {
    // 控えにも残す（開き直したときに、何を許した・断ったかが分かるように）
    if (e.type === "permission") reply.tools!.push({ id: e.permission.id, name: "permission", summary: e.permission.summary });
    if (e.type === "permission_decided") {
      const call = reply.tools!.find((x) => x.id === e.id);
      if (call) call.ok = e.allow;
    }
    onEvent(e);
  };
  // 発言は標準入力で渡す（引数だと「-」で始まる文が引数として読まれる）
  child.stdin?.end(message);

  let stderr = "";
  child.stderr?.on("data", (d: Buffer) => {
    stderr += d.toString();
    if (stderr.length > 8000) stderr = stderr.slice(-8000);
  });

  let buf = "";
  let resultError: string | undefined;
  let sawResult = false;
  const toolsById = new Map<string, AssistantToolCall>();

  const handleLine = (line: string) => {
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (ev.type === "system" && ev.subtype === "init" && typeof ev.session_id === "string") {
      transcript.sessionId = ev.session_id;
      return;
    }
    if (ev.type === "stream_event") {
      const inner = ev.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
      if (inner?.type === "content_block_delta" && inner.delta?.type === "text_delta" && inner.delta.text) {
        reply.text += inner.delta.text;
        onEvent({ type: "text", text: inner.delta.text });
      }
      return;
    }
    if (ev.type === "assistant") {
      const content = (ev.message as { content?: unknown[] } | undefined)?.content ?? [];
      for (const block of content as { type: string; id?: string; name?: string; input?: Record<string, unknown> }[]) {
        if (block.type === "tool_use" && block.id && block.name) {
          const call: AssistantToolCall = { id: block.id, name: block.name, summary: summarize(block.name, block.input ?? {}) };
          toolsById.set(block.id, call);
          reply.tools!.push(call);
          onEvent({ type: "tool", tool: call });
        }
      }
      // 段落の切れ目（道具を呼んだあとに続きを書く）を見やすくする
      if (reply.text && !reply.text.endsWith("\n")) {
        reply.text += "\n\n";
        onEvent({ type: "text", text: "\n\n" });
      }
      return;
    }
    if (ev.type === "user") {
      const content = (ev.message as { content?: unknown[] } | undefined)?.content ?? [];
      for (const block of content as { type: string; tool_use_id?: string; is_error?: boolean }[]) {
        if (block.type === "tool_result" && block.tool_use_id) {
          const call = toolsById.get(block.tool_use_id);
          if (call) call.ok = !block.is_error;
          onEvent({ type: "tool_result", id: block.tool_use_id, ok: !block.is_error });
        }
      }
      return;
    }
    if (ev.type === "result") {
      sawResult = true;
      if (typeof ev.session_id === "string") transcript.sessionId = ev.session_id;
      if (ev.is_error) resultError = typeof ev.result === "string" ? ev.result : String(ev.subtype ?? "error");
    }
  };

  child.stdout?.on("data", (d: Buffer) => {
    buf += d.toString();
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) handleLine(line);
    }
  });

  const code: number | null = await new Promise((resolve) => {
    child.on("error", (e) => {
      stderr += String(e);
      resolve(-1);
    });
    child.on("close", (c, signal) => resolve(signal ? -2 : c));
  });
  if (buf.trim()) handleLine(buf.trim());
  denyAllPermissions();
  emitPermission = null;
  running = null;

  let error: string | undefined;
  // 止めたときは、claude がシグナルを受けて自分で終わる（143 で返る）こともある
  if (code === -2 || state.cancelled) error = "cancelled";
  else if (resultError) error = resultError;
  else if (code !== 0 || !sawResult) error = stderr.trim().split("\n").slice(-3).join(" ") || `claude exited with ${code}`;
  if (error) {
    reply.error = error;
    reportLog("system", `[Assistant] ${error}`, error === "cancelled" ? "info" : "error");
  }
  reply.text = reply.text.trim();
  saveTranscript(project.id, transcript);
  onEvent({ type: "done", ok: !error, error });
}
