/**
 * 画面の「Claude」パネルから、開いている Unity プロジェクトについて Claude Code に聞く・頼む。
 *
 * Claude Code をヘッドレス（`claude -p`、stream-json）で、プロジェクトのフォルダを作業場所にして
 * 1回の発言ごとに起動する。続きの会話は `--resume` で同じセッションに繋ぐ。
 *
 * ★会話は「セッション」として複数持つ（一覧から選ぶ・新しく始める）。プロジェクトに結び付けても、
 *   結び付けなくてもよい（プロジェクト一覧の画面から、ブラウザで探すところから頼める）。
 * ★返答は backend が受け取って控えに書き続ける。画面はそれを読みに来るだけなので、パネルを
 *   閉じても・別の画面に移っても、返答は最後まで進む（以前は返答を開いた接続に流していて、
 *   パネルを閉じると流れが見えなくなった）。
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
- パッケージ（VPM。VCC と同じもの）は list_packages・search_packages で調べ、install_packages で入れ、remove_package・update_all_packages で外す・更新できます。作業に要るパッケージが入っていなければ、install_packages で入れてかまいません（入れたものは返答で伝えてください）。外す・更新は操作履歴から戻せないので、頼まれたときだけ行ってください。
- アップロード（VRChat への公開）を頼まれたら upload_avatar を使ってください。画面に確認（著作権の同意と、上書きなら相手のアバター）が出て、利用者が押したときだけ進みます。送り先（PC・Quest・iOS）ごとに切り替えてビルドするので、プロジェクトのビルド対象を先に切り替える必要はありません。呼ぶ前にシーンを保存し、新しいアバターなら名前を決めてください（分からなければ利用者に聞いてください）。頼まれていないのにアップロードはしないでください。
- Web のページは mcp__unibridge__browser_* の道具で開く・読む・押す・打つことができます。画面の「ブラウザ」と同じもので、利用者がログインしたサイト（BOOTH など）はそのまま使えます。パスワードは打たず、ログインが要るときは利用者に「ブラウザ」パネルでログインしてもらってください。
- 落としたファイルは list_downloads で見られます。.unitypackage や、それを入れた zip は import_download でいま開いているプロジェクトに取り込めます。購入・支払い・投稿など、お金が動く・外に書き込む操作はしないでください。
- Unity が開いている間にプロジェクトのファイル（Packages・ProjectSettings・Assets のスクリプトなど）を書き換えると、unibridge が Unity を起動し直します。シーンの中身を変えるときは、ファイルを直接書き換えず mcp__unibridge の道具を使ってください。
- 返答は利用者と同じ言語で、短く。内部の ID や道具の名前ではなく、画面で見える名前で話してください。
- 道具を使う前後の独り言（「まず形式を確かめます」など）は書かず、終わったら結果だけを書いてください。
- 画面は文字をそのまま出すので、表・見出し・太字などの Markdown は使わず、短い文と「- 」の箇条書きで書いてください。`;

/** いま走っている返答（1つだけ。Unity の操作は1列なので並べても速くならない） */
let running: { sessionId: string; child: ChildProcess; cancelled: boolean } | null = null;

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

// --- 会話（セッション）の控え ------------------------------------------------------

export type AssistantSession = {
  id: string;
  /** 一覧に出す名前（最初の発言から作る） */
  title: string;
  /** 結び付けたプロジェクト（無ければプロジェクトの外の作業フォルダで動く） */
  projectId: string | null;
  /** Claude Code 側のセッション（--resume で続きを繋ぐ） */
  sessionId: string | null;
  messages: AssistantMessage[];
  createdAt: string;
  updatedAt: string;
};

export type AssistantSessionSummary = Pick<AssistantSession, "id" | "title" | "projectId" | "createdAt" | "updatedAt"> & {
  running: boolean;
  messageCount: number;
};

function sessionsDir(): string {
  return path.join(config.configDir, "assistant", "sessions");
}

/** プロジェクトに結び付けない会話の作業フォルダ */
function workspaceDir(): string {
  const d = path.join(config.configDir, "assistant", "workspace");
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function sessionPath(id: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("bad session id");
  return path.join(sessionsDir(), `${id}.json`);
}

/**
 * 以前のプロジェクトごとの会話（assistant/<projectId>.json）をセッションに移す。
 * 移したものは .migrated を付けて残す（消さない）
 */
function migrateLegacy(): void {
  const dir = path.join(config.configDir, "assistant");
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".json"));
  } catch {
    return;
  }
  for (const n of names) {
    const projectId = n.replace(/\.json$/, "");
    try {
      const t = JSON.parse(fs.readFileSync(path.join(dir, n), "utf-8")) as { sessionId: string | null; messages: AssistantMessage[] };
      if (t.messages?.length) {
        const first = t.messages.find((m) => m.role === "user");
        const at = t.messages[t.messages.length - 1]?.at ?? new Date().toISOString();
        saveSession({
          id: `p-${projectId.replace(/[^A-Za-z0-9_-]/g, "_")}`,
          title: (first?.text ?? projectId).slice(0, 40),
          projectId,
          sessionId: t.sessionId,
          messages: t.messages,
          createdAt: t.messages[0]?.at ?? at,
          updatedAt: at,
        });
      }
      fs.renameSync(path.join(dir, n), path.join(dir, `${n}.migrated`));
    } catch {
      // 読めないものはそのまま残す
    }
  }
}

export function loadSession(id: string): AssistantSession | null {
  try {
    return JSON.parse(fs.readFileSync(sessionPath(id), "utf-8")) as AssistantSession;
  } catch {
    return null;
  }
}

function saveSession(s: AssistantSession): void {
  fs.mkdirSync(sessionsDir(), { recursive: true });
  fs.writeFileSync(sessionPath(s.id), JSON.stringify(s, null, 2), "utf-8");
}

export function listSessions(): AssistantSessionSummary[] {
  migrateLegacy();
  let names: string[] = [];
  try {
    names = fs.readdirSync(sessionsDir()).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const out: AssistantSessionSummary[] = [];
  for (const n of names) {
    const s = loadSession(n.replace(/\.json$/, ""));
    if (!s) continue;
    out.push({
      id: s.id,
      title: s.title,
      projectId: s.projectId,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      running: running?.sessionId === s.id,
      messageCount: s.messages.length,
    });
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function createSession(projectId: string | null): AssistantSession {
  const now = new Date().toISOString();
  const s: AssistantSession = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    title: "",
    projectId,
    sessionId: null,
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
  saveSession(s);
  return s;
}

export function deleteSession(id: string): boolean {
  if (running?.sessionId === id) return false;
  try {
    fs.rmSync(sessionPath(id));
    return true;
  } catch {
    return false;
  }
}

/** 画面が読みに来る形（返答中なら、待っている許可も） */
export function sessionView(id: string) {
  const s = loadSession(id);
  if (!s) return null;
  const isRunning = running?.sessionId === id;
  const waiting = isRunning
    ? [...permissions.values()].filter((p) => p.allow === undefined).map(({ id: pid, summary, toolName }) => ({ id: pid, summary, toolName }))
    : [];
  return {
    ...s,
    running: isRunning,
    permissions: waiting,
    // 変わったかどうかの印。画面はこれを送り返し、同じなら中身を受け取らない
    etag: `${s.updatedAt}|${isRunning ? 1 : 0}|${waiting.map((p) => p.id).join(",")}`,
  };
}

export function runningSessionId(): string | null {
  return running?.sessionId ?? null;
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
 * 1回の発言を Claude Code に渡す。**返答を待たずに返る**（返答は backend の中で最後まで進み、
 * 控えに書き続ける。画面は sessionView を読みに来る）。
 * openProject は、いま unibridge で開いているプロジェクト（Unity の道具と取り込みはこれに対して動く）
 */
export function askAssistant(
  sessionId: string,
  message: string,
  mode: AssistantMode,
  openProject: { id: string; name: string; path: string } | null,
): void {
  if (running) throw new Error("assistant_busy");
  const session = loadSession(sessionId);
  if (!session) throw new Error("no such session");

  const now = new Date().toISOString();
  if (!session.title) session.title = message.replace(/\s+/g, " ").slice(0, 40);
  session.messages.push({ role: "user", text: message, at: now });
  const reply: AssistantMessage = { role: "assistant", text: "", tools: [], at: now };
  session.messages.push(reply);
  session.updatedAt = now;
  saveSession(session);

  // 書き込みはまとめる（文字は1文字ずつ届く）
  let saveTimer: NodeJS.Timeout | null = null;
  const touch = () => {
    session.updatedAt = new Date().toISOString();
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveSession(session);
    }, 300);
  };

  const mcpConfig = {
    mcpServers: {
      unibridge: {
        command: process.execPath,
        args: [MCP_SCRIPT],
        env: { UNIBRIDGE_URL: `http://localhost:${config.port}`, UNIBRIDGE_PERMISSION_UI: "1" },
      },
    },
  };
  const boundPath = session.projectId ? path.join(config.projectsRoot, session.projectId) : null;
  const cwd = boundPath && fs.existsSync(boundPath) ? boundPath : workspaceDir();
  const context = openProject
    ? `いま unibridge で開いているプロジェクト: ${openProject.name}（Unity の道具と取り込みはこのプロジェクトに対して動きます）。`
    : "いま unibridge で開いているプロジェクトはありません（Unity の道具と取り込みは使えません。プロジェクトを開いてもらってください）。";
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
    "mcp__unibridge__list_history", "mcp__unibridge__scene_screenshot",
    "mcp__unibridge__list_packages", "mcp__unibridge__search_packages",
    // 入れるのは新しいプロジェクトでまず要る作業なので聞かない（外す・更新は聞く）
    "mcp__unibridge__install_packages",
    "mcp__unibridge__browser_read", "mcp__unibridge__browser_screenshot", "mcp__unibridge__list_downloads",
    // アップロードは画面の確認ダイアログで本人が同意する。その前に「許可／拒否」を重ねて聞かない
    "mcp__unibridge__upload_avatar",
    "--append-system-prompt", `${SYSTEM_PROMPT}\n${context}`,
  ];
  if (session.sessionId) args.push("--resume", session.sessionId);

  const bin = process.env.CLAUDE_BIN || "claude";
  const child = spawn(bin, args, { cwd, env: childEnv(), stdio: ["pipe", "pipe", "pipe"] });
  const state = { sessionId, child, cancelled: false };
  running = state;
  emitPermission = (e) => {
    // 控えにも残す（開き直したときに、何を許した・断ったかが分かるように）
    if (e.type === "permission") reply.tools!.push({ id: e.permission.id, name: "permission", summary: e.permission.summary });
    if (e.type === "permission_decided") {
      const call = reply.tools!.find((x) => x.id === e.id);
      if (call) call.ok = e.allow;
    }
    touch();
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
      session.sessionId = ev.session_id;
      touch();
      return;
    }
    if (ev.type === "stream_event") {
      const inner = ev.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
      if (inner?.type === "content_block_delta" && inner.delta?.type === "text_delta" && inner.delta.text) {
        reply.text += inner.delta.text;
        touch();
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
        }
      }
      // 段落の切れ目（道具を呼んだあとに続きを書く）を見やすくする
      if (reply.text && !reply.text.endsWith("\n")) reply.text += "\n\n";
      touch();
      return;
    }
    if (ev.type === "user") {
      const content = (ev.message as { content?: unknown[] } | undefined)?.content ?? [];
      for (const block of content as { type: string; tool_use_id?: string; is_error?: boolean }[]) {
        if (block.type === "tool_result" && block.tool_use_id) {
          const call = toolsById.get(block.tool_use_id);
          if (call) call.ok = !block.is_error;
        }
      }
      touch();
      return;
    }
    if (ev.type === "result") {
      sawResult = true;
      if (typeof ev.session_id === "string") session.sessionId = ev.session_id;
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

  void (async () => {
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
    if (saveTimer) clearTimeout(saveTimer);
    session.updatedAt = new Date().toISOString();
    saveSession(session);
  })();
}
