/**
 * 画面の「Claude」パネルから、開いている Unity プロジェクトについて Claude Code に聞く・頼む。
 *
 * Claude Code をヘッドレス（`claude -p`、入出力とも stream-json）で、プロジェクトのフォルダを作業場所にして
 * 起動する。続きの会話は `--resume` で同じセッションに繋ぐ。
 * ★返答中にも発言できる（Claude Code 本家のキューと同じ）。起動したプロセスの標準入力を開けたままにし、
 *   返答中の発言はそこへ流す。Claude Code は道具が終わった区切りで今の返答に取り込む（返答が終わって
 *   いれば次の返答として始める）。取り込んだ時点で発言が返ってくる（--replay-user-messages）ので、
 *   それまでは「待っている発言」として画面に出す。待っている発言が無いまま返答が終わったら入力を閉じ、
 *   プロセスは終わる。
 * ★止める（割り込み）は、プロセスを殺さず control_request の interrupt で今の返答だけを止める。
 *   待っている発言があれば、そのまま続けて取り込まれる。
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
import { clip, notify } from "../push/web-push.js";
import { registerKeepAlive } from "../unity/keep-alive.js";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config.js";
import { activeProjectId, runInProject } from "../projects/scope.js";
import { reportLog } from "../logs/bus.js";
import { CodexDriver } from "./codex-driver.js";
import { AgyDriver } from "./agy-driver.js";

export type AssistantToolCall = {
  id: string;
  name: string;
  /** 画面に出す短い説明（引数の要約） */
  summary: string;
  ok?: boolean;
  /** この道具を呼ぶ前に Claude が書いた一言（「目元に寄って撮ります」など）。返答の本文からは外す */
  note?: string;
};

export type AssistantMessage = {
  /** 返答の印（Claude の道具が頼んだ操作の履歴に付く。返答ぶんをまとめて戻すのに使う） */
  id?: string;
  role: "user" | "assistant";
  text: string;
  tools?: AssistantToolCall[];
  /** 失敗・中止で終わった返答 */
  error?: string;
  at: string;
  /** "resume" = 再起動のあとの続きの頼み（RESUME_MESSAGE）。画面は text の代わりに訳した一文を出す */
  kind?: "resume";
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
/**
 * 作業ごとの手順（skills）と、手順を守らせるフック（hooks）をまとめた Claude Code のプラグイン（2026-11-20）。
 * 指示が増え続けたので、いつも要るものだけを SYSTEM_PROMPT に残し、作業ごとの手順は skill に、
 * 守らせたい順序（点検してから上げる・着脱を作ったら両方を測る）はフックに移した。利用者の Unity プロジェクトには置かない
 */
/** 組み込みの道具（--tools）。PowerShell は Windows だけにある */
const PANEL_BUILTIN_TOOLS = ["Bash", "Read", "Glob", "Grep", "Edit", "Write", "Skill", "WebFetch", "WebSearch", "TaskOutput", "TaskStop"]
  .concat(process.platform === "win32" ? ["PowerShell"] : [])
  .join(",");

const PLUGIN_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../assistant/plugin",
);

/**
 * 道具の使い方（assistant/guide.md）。パネルの外の Claude Code も get_guide で同じ物を読むので、正本はファイルに1つ。
 * <!-- panel --> の中はパネルだけ、<!-- outside --> の中は外だけ、1行の <!-- … --> は注記で渡さない（2026-11-21）
 */
const GUIDE_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../assistant/guide.md");
export function panelGuide(text = fs.readFileSync(GUIDE_FILE, "utf8")): string {
  const out: string[] = [];
  let skip = false;
  for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (line === "<!-- outside -->") skip = true;
    else if (line === "<!-- /outside -->") skip = false;
    else if (!skip && !/^<!--.*-->$/.test(line)) out.push(line);
  }
  return out.join("\n").trim();
}
const SYSTEM_PROMPT = panelGuide();

/** いま走っている返答（1つだけ。Unity の操作は1列なので並べても速くならない） */
type Running = {
  sessionId: string;
  child: ChildProcess;
  /** プロセスごと止めた（割り込みが効かなかった） */
  killed: boolean;
  /** 割り込みを頼んだ（今の返答の終わりを「止めた」として残す） */
  interrupting: boolean;
  /** 標準入力が開いている（閉じたあとの発言は、終わってから次のプロセスで送る） */
  inputOpen: boolean;
  /** 送った発言のうち、まだ Claude から返ってこない（取り込まれていない）もの。recorded は控えに書き済み */
  inFlight: { text: string; recorded: boolean }[];
  /** 入力を閉じたあとに来た発言 */
  backlog: string[];
  mode: AssistantMode;
  openProject: OpenProject;
  write: (obj: unknown) => void;
  /** 返答している（結果がまだ来ていない） */
  turnActive: boolean;
  /** 返答が済んで残っていたプロセスを、次の発言のために止めた（控えはもう次のプロセスのもの） */
  superseded: boolean;
  /** 許可を聞く・答えを控えに残す（この返答の分だけ） */
  emit: (e: AssistantEvent) => void;
  /**
   * 片付け（返答中の印・書き途中の控えを消して、控えを書き切る）。プロセスが終わったときと、
   * 止めた側（supersede）の両方から呼ぶ。二度目は何もしない
   */
  release: () => void;
  /** 標準入力を閉じる（プロセスが終わり、backlog があれば次のプロセスで送る） */
  closeInput: () => void;
  interrupt?: () => void;
  /** 返答の合間に会話を整理している（/compact の結果がまだ来ていない） */
  compacting: boolean;
  /** 返答の合間に、新しい会話へ渡す要点を書かせている（結果が来たら Claude Code の会話を替える） */
  handingOff: boolean;
  /** 起動したときのモデル・Effort（変わったら区切りで起動し直す） */
  choice?: AssistantChoice;
};
type OpenProject = { id: string; name: string; path: string } | null;

/** 入力欄の下で選ぶモデルと Effort（Claude Code の --model・--effort） */
export const ASSISTANT_MODELS = ["opus", "fable", "sonnet", "haiku"] as const;
/**
 * 入力欄の下で選んでいないときのモデル。★本人の判断で Opus（Claude Code の既定）から Sonnet にした（2026-11-20）。
 * 試験の 8 場面でどちらも 34/36、読んだ文脈の合計は Opus 20.6M・Sonnet 14.5M トークン
 */
const DEFAULT_ASSISTANT_MODEL: (typeof ASSISTANT_MODELS)[number] = "sonnet";
export const ASSISTANT_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type AssistantChoice = { model?: (typeof ASSISTANT_MODELS)[number]; effort?: (typeof ASSISTANT_EFFORTS)[number] };
const sameChoice = (a?: AssistantChoice, b?: AssistantChoice) => (a?.model ?? "") === (b?.model ?? "") && (a?.effort ?? "") === (b?.effort ?? "");

/**
 * 使用量の上限（Claude Code が rate_limit_event で知らせる。5時間・週ごと）。どの会話の返答からでも最後に届いたもの。
 * 入力欄の下の輪を押すと出す（claude.ai の Plan usage limits と同じ）
 */
type UsageLimit = { type: string; utilization: number | null; resetsAt: number | null; status: string; at: string };
const usageLimits = new Map<string, UsageLimit>();
export function assistantUsageLimits(): UsageLimit[] {
  return [...usageLimits.values()].sort((a, b) => a.type.localeCompare(b.type));
}
/**
 * 返答中のもの。★プロジェクトごとに1つ（別のタブ・端末で別のプロジェクトを開いて、それぞれ Claude に
 * 頼める）。以前は全体で1つで、別のプロジェクトのタブから頼むと「返答中」で断っていた。
 * 今の要求のプロジェクト（projects/scope.ts）の返答を `currentRun()` で引く
 */
const runs = new Map<string, Running>();
/** プロジェクトを開いていない会話の返答の持ち場（どのプロジェクトの id とも重ならない） */
const NO_PROJECT_KEY = "";
const runKey = (): string => activeProjectId() ?? NO_PROJECT_KEY;
/**
 * 返答の持ち場。★プロジェクトの無い会話は、決まった持ち場に置く。以前は要求の名乗り（名乗らなければ
 * 最後に選ばれたプロジェクト）で決めていて、プロジェクトの無い会話がほかのプロジェクトの持ち場を
 * 塞ぐことがあった（2026-11-15）
 */
const keyFor = (openProject: OpenProject): string => openProject?.id ?? NO_PROJECT_KEY;
function currentRun(): Running | null {
  return runs.get(runKey()) ?? null;
}
/** 会話の id から返答を探す（どのプロジェクトの返答でも） */
function runFor(sessionId: string): Running | null {
  for (const r of runs.values()) if (r.sessionId === sessionId) return r;
  return null;
}
/** 返答の持ち場を空ける（その返答がまだ持ち場にいれば） */
function dropRun(r: Running): void {
  for (const [k, v] of runs) if (v === r) runs.delete(k);
}

/**
 * 返答している（画面に「返答中」と出す）。返答が済んでも、Claude が裏で動かした命令を待つ間や、
 * Windows で孫のプロセスが出力の口を掴んでいる間はプロセスが残るが、それは返答中とは見なさない
 */
function isBusy(r: Running | null): r is Running {
  // backlog: 入力を閉じたあとに来た発言（プロセスが終わったら次のプロセスで送る）。送るまでは返答中
  return !!r && (r.turnActive || r.inFlight.length > 0 || r.backlog.length > 0);
}

// 返答している間は、そのプロジェクトの Unity を閉じない（誰も画面を開いていなくても。unity/keep-alive.ts）
registerKeepAlive((projectKey) => isBusy(runs.get(projectKey) ?? null));

/** どこかの会話が返答している（アプリの更新・終了で止めてよいかの確かめ用） */
export function anyAssistantBusy(): boolean {
  for (const r of runs.values()) if (isBusy(r)) return true;
  return false;
}

/** 返答が済んで残っているだけのプロセスを止め、控えを書き切る（次の発言・別の会話のため） */
function supersede(r: Running): void {
  r.superseded = true;
  r.inputOpen = false;
  // ★片付けは close の側と同じものを使う。以前は持ち場を空けて控えを書くだけで、返答中の印（inProgress）が
  //   残り、backend を作り直したときに終わった会話の「続き」を頼んでいた（2026-11-15）
  r.release();
  try {
    r.child.kill("SIGTERM");
  } catch {
    // もう終わっている
  }
}

// --- 許可を聞く（MCP の approve → 画面 → 押された答え） --------------------------

/** ★どの返答の許可か。以前は全体で1つの一覧で、止めると別のプロジェクトの許可まで断り、
 *   どの会話にもほかの会話の許可が出ていた（2026-11-15） */
type PendingPermission = AssistantPermission & { input: unknown; allow?: boolean; run: Running | null };
const permissions = new Map<string, PendingPermission>();
let permissionSeq = 0;

/**
 * MCP の approve から呼ばれる。画面に出し、id を返す（答えは pollPermission で見る）。
 * sessionId は MCP が名乗る会話（無ければ、この要求のプロジェクトの返答）
 */
export function requestPermission(toolName: string, input: unknown, sessionId?: string): string {
  const id = `perm-${Date.now()}-${++permissionSeq}`;
  const run = sessionId ? runFor(sessionId) : currentRun();
  const p: PendingPermission = {
    id,
    toolName,
    input,
    summary: summarize(toolName, (input ?? {}) as Record<string, unknown>),
    run,
  };
  permissions.set(id, p);
  if (!run || run.superseded) {
    p.allow = false; // 返答中でなければ誰も押せない
  } else if (editsAllowed(run.mode) && REVERSIBLE_EDIT_TOOLS.includes(toolName)) {
    // ★返答の途中で「手動」から Auto・「編集を許可」に変えた。起動したときの --allowedTools には無いので
    //   ここに来る。今のモードで決める（2026-11-15）
    p.allow = true;
  } else {
    run.emit({ type: "permission", permission: { id, summary: p.summary, toolName } });
    const where = run.openProject?.name ?? "";
    notify("permission", (lang) => ({
      title: lang === "en" ? "AI is waiting for your permission" : "AI が許可を待っています",
      // ★Bash などはコマンドの頭しか入らず、何の許可か読めなかった（2026-11-20）。Claude が添えた説明があればそれを出す
      body: clip(`${where ? `${where}: ` : ""}${typeof (input as { description?: unknown } | null)?.description === "string" && (input as { description: string }).description
        ? `${toolName.replace(/^mcp__unibridge__/, "")}: ${(input as { description: string }).description}`
        : p.summary}`),
      url: run.openProject ? `/project/${encodeURIComponent(run.openProject.id)}` : "/",
      tag: `perm-${run.sessionId}`,
    }));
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
  // 控えは、許可を聞いた返答に残す（押した画面のプロジェクトの返答ではなく）
  p.run?.emit({ type: "permission_decided", id, allow });
  return true;
}

/** 返答が終わった・止めたときに、その返答の待っている許可を断る（ほかの返答のものは残す） */
function denyPermissionsOf(r: Running): void {
  for (const p of permissions.values()) if (p.run === r && p.allow === undefined) p.allow = false;
}

// --- 会話（セッション）の控え ------------------------------------------------------

export type AssistantSession = {
  id: string;
  agent?: "claude" | "codex" | "agy";
  agentModel?: string;
  /** 一覧に出す名前（最初の発言から作る） */
  title: string;
  /** 結び付けたプロジェクト（無ければプロジェクトの外の作業フォルダで動く） */
  projectId: string | null;
  /** Claude Code 側のセッション（--resume で続きを繋ぐ） */
  sessionId: string | null;
  messages: AssistantMessage[];
  /** 返答中に送って、まだ Claude が取り込んでいない発言 */
  queued?: { text: string; at: string }[];
  /**
   * 会話の大きさ（最後に Claude が読んだ量、トークン）。返答のたびと整理したあとに書く。
   * 整理した回数と最後の時刻も残す
   */
  context?: {
    tokens: number;
    at: string;
    compactions?: number;
    compactedAt?: string;
    /** 新しい Claude Code の会話の最初の問い合わせで読んだ量（会話の始めの大きさ） */
    base?: number;
    /** 最後に整理した直後の問い合わせで読んだ量 */
    afterCompact?: number;
    /** 新しい会話へ引き継いだ回数と最後の時刻 */
    handoffs?: number;
    handedOffAt?: string;
  };
  /**
   * 前の Claude Code の会話から引き継いだ要点（前のプロセスが書いたもの）。今の Claude Code の会話の
   * 決まりの文に足して渡す（--resume でも起動のたびに渡す）。次に引き継ぐまで残す
   */
  handoff?: { text: string; at: string };
  /** 返答している Claude のモデル（Claude Code の init が名乗る。入力欄の下に出す） */
  model?: string;
  /** 本人が選んだモデル（opus・fable・sonnet・haiku。無ければ Claude Code の既定）と考える深さ（Effort） */
  choice?: AssistantChoice;
  /**
   * 返答の途中（プロセスが終わったら消す）。backend が落ちる・作り直されると Claude Code も道連れで止まり、
   * これが残る。次に backend が起きたときに、続きを頼む（resumeInterruptedRuns）
   */
  inProgress?: { mode: AssistantMode; openProject: OpenProject; at: string };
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
          title: shortTitle(first?.text ?? projectId),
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
      running: isBusy(runFor(s.id)),
      messageCount: s.messages.length,
    });
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * 「返答が終わった」を知らせるのは、本人の返事を待つ（選択肢を出した）ときか、長くかかった仕事が終わったときだけ。
 * ★返答のたびに知らせていて、一挙手一投足のたびに通知が届いた（2026-11-20、本人の iPhone）
 */
const DONE_NOTIFY_AFTER_MS = 3 * 60_000;

export function createSession(projectId: string | null, agent: "claude" | "codex" | "agy" = "claude"): AssistantSession {
  const now = new Date().toISOString();
  const s: AssistantSession = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    agent,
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
  const running = runFor(id);
  if (running) {
    if (isBusy(running)) return false;
    supersede(running);
  }
  try {
    fs.rmSync(sessionPath(id));
    return true;
  } catch {
    return false;
  }
}

/** 画面が読みに来る形（返答中なら、待っている許可も） */
export function sessionView(id: string) {
  // 返答中は書き途中の控え（ファイルへは少し遅れて書く）
  const s = liveSessions.get(id) ?? loadSession(id);
  if (!s) return null;
  const run = runFor(id);
  const isRunning = isBusy(run);
  const waiting = isRunning
    ? [...permissions.values()]
        .filter((p) => p.run === run && p.allow === undefined)
        .map(({ id: pid, summary, toolName }) => ({ id: pid, summary, toolName }))
    : [];
  return {
    ...s,
    running: isRunning,
    // 引き継ぎも、画面では整理と同じく「返答中」にしない
    compacting: !!run?.compacting || !!run?.handingOff,
    handingOff: !!run?.handingOff,
    /** 自動で整理し始める大きさ（入力欄の下の輪がこれに対する割合を出す） */
    compactAt: COMPACT_AT,
    permissions: waiting,
    // 変わったかどうかの印。画面はこれを送り返し、同じなら中身を受け取らない
    etag: `${s.updatedAt}|${isRunning ? 1 : 0}|${run?.compacting ? 1 : 0}${run?.handingOff ? 1 : 0}|${waiting.map((p) => p.id).join(",")}`,
  };
}

/**
 * 会話で Claude が呼んだ道具と答えの記録（Claude Code が残す transcript から）。試験（assistant/evals）が採点に使う。
 * transcript は ~/.claude/projects/<作業フォルダ>/<sessionId>.jsonl。作業フォルダの名前の作り方に頼らず、sessionId で探す
 */
export function sessionTrace(id: string): {
  sessionId: string;
  toolCalls: { name: string; input: unknown; error?: boolean; result?: string }[];
  texts: string[];
} | null {
  const s = liveSessions.get(id) ?? loadSession(id);
  if (!s?.sessionId) return null;
  const root = path.join(os.homedir(), ".claude", "projects");
  let file: string | null = null;
  try {
    for (const d of fs.readdirSync(root)) {
      const f = path.join(root, d, `${s.sessionId}.jsonl`);
      if (fs.existsSync(f)) { file = f; break; }
    }
  } catch {
    return null;
  }
  if (!file) return null;
  const toolCalls: { name: string; input: unknown; error?: boolean; result?: string; id?: string }[] = [];
  const byId = new Map<string, (typeof toolCalls)[number]>();
  const texts: string[] = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let e: { type?: string; message?: { content?: unknown } };
    try { e = JSON.parse(line); } catch { continue; }
    const content = Array.isArray(e.message?.content) ? (e.message!.content as Record<string, unknown>[]) : [];
    for (const part of content) {
      if (e.type === "assistant" && part.type === "tool_use") {
        const call = { name: String(part.name), input: part.input, id: String(part.id) };
        toolCalls.push(call);
        byId.set(call.id, call);
      } else if (e.type === "assistant" && part.type === "text" && typeof part.text === "string") {
        texts.push(part.text);
      } else if (e.type === "user" && part.type === "tool_result") {
        const call = byId.get(String(part.tool_use_id));
        if (call) {
          call.error = part.is_error === true;
          const c = part.content;
          const t = typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => (x as { text?: string }).text ?? "").join("\n") : "";
          call.result = t.slice(0, 2000);
        }
      }
    }
  }
  return { sessionId: s.sessionId, toolCalls: toolCalls.map(({ id: _id, ...c }) => c), texts };
}

export function runningSessionId(): string | null {
  const running = currentRun();
  return isBusy(running) ? running.sessionId : null;
}

/**
 * 返答中の様子（右上の状態の一覧に出す）。返答の進み具合は分からないので、
 * いつから・道具を何回使ったか・いま何をしているか・許可を待っているかを返す
 */
export function assistantActivity(): {
  sessionId: string;
  title: string;
  startedAt: number | null;
  toolCount: number;
  current: string | null;
  /** 今動いている道具の名前（画面が読める言葉に置き換える） */
  currentTool: string | null;
  waitingPermission: boolean;
} | null {
  const running = currentRun();
  if (!running || !isBusy(running)) return null;
  const sid = running.sessionId;
  const session = liveSessions.get(sid) ?? loadSession(sid);
  if (!session) return { sessionId: sid, title: "", startedAt: null, toolCount: 0, current: null, currentTool: null, waitingPermission: false };
  const last = [...session.messages].reverse().find((m) => m.role === "assistant");
  const tools = (last?.tools ?? []).filter((x) => x.name !== "permission");
  const pendingPermission = (last?.tools ?? []).some((x) => x.name === "permission" && x.ok === undefined);
  const now = tools.length ? tools[tools.length - 1] : null;
  return {
    sessionId: sid,
    title: session.title ?? "",
    startedAt: last ? Date.parse(last.at) : null,
    toolCount: tools.length,
    // 結果の来ていない道具が今動いているもの。来ていれば考えている・書いている
    current: now && now.ok === undefined ? now.summary : null,
    currentTool: now && now.ok === undefined ? now.name : null,
    waitingPermission: pendingPermission,
  };
}

export function isAssistantRunning(): boolean {
  return isBusy(currentRun());
}

/**
 * 止める（Claude Code の Esc と同じ）。今の返答だけを止め、待っている発言があれば続けて取り込まれる。
 * 割り込みが効かない（入力を閉じたあと・数秒で終わらない）ときはプロセスごと止める。
 * sessionId を渡すと、その会話の返答を止める（ほかのプロジェクトのタブから始めた返答でも）
 */
export function cancelAssistant(sessionId?: string): boolean {
  const r = sessionId ? runFor(sessionId) : currentRun();
  if (!r) return false;
  if (!isBusy(r)) {
    supersede(r);
    return true;
  }
  denyPermissionsOf(r);
  if (r.interrupt) {
    r.interrupting = true;
    r.interrupt();
    setTimeout(() => { if (!r.superseded && r.interrupting) { r.killed = true; r.child.kill("SIGTERM"); } }, 8000).unref();
    return true;
  }
  if (!r.inputOpen) {
    r.killed = true;
    r.child.kill("SIGTERM");
    return true;
  }
  r.interrupting = true;
  r.write({ type: "control_request", request_id: `int-${Date.now()}`, request: { subtype: "interrupt" } });
  setTimeout(() => {
    if (!r.superseded && r.interrupting) {
      r.killed = true;
      r.child.kill("SIGTERM");
    }
  }, 8000);
  return true;
}

/**
 * 操作履歴に載り、History パネルから戻せるシーンの書き換え（history/store.ts の isRecorded に載る仕事を積む道具）。
 * ★画面の AssistantPanel.tsx の EDIT_TOOLS と同じ並びにすること（2026-11-15、食い違っていた）。
 *   duplicate_material（asset-op）と run_menu_item（menu-run）は履歴に載らないので入れない
 */
const REVERSIBLE_EDIT_TOOLS: readonly string[] = [
  "set_property", "set_values", "add_prefab", "delete_gameobject", "remove_component", "save_scene",
  "add_component", "edit_gameobjects", "edit_animator",
].map((n) => `mcp__unibridge__${n}`);

/** 戻せる書き換えを聞かずに通すモード */
const editsAllowed = (mode: AssistantMode): boolean => mode === "auto" || mode === "acceptEdits";

/** 道具の呼び出しを、画面に出す短い文にする */
function summarize(name: string, input: Record<string, unknown>): string {
  const short = name.replace(/^mcp__unibridge__/, "");
  const parts = ["path", "propertyPath", "value", "prefabPath", "parentPath", "menuPath", "type", "action", "controllerPath", "layer", "find", "pattern", "file_path", "command", "url", "query"]
    .filter((k) => input[k] !== undefined && input[k] !== "")
    .map((k) => String(input[k]));
  // まとめて頼んだ件数（paths・edits・values）
  for (const k of ["paths", "edits", "values"]) {
    const v = input[k];
    if (Array.isArray(v) && v.length) parts.push(`(${v.length})`);
  }
  return parts.length ? `${short}: ${parts.join(" / ")}` : short;
}

/** Claude Code に渡す環境。いまのセッションの印（CLAUDECODE など）は外す（入れ子と見なされる） */
function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if ((k === "CLAUDECODE" || k.startsWith("CLAUDE_CODE_") || k === "CLAUDE_PID" || k === "CLAUDE_EFFORT")) continue;
    env[k] = v;
  }
  // ★unibridge の道具は 60 あり、毎回 ToolSearch で説明を取り寄せてから呼んでいた（1つの会話で3〜6回の
  //   往復）ので全部を最初から渡していた（ENABLE_TOOL_SEARCH=false）。それで組み込みの道具まで全部が最初から入り、
  //   会話の始めが約 69k トークンになっていた（2026-11-20）。よく使う道具だけ unibridge-mcp.mjs の ALWAYS_LOAD で
  //   最初から渡し、ほかは ToolSearch で読む
  env.ENABLE_TOOL_SEARCH = "true";
  // Windows の Python は既定の文字コードが cp932 で、Claude が書いた UTF-8 のファイルを読めずに落ちていた
  env.PYTHONUTF8 = "1";
  // ★返答の途中でも、会話がこの大きさに近づいたら Claude Code が自分で整理する（既定は 1M 近くまで溜めた。
  //   1 日続けた会話は 1 回に 64 万トークン読んでいた。2026-11-18）。返答の合間の整理（COMPACT_AT）が先に効く
  env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(AUTO_COMPACT_WINDOW);
  env.PYTHONIOENCODING = "utf-8";
  return env;
}

/**
 * 発言を Claude Code に渡す。**返答を待たずに返る**（返答は backend の中で最後まで進み、
 * 控えに書き続ける。画面は sessionView を読みに来る）。
 * 同じ会話が返答中なら、その返答に流し込む（Claude Code が区切りで取り込む）。別の会話が返答中なら断る。
 * openProject は、いま unibridge で開いているプロジェクト（Unity の道具と取り込みはこれに対して動く）
 */
export function askAssistant(sessionId: string, message: string, mode: AssistantMode, openProject: OpenProject, choice?: AssistantChoice, agentModel?: string): void {
  if (agentModel !== undefined) {
    const s = liveSessions.get(sessionId) ?? loadSession(sessionId);
    if (s) { s.agentModel = agentModel || undefined; saveSession(s); }
  }
  // 選んだモデル・Effort は会話に覚える（起動するときに読む。区切りで起動し直すときも同じものを使う）
  if (choice) {
    const s = liveSessions.get(sessionId) ?? loadSession(sessionId);
    if (s && !sameChoice(s.choice, choice)) {
      s.choice = { ...(choice.model ? { model: choice.model } : {}), ...(choice.effort ? { effort: choice.effort } : {}) };
      saveSession(s);
    }
  }
  let running = runs.get(keyFor(openProject)) ?? null;
  // ★同じ会話を整理している最中なら止めずに足す（整理が済んでから Claude が取り込む）
  const compactingThis = !!(running?.compacting || running?.handingOff) && running.sessionId === sessionId;
  if (running && !compactingThis && !isBusy(running)) {
    supersede(running);
    running = null;
  }
  // 同じ会話がほかのプロジェクトのタブで返答中なら、そちらに足す
  running = running ?? runFor(sessionId);
  if (running) {
    if (running.sessionId !== sessionId) throw new Error("assistant_busy");
    queueMessage(running, message, mode);
    return;
  }
  // 止めたばかりのプロセスの控えがあれば、それを引き継ぐ（ファイルより新しい）
  const session = liveSessions.get(sessionId) ?? loadSession(sessionId);
  if (!session) throw new Error("no such session");
  startRun(session, message, mode, openProject);
}

/**
 * 会話の整理（2026-11-18、本人の頼み）。unibridge の会話は写真と道具の答えで大きくなりやすく、
 * Claude は問い合わせのたびに会話を全部読み直す（1 日続けた会話で 393 回・1 回 38〜64 万トークン）。
 * - 返答が済んで待っている発言が無いとき、会話が COMPACT_AT を超えていれば、同じプロセスに /compact を送る
 *   （本人が次を読んでいる間に済ませる。整理中に来た発言は、済んでから取り込まれる）
 * - 返答の途中で膨らんだときは Claude Code が AUTO_COMPACT_WINDOW で自分で整理する
 */
const COMPACT_AT = 150_000;
const AUTO_COMPACT_WINDOW = 200_000;
const COMPACT_COMMAND =
  "/compact unibridge で Unity のプロジェクト（主に VRChat のアバター）を一緒に作っている会話です。次を落とさずに残してください: " +
  "本人の目的と好み・決めたこと・断ったこと、今のアバターと衣装・マテリアル・シーンの状態（変えた値、作ったファイルのパス、当てたマテリアル、commit）、" +
  "本人に聞いて答えを待っていること、試して駄目だったことと理由、道具の癖で分かったこと。" +
  "写真や道具の答えの細かい中身は残さず、そこから分かった結論だけを書いてください。";

/**
 * 会話の自動の引き継ぎ（2026-11-20、本人の頼み）。区切り（返答が済み、待っている発言・許可・選択肢の返事が無い）で
 * 会話が COMPACT_AT を超えたとき、/compact の代わりに、前のプロセスに要点を書かせて Claude Code の会話を新しく始める
 * （画面の会話は一続きのまま）。
 * ★tofu の記録（11-18〜11-20 の整理 8 回）では、整理の直後に読む量は会話の始め（そのときは 65k）より 4〜16k 大きいだけで、
 *   ほとんどは要約（9〜17k 字）だった。新しい会話も始め＋要点なので、要点の大きさが同じなら得は無い。
 *   そこで、前の整理が始めより HANDOFF_WHEN_EXCESS 以上大きく残した会話だけ、次は短い要点（HANDOFF_MAX_CHARS）で引き継ぐ。
 *   UNIBRIDGE_ASSISTANT_HANDOFF=always / never で切り替えられる（確かめ用）
 */
const HANDOFF_WHEN_EXCESS = 10_000;
const HANDOFF_MAX_CHARS = 3000;
/** 始めの大きさを測る前の会話の、始めの見込み（道具の読み方を変えた後の試験の会話の平均、11-20） */
const FRESH_START_ESTIMATE = 40_000;
const HANDOFF_PROMPT =
  `この会話は長くなったので、ここで新しい会話に引き継ぎます。道具は使わずに、新しい会話の Claude が読む引き継ぎの要点だけを、${HANDOFF_MAX_CHARS} 字以内で書いてください（前置き・結びの挨拶は不要）。` +
  "unibridge で Unity のプロジェクト（主に VRChat のアバター）を一緒に作っている会話です。次を落とさずに: " +
  "本人の目的と好み・決めたこと・断ったこと、今のアバターと衣装・マテリアル・シーンの状態（変えた値、作ったファイルのパス、当てたマテリアル、commit）、" +
  "本人に聞いて答えを待っていること、試して駄目だったことと理由、道具の癖で分かったこと、本人の最後の頼みとそれにどこまで答えたか。" +
  "写真や道具の答えの細かい中身は書かず、そこから分かった結論だけを書いてください。";

function handoffMode(): "auto" | "always" | "never" {
  const v = process.env.UNIBRIDGE_ASSISTANT_HANDOFF;
  return v === "always" || v === "never" ? v : "auto";
}

/** 区切りで、/compact の代わりに新しい会話へ引き継ぐか */
function shouldHandOff(session: AssistantSession): boolean {
  const mode = handoffMode();
  if (mode !== "auto") return mode === "always";
  const c = session.context;
  if (!c?.afterCompact) return false;
  return c.afterCompact - (c.base ?? FRESH_START_ESTIMATE) >= HANDOFF_WHEN_EXCESS;
}

/**
 * 画像だけの発言から始まった会話の題。画面が訳す取り決めの形（api-errors.ts の CODED_TEXT。キーは `assistant.title_image`）。
 * 通知は backend が言語を選んで書くので、ここで直す（pushTitleText）
 */
const IMAGE_ONLY_TITLE = "ub:assistant.title_image{} (Image)";

function pushTitleText(title: string, lang: string): string {
  return title === IMAGE_ONLY_TITLE ? (lang === "en" ? "(Image)" : "（画像）") : title;
}

/** 最初の発言から作る題（40 字まで。切ったら「…」を付ける） */
function shortTitle(text: string): string {
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
}

/** 続きを頼む発言（画面にも、利用者の発言の場所にこのまま出る） */
export const RESUME_MESSAGE =
  "（unibridge が再起動したため、前の返答が途中で止まりました。止まったところから続けてください。済んだ作業はやり直さず、まず今のシーンの様子を確かめてください。そのあと、利用者の最後の頼みを読み直し、まだ答えていない部分があればそれに答えてください）";
/** これより前に止まった返答は続けない（古い頼みを急に動かさない） */
const RESUME_WITHIN_MS = 30 * 60_000;

/**
 * backend が起きたときに呼ぶ。返答の途中で止まった会話（inProgress が残っている）に、続きを頼む。
 * ★backend を作り直すと（tsx watch・反映）子の Claude Code も止まり、画面は空の返答のまま黙っていた。
 *   本人が「止まっていたら再開して」と送るまで 12 分止まっていた（2026-11-13、tofu）
 */
export function resumeInterruptedRuns(): number {
  let names: string[] = [];
  try {
    names = fs.readdirSync(sessionsDir()).filter((n) => n.endsWith(".json"));
  } catch {
    return 0;
  }
  const stopped: AssistantSession[] = [];
  for (const n of names) {
    const s = loadSession(n.replace(/\.json$/, ""));
    if (s?.inProgress) stopped.push(s);
  }
  // 新しいものから。同じプロジェクトでは1つだけ（返答はプロジェクトごとに1つ）
  stopped.sort((a, b) => b.inProgress!.at.localeCompare(a.inProgress!.at));
  let resumed = 0;
  for (const s of stopped) {
    const { mode, openProject, at } = s.inProgress!;
    delete s.inProgress;
    const last = s.messages[s.messages.length - 1];
    if (last?.role === "assistant" && !last.error) last.error = "interrupted";
    saveSession(s);
    if (Date.now() - Date.parse(at) > RESUME_WITHIN_MS) continue;
    try {
      // 返答はプロジェクトごと。頼まれたときの画面と同じプロジェクトとして動かす
      const pid = openProject?.id ?? s.projectId;
      if (pid) runInProject(pid, () => askAssistant(s.id, RESUME_MESSAGE, mode, openProject));
      else askAssistant(s.id, RESUME_MESSAGE, mode, openProject);
      resumed++;
      reportLog("system", `[Assistant] 途中で止まった返答の続きを頼みました: ${s.title}`, "info");
    } catch (e) {
      reportLog("system", `[Assistant] 止まった返答を続けられませんでした: ${s.title}: ${e instanceof Error ? e.message : String(e)}`, "warn");
    }
  }
  return resumed;
}

/** 返答中の会話に発言を足す。Claude が取り込むまでは「待っている発言」として出す */
function queueMessage(r: Running, message: string, mode: AssistantMode): void {
  const now = new Date().toISOString();
  // 控えはプロセスの側が持っている（書き途中）ので、そちらに足す
  const live = liveSessions.get(r.sessionId) ?? loadSession(r.sessionId);
  if (!live) throw new Error("no such session");
  (live.queued ??= []).push({ text: message, at: now });
  live.updatedAt = now;
  saveSession(live);
  // ★「Auto・編集を許可」と「手動・Plan」をまたいで変えたら、戻せる書き換えを聞かずに通す道具
  //   （起動したときの --allowedTools）が変わる。今のプロセスには流さず、返答の区切りで新しいプロセスを
  //   今のモードで起こしてそこで送る。以前は set_permission_mode だけを送り、Auto から「手動」に変えても
  //   書き換えが聞かれずに通っていた（2026-11-15）
  // ★モデル・Effort は起動したときの引数なので、変えたら区切りで起動し直す
  const wanted = live.choice;
  const choiceChanged = !sameChoice(wanted, r.choice);
  if (choiceChanged) reportLog("system", `[Assistant] モデル・Effort を変えたので、今の返答の区切りで起動し直します`, "info");
  const restart = editsAllowed(mode) !== editsAllowed(r.mode) || choiceChanged;
  if (mode !== r.mode) {
    const before = r.mode;
    r.mode = mode;
    if (!restart && r.inputOpen) {
      r.write({ type: "control_request", request_id: `mode-${Date.now()}`, request: { subtype: "set_permission_mode", mode } });
    }
    if (restart) reportLog("system", `[Assistant] モードを ${before} から ${mode} に変えたので、今の返答の区切りで起動し直します`, "info");
  }
  // ★引き継ぎ中に来た発言は今のプロセスに流さない（古い会話で答えてしまう）。引き継ぎが済んで閉じたら、新しい会話で送る
  if (!r.inputOpen || restart || r.backlog.length || r.handingOff) {
    r.backlog.push(message);
    // 待っている発言が取り込まれ済みで返答も終わっていれば、すぐ入力を閉じて起動し直す
    if (r.inputOpen && !r.turnActive && !r.inFlight.length && !r.handingOff) r.closeInput();
    return;
  }
  r.inFlight.push({ text: message, recorded: false });
  r.write({ type: "user", message: { role: "user", content: userContent(message) } });
}

/** 発言に付けた画像の印（画面が添付した絵。`[[unibridge-image:<id>]]`） */
const IMAGE_MARK = /\[\[unibridge-image:([a-z0-9]+)\]\]/g;

/**
 * Claude Code に渡す発言の中身。画像の印があれば、文と画像の部品に分ける（印は文から外す）。
 * ★返答中の発言の順番待ち・繋ぎ直しは文字列のまま扱うので、画像は印で文に付けて運ぶ
 */
function userContent(message: string): string | Record<string, unknown>[] {
  const ids = [...message.matchAll(IMAGE_MARK)].map((m) => m[1]);
  if (!ids.length) return message;
  const text = message.replace(IMAGE_MARK, "").trim();
  const blocks: Record<string, unknown>[] = [];
  for (const id of ids.slice(0, 8)) {
    for (const [ext, mime] of [["jpg", "image/jpeg"], ["png", "image/png"]] as const) {
      const file = path.join(config.configDir, "assistant", "images", `${id}.${ext}`);
      if (!fs.existsSync(file)) continue;
      blocks.push({ type: "image", source: { type: "base64", media_type: mime, data: fs.readFileSync(file).toString("base64") } });
      break;
    }
  }
  blocks.push({ type: "text", text: text || "（画像を添付しました）" });
  return blocks;
}

function otherContent(message: string): { text: string; images: { mime: string; data: string }[] } {
  const ids = [...message.matchAll(IMAGE_MARK)].map((m) => m[1]);
  if (ids.length > 8) throw new Error("Too many attached images");
  const images = ids.map((id) => {
    for (const [ext, mime] of [["jpg", "image/jpeg"], ["png", "image/png"]] as const) {
      const file = path.join(config.configDir, "assistant", "images", `${id}.${ext}`);
      if (fs.existsSync(file)) return { mime, data: fs.readFileSync(file).toString("base64") };
    }
    throw new Error("Attached image is unavailable");
  });
  return { text: message.replace(IMAGE_MARK, "").trim() || "Please describe the attached image.", images };
}

function newReplyId(): string {
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** いま返答中の（このプロジェクトの）返答の印。道具が頼んだ仕事に付ける */
export function currentAssistantReplyId(): string | null {
  const r = currentRun();
  if (!r || !isBusy(r)) return null;
  const live = liveSessions.get(r.sessionId);
  const last = live?.messages[live.messages.length - 1];
  return last?.role === "assistant" && last.id ? last.id : null;
}

/** 返答中の会話の控え（プロセスが書き続けているもの。読み直すと古い中身で上書きしてしまう） */
const liveSessions = new Map<string, AssistantSession>();

/** Codex and agy run one turn per process; queued messages start a new process on the same session. */
function startOtherRun(session: AssistantSession, message: string, mode: AssistantMode, openProject: OpenProject): void {
  const now = new Date().toISOString();
  if (!session.title) session.title = shortTitle(message.replace(IMAGE_MARK, "").replace(/\s+/g, " ").trim()) || IMAGE_ONLY_TITLE;
  session.messages.push({ role: "user", text: message, at: now });
  const reply: AssistantMessage = { id: newReplyId(), role: "assistant", text: "", tools: [], at: now };
  session.messages.push(reply);
  session.inProgress = { mode, openProject, at: now };
  session.updatedAt = now;
  saveSession(session);
  liveSessions.set(session.id, session);
  const bound = session.projectId ? path.join(config.projectsRoot, session.projectId) : null;
  const cwd = bound && fs.existsSync(bound) ? bound : workspaceDir();
  const env = {
    UNIBRIDGE_URL: `http://localhost:${config.port}`,
    UNIBRIDGE_PERMISSION_UI: "1", UNIBRIDGE_ALWAYS_LOAD: "1", UNIBRIDGE_GUARD_TOOLS: "1",
    UNIBRIDGE_SESSION: session.id,
    ...(openProject ? { UNIBRIDGE_PROJECT: openProject.id } : { UNIBRIDGE_NO_PROJECT: "1" }),
  };
  let finish!: (error?: string) => void;
  const finished = new Promise<void>((resolve) => {
    finish = (error) => {
      if (r.superseded) return;
      r.superseded = true;
      r.turnActive = false;
      if (r.killed || r.interrupting) reply.error = "cancelled";
      else if (error) reply.error = error;
      reply.text = reply.text.trim();
      const queued = [...r.backlog];
      delete session.queued;
      session.updatedAt = new Date().toISOString();
      r.release();
      driver.close();
      if (queued.length && !r.killed) startRun(session, queued.join("\n\n"), r.mode, r.openProject);
      resolve();
    };
  });
  const onEvent = (event: import("./agent-events.js").AgentEvent) => {
    if (r.superseded) return;
    if (event.type === "text") { reply.text += event.text; session.updatedAt = new Date().toISOString(); saveSession(session); }
    if (event.type === "tool") { reply.tools!.push({ id: event.id, name: event.name, summary: summarize(event.name, event.input) }); session.updatedAt = new Date().toISOString(); saveSession(session); }
    if (event.type === "tool_result") { const tool = reply.tools!.find((x) => x.id === event.id); if (tool) tool.ok = event.ok; session.updatedAt = new Date().toISOString(); saveSession(session); }
    if (event.type === "done") finish(event.error);
  };
  const onPermission = async (request: import("./agy-driver.js").AcpPermission): Promise<string | null> => {
    const title = request.toolCall.title;
    const raw = request.toolCall.rawInput;
    if (typeof title !== "string" || !title || raw === undefined) return null;
    const detail = `${title}: ${JSON.stringify(raw)}`;
    if (detail.length > 2000) return null;
    const id = requestPermission("agy", { command: detail }, session.id);
    while (!r.superseded) {
      const result = pollPermission(id);
      if (result.decided) return request.options.find((o) => o.kind === (result.allow ? "allow_once" : "reject_once"))?.optionId ?? null;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return null;
  };
  const driver = session.agent === "codex" ? new CodexDriver(onEvent, { guardedMcp: true }) : new AgyDriver(onEvent, { onPermission });
  const r: Running = {
    sessionId: session.id, child: driver.process, killed: false, interrupting: false, inputOpen: false,
    inFlight: [], backlog: [], mode, openProject, turnActive: true, superseded: false, compacting: false, handingOff: false,
    write: () => {}, closeInput: () => {},
    interrupt: () => { if (driver instanceof CodexDriver) void driver.interrupt().catch(() => {}); else driver.cancel(); },
    emit: (event) => {
      if (event.type === "permission") reply.tools!.push({ id: event.permission.id, name: "permission", summary: event.permission.summary });
      if (event.type === "permission_decided") { const p = reply.tools!.find((x) => x.id === event.id); if (p) p.ok = event.allow; }
      session.updatedAt = new Date().toISOString(); saveSession(session);
    },
    release: () => { dropRun(r); denyPermissionsOf(r); delete session.inProgress; liveSessions.delete(session.id); saveSession(session); },
  };
  runs.set(keyFor(openProject), r);
  driver.process.once("close", () => { if (!r.superseded) finish(r.killed ? "cancelled" : `${session.agent} exited`); });
  driver.process.once("exit", () => { setTimeout(() => { if (!r.superseded) finish(r.killed ? "cancelled" : `${session.agent} exited`); }, 1000).unref(); });
  void (async () => {
    try {
      const previous = session.sessionId;
      const model = session.agentModel;
      const content = otherContent(message);
      const id = driver instanceof CodexDriver
        ? await driver.start(cwd, previous ?? undefined, { mcp_servers: { unibridge: { command: process.execPath, args: [MCP_SCRIPT], env } } })
        : await driver.start(cwd, [{ name: "unibridge", command: process.execPath, args: [MCP_SCRIPT], env: Object.entries(env).map(([name, value]) => ({ name, value })) }], previous ?? undefined, model, ({ manual: "default", acceptEdits: "accept-edits", auto: "auto", plan: "plan" })[mode]);
      if (r.superseded) return;
      session.sessionId = id;
      saveSession(session);
      if (r.interrupting) { finish("cancelled"); return; }
      const context = openProject ? `Open project: ${openProject.name}` : "No Unity project is open.";
      const guide = SYSTEM_PROMPT.replace("「Claude」パネル", "「AI」パネル").replace("Skill の道具でその skill を読んでください", "get_guide の topic にその名前を渡して手順を読んでください");
      const prompt = previous ? content.text : `${guide}\n\n${context}\n\n${content.text}`;
      if (driver instanceof CodexDriver) await driver.sendMessage(prompt, content.images, model);
      else await driver.sendMessage(prompt, content.images);
      await finished;
    } catch (error) { finish(error instanceof Error ? error.message : String(error)); }
  })();
}

function startRun(session: AssistantSession, message: string, mode: AssistantMode, openProject: OpenProject): void {
  if (session.agent && session.agent !== "claude") return startOtherRun(session, message, mode, openProject);
  // この返答の持ち場（プロジェクトごと。プロジェクトの無い会話は決まった持ち場）
  const key = keyFor(openProject);
  const now = new Date().toISOString();
  // ★40 字で切ったところに「…」が無く、題が途中で終わって見えた（2026-11-18 の点検）
  if (!session.title) session.title = shortTitle(message.replace(IMAGE_MARK, "").replace(/\s+/g, " ").trim()) || IMAGE_ONLY_TITLE;
  session.messages.push({ role: "user", text: message, at: now, ...(message === RESUME_MESSAGE ? { kind: "resume" as const } : {}) });
  let reply: AssistantMessage = { id: newReplyId(), role: "assistant", text: "", tools: [], at: now };
  session.messages.push(reply);
  session.updatedAt = now;
  session.inProgress = { mode, openProject, at: now };
  saveSession(session);
  liveSessions.set(session.id, session);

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
        // 道具は、この会話を始めた画面のプロジェクトを名乗って backend を呼ぶ（別のタブで別の
        // プロジェクトを開いていても、そちらの Unity を触らない）
        env: {
          UNIBRIDGE_URL: `http://localhost:${config.port}`,
          UNIBRIDGE_PERMISSION_UI: "1",
          // よく使う道具の説明を最初から読ませる（パネルの外では読ませず、get_guide で使い方を読む）
          UNIBRIDGE_ALWAYS_LOAD: "1",
          // 許可を聞くときに、どの会話の返答かを名乗る
          UNIBRIDGE_SESSION: session.id,
          // ★プロジェクトの無い会話では Unity の道具を断らせる。名乗らないと backend は最後に選ばれた
          //   プロジェクトとして受け、「Unity の道具は使えません」と言っておきながら別のプロジェクトを触れた（2026-11-15）
          ...(openProject ? { UNIBRIDGE_PROJECT: openProject.id } : { UNIBRIDGE_NO_PROJECT: "1" }),
        },
      },
    },
  };
  const boundPath = session.projectId ? path.join(config.projectsRoot, session.projectId) : null;
  const cwd = boundPath && fs.existsSync(boundPath) ? boundPath : workspaceDir();
  const context = openProject
    ? `いま unibridge で開いているプロジェクト: ${openProject.name}（Unity の道具と取り込みはこのプロジェクトに対して動きます）。`
    : "いま unibridge で開いているプロジェクトはありません（Unity の道具と取り込みは使えません。プロジェクトを開いてもらってください）。";
  // 前の会話からの引き継ぎ（新しい Claude Code の会話の間は、起動のたびに渡す）
  const handoffNote = session.handoff
    ? `\n\n# 前の会話からの引き継ぎ\nこの会話は、画面では一続きのまま、長くなったので途中で新しい会話に引き継いだものです。前の会話の Claude が書いた要点（${session.handoff.at}）:\n${session.handoff.text}`
    : "";
  const args = [
    "-p",
    // 発言は標準入力に1行ずつ流す（返答中の発言も同じ口から送る）
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    // 取り込んだ発言を返してもらう（待っている発言が、いつ取り込まれたかを知るため）
    "--replay-user-messages",
    "--verbose",
    "--include-partial-messages",
    "--setting-sources", "project",
    "--mcp-config", JSON.stringify(mcpConfig),
    "--strict-mcp-config",
    "--permission-mode", mode,
    // 許可が要る場面は画面で聞く（approve 自身は聞かない）
    "--permission-prompt-tool", "mcp__unibridge__approve",
    // 読むだけの道具は、Claude Code でファイルを読むのと同じく聞かない
    "--plugin-dir", PLUGIN_DIR,
    // 組み込みの道具は、パネルの会話が使っている物だけ（tofu の記録 67 本、2026-11-20）。ほかは説明だけで文脈を食う
    "--tools", PANEL_BUILTIN_TOOLS,
    "--allowedTools",
    "Read", "Glob", "Grep",
    // 作業ごとの手順（プラグインの skill）を読むのは聞かない
    "Skill",
    "mcp__unibridge__get_status", "mcp__unibridge__list_scenes", "mcp__unibridge__list_prefabs",
    "mcp__unibridge__get_hierarchy", "mcp__unibridge__get_inspector", "mcp__unibridge__list_menu_items",
    "mcp__unibridge__list_history", "mcp__unibridge__scene_screenshot", "mcp__unibridge__preview_clips",
    "mcp__unibridge__get_clip_values", "mcp__unibridge__read_values", "mcp__unibridge__check_clipping", "mcp__unibridge__measure_fit", "mcp__unibridge__audit_avatar",
    "mcp__unibridge__preview_textures", "mcp__unibridge__unity_log", "mcp__unibridge__check_mobile",
    "mcp__unibridge__read_animator",
    "mcp__unibridge__list_projects", "mcp__unibridge__browse_project", "mcp__unibridge__read_project_file",
    "mcp__unibridge__list_packages", "mcp__unibridge__search_packages",
    // 入れるのは新しいプロジェクトでまず要る作業なので聞かない（外す・更新は聞く）
    "mcp__unibridge__install_packages",
    "mcp__unibridge__browser_read", "mcp__unibridge__browser_screenshot", "mcp__unibridge__list_downloads",
    // BOOTH は読むだけ（検索・品の情報）。ログインや購入履歴は使わない
    "mcp__unibridge__booth_search", "mcp__unibridge__booth_item",
    // X は読むだけ
    "mcp__unibridge__x_search", "mcp__unibridge__x_post",
    // アップロードは画面の確認ダイアログで本人が同意する。その前に「許可／拒否」を重ねて聞かない
    "mcp__unibridge__upload_avatar", "mcp__unibridge__upload_status",
    // ★Auto と「編集を許可」では、操作履歴から戻せるシーンの書き換えも聞かない。Auto は許可の一覧に無い道具を
    //   呼ぶたびに Claude Code が別に安全の判定を走らせ、会話が長いと1回 5〜6 秒かかっていた（2026-11-13、
    //   tofu の salt-avatar の会話で、Unity では 0.2 秒の値の書き換えが 1 回 7.5 秒。判定を外すと 3ms）。
    //   「手動」では従来どおり画面で聞く
    ...(editsAllowed(mode) ? REVERSIBLE_EDIT_TOOLS : []),
    "--append-system-prompt", `${SYSTEM_PROMPT}\n${context}${handoffNote}`,
  ];
  args.push("--model", session.choice?.model ?? DEFAULT_ASSISTANT_MODEL);
  if (session.choice?.effort) args.push("--effort", session.choice.effort);
  if (session.sessionId) args.push("--resume", session.sessionId);

  const bin = process.env.CLAUDE_BIN || "claude";
  const child = spawn(bin, args, { cwd, env: childEnv(), stdio: ["pipe", "pipe", "pipe"] });
  let released = false;
  const r: Running = {
    sessionId: session.id,
    child,
    killed: false,
    interrupting: false,
    inputOpen: true,
    inFlight: [{ text: message, recorded: true }],
    backlog: [],
    mode,
    openProject,
    turnActive: true,
    superseded: false,
    compacting: false,
    handingOff: false,
    choice: session.choice ? { ...session.choice } : undefined,
    write: (obj) => {
      if (r.inputOpen && child.stdin?.writable) child.stdin.write(`${JSON.stringify(obj)}\n`);
    },
    emit: (e) => {
      // 控えにも残す（開き直したときに、何を許した・断ったかが分かるように）
      if (e.type === "permission") reply.tools!.push({ id: e.permission.id, name: "permission", summary: e.permission.summary });
      if (e.type === "permission_decided") {
        const call = reply.tools!.find((x) => x.id === e.id);
        if (call) call.ok = e.allow;
      }
      touch();
    },
    release: () => {
      if (released) return;
      released = true;
      dropRun(r);
      denyPermissionsOf(r);
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = null;
      delete session.inProgress;
      if (liveSessions.get(session.id) === session) liveSessions.delete(session.id);
      saveSession(session);
    },
    closeInput: () => {
      if (!r.inputOpen) return;
      r.inputOpen = false;
      child.stdin?.end();
    },
  };
  runs.set(key, r);
  child.stdin?.on("error", () => {
    r.inputOpen = false;
  });
  // 発言は JSON の中に入れて渡す（引数だと「-」で始まる文が引数として読まれる）
  r.write({ type: "user", message: { role: "user", content: userContent(message) } });

  const closeInput = r.closeInput;

  let stderr = "";
  child.stderr?.on("data", (d: Buffer) => {
    stderr += d.toString();
    if (stderr.length > 8000) stderr = stderr.slice(-8000);
  });

  let buf = "";
  /** 今の返答の結果（result）がまだ来ていない */
  let turnOpen = true;
  const toolsById = new Map<string, AssistantToolCall>();
  /** この問い合わせが新しい Claude Code の会話の最初か（始めの大きさを測る）・整理の直後か */
  let measureBase = !session.sessionId;
  let measureAfterCompact = false;
  /** 今の返答の本文のうち、最後の道具より後に書かれた部分の始まり（そこから先が次の道具の前置きか、結びの答え） */
  let segStart = reply.text.length;

  /** 返答が終わった・止まったことをブラウザへ知らせる（設定で選んだ端末だけ。push/web-push.ts） */
  const notifyReply = (event: "assistant_done" | "assistant_error", text: string) => {
    if (event === "assistant_done") {
      const askedUser = /```unibridge-choices/.test(text);
      const took = Date.now() - Date.parse(reply.at);
      if (!askedUser && !(took >= DONE_NOTIFY_AFTER_MS)) return;
    }
    const where = r.openProject?.name ?? "";
    notify(event, (lang) => ({
      title:
        event === "assistant_done"
          ? lang === "en" ? `Claude finished${where ? ` (${where})` : ""}` : `Claude の返答が終わりました${where ? `（${where}）` : ""}`
          : lang === "en" ? `Claude stopped${where ? ` (${where})` : ""}` : `Claude が止まりました${where ? `（${where}）` : ""}`,
      body: clip(text || pushTitleText(session.title ?? "", lang)),
      url: r.openProject ? `/project/${encodeURIComponent(r.openProject.id)}` : "/",
      tag: `reply-${session.id}`,
    }));
  };

  /** 返答を1つ終える（結果が来た・割り込んだ・プロセスが終わった） */
  const finishReply = (error?: string) => {
    if (error && !reply.error) {
      reply.error = error;
      reportLog("system", `[Assistant] ${error}`, error === "cancelled" ? "info" : "error");
    }
    reply.text = reply.text.trim();
  };

  const userText = (content: unknown): string | null => {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      const blocks = content as { type?: string; text?: string }[];
      if (blocks.some((b) => b.type === "tool_result")) return null;
      const texts = blocks.filter((b) => b.type === "text" && typeof b.text === "string").map((b) => b.text!);
      return texts.length ? texts.join("\n") : null;
    }
    return null;
  };

  /** Claude が発言を取り込んだ。控えていない（返答中に送った）ものなら、ここから新しい返答にする */
  const onReplay = (text: string) => {
    const idx = r.inFlight.findIndex((x) => x.text === text);
    const entry = idx >= 0 ? r.inFlight.splice(idx, 1)[0] : r.inFlight.shift();
    if (!entry || entry.recorded) return;
    const q = session.queued ?? [];
    const qi = q.findIndex((x) => x.text === entry.text);
    if (qi >= 0) q.splice(qi, 1);
    if (!q.length) delete session.queued;
    finishReply();
    // 何も書かないうちに取り込んだときは、空の返答を残さない
    if (!reply.text && !reply.tools?.length && !reply.error) session.messages.pop();
    const at = new Date().toISOString();
    session.messages.push({ role: "user", text: entry.text, at });
    reply = { id: newReplyId(), role: "assistant", text: "", tools: [], at };
    session.messages.push(reply);
    segStart = 0;
    turnOpen = true;
    r.turnActive = true;
    touch();
  };

  const handleLine = (line: string) => {
    // 次のプロセスに譲ったあとに届いた行は、もう控えに書かない
    if (r.superseded) return;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (ev.type === "rate_limit_event") {
      const info = ev.rate_limit_info as { rateLimitType?: string; utilization?: number; resetsAt?: number; status?: string } | undefined;
      if (info?.rateLimitType) {
        usageLimits.set(info.rateLimitType, {
          type: info.rateLimitType,
          utilization: typeof info.utilization === "number" ? info.utilization : null,
          resetsAt: typeof info.resetsAt === "number" ? info.resetsAt : null,
          status: String(info.status ?? ""),
          at: new Date().toISOString(),
        });
      }
      return;
    }
    if (ev.type === "system" && ev.subtype === "compact_boundary") {
      // 整理した（返答の合間に頼んだものも、Claude Code が自分で始めたものも）
      const now = new Date().toISOString();
      const prev = session.context;
      // ★post_tokens は決まりの文と道具の説明（6 万ほど）を数えないので、そのまま出すと小さすぎる（2k と出た）。
      //   次の問い合わせで読んだ量が分かるまで 0（見出しに出さない）にする
      session.context = {
        ...prev,
        tokens: 0,
        at: now,
        compactions: (prev?.compactions ?? 0) + 1,
        compactedAt: now,
      };
      measureAfterCompact = true;
      touch();
      return;
    }
    if (ev.type === "system" && ev.subtype === "init" && typeof ev.session_id === "string") {
      session.sessionId = ev.session_id;
      if (typeof ev.model === "string") session.model = ev.model;
      // ★整理のあとにも init が来る。返答の始まりと見なすと、整理が済んで閉じたときに前の返答を
      //   「claude exited with 0」の失敗にしていた（2026-11-18）
      if (r.compacting) {
        touch();
        return;
      }
      turnOpen = true;
      r.turnActive = true;
      touch();
      return;
    }
    // 引き継ぎの要点を書いている間は、本文・道具・大きさを控えに書かない（結果だけ受け取る）
    if (r.handingOff && (ev.type === "stream_event" || ev.type === "assistant" || ev.type === "user")) return;
    if (ev.type === "stream_event") {
      const inner = ev.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
      if (inner?.type === "content_block_delta" && inner.delta?.type === "text_delta" && inner.delta.text) {
        reply.text += inner.delta.text;
        touch();
      }
      return;
    }
    if (ev.type === "assistant") {
      // 会話の大きさ（この問い合わせで Claude が読んだ量）
      const usage = (ev.message as { usage?: Record<string, number> } | undefined)?.usage;
      if (usage) {
        const tokens = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
        if (tokens > 0) {
          session.context = { ...session.context, tokens, at: new Date().toISOString() };
          if (measureBase) session.context.base = tokens;
          if (measureAfterCompact) session.context.afterCompact = tokens;
          measureBase = false;
          measureAfterCompact = false;
        }
      }
      const content = (ev.message as { content?: unknown[] } | undefined)?.content ?? [];
      let first = true;
      for (const block of content as { type: string; id?: string; name?: string; input?: Record<string, unknown> }[]) {
        if (block.type === "tool_use" && block.id && block.name) {
          const call: AssistantToolCall = { id: block.id, name: block.name, summary: summarize(block.name, block.input ?? {}) };
          // ★道具の前に書いた一言は、本文ではなくその道具の行に付ける（Claude Code と同じく、何をしているかを
          //   作業の履歴の中で一言で見せる。本文に混ぜると、結びの答えの前に独り言が並ぶ）
          if (first) {
            const note = reply.text.slice(segStart).trim();
            if (note) {
              call.note = note.slice(0, 400);
              reply.text = reply.text.slice(0, segStart);
            }
            first = false;
          }
          toolsById.set(block.id, call);
          reply.tools!.push(call);
        }
      }
      if (!first) {
        // 段落の切れ目（道具を呼んだあとに続きを書く）を見やすくする
        if (reply.text && !reply.text.endsWith("\n")) reply.text += "\n\n";
        segStart = reply.text.length;
      }
      touch();
      return;
    }
    if (ev.type === "user") {
      const content = (ev.message as { content?: unknown } | undefined)?.content;
      if (ev.isReplay) {
        const text = userText(content);
        // 整理の結び（「Compacted」）は本人の発言ではない
        if (text !== null && /^\s*<local-command-stdout>/.test(text)) return;
        if (text !== null) onReplay(text);
        return;
      }
      for (const block of (Array.isArray(content) ? content : []) as { type: string; tool_use_id?: string; is_error?: boolean }[]) {
        if (block.type === "tool_result" && block.tool_use_id) {
          const call = toolsById.get(block.tool_use_id);
          if (call) call.ok = !block.is_error;
        }
      }
      touch();
      return;
    }
    if (ev.type === "result" && r.handingOff) {
      // 要点が届いた。Claude Code の会話を替える（次のプロセスは --resume を付けずに起こし、要点を渡す）
      r.handingOff = false;
      const text = typeof ev.result === "string" ? ev.result.trim() : "";
      if (ev.is_error || !text) {
        reportLog("system", `[Assistant] 新しい会話へ引き継げませんでした（今の会話のまま続けます）: ${String(ev.result ?? ev.subtype ?? "")}`, "warn");
      } else {
        const now = new Date().toISOString();
        const prev = session.context;
        session.handoff = { text: text.slice(0, HANDOFF_MAX_CHARS * 2), at: now };
        session.sessionId = null;
        session.context = { tokens: 0, at: now, compactions: prev?.compactions, handoffs: (prev?.handoffs ?? 0) + 1, handedOffAt: now };
        reportLog("system", `[Assistant] 新しい会話へ引き継ぎました（要点 ${text.length} 字）: ${session.title}`, "info");
      }
      closeInput();
      touch();
      return;
    }
    if (ev.type === "result" && r.compacting) {
      // 整理が済んだ（返答ではないので、前の返答の結びには触らない）
      r.compacting = false;
      if (ev.is_error) reportLog("system", `[Assistant] 会話を整理できませんでした: ${String(ev.result ?? ev.subtype ?? "")}`, "warn");
      if (!r.inFlight.length) closeInput();
      touch();
      return;
    }
    if (ev.type === "result") {
      turnOpen = false;
      r.turnActive = false;
      if (typeof ev.session_id === "string") session.sessionId = ev.session_id;
      if (r.interrupting) {
        r.interrupting = false;
        finishReply("cancelled");
      } else if (ev.is_error) {
        finishReply(typeof ev.result === "string" ? ev.result : String(ev.subtype ?? "error"));
        notifyReply("assistant_error", reply.error ?? "");
      } else {
        finishReply();
        // 続けて送られた発言が無いときだけ（まだ続けて返答する間は知らせない）
        if (!r.inFlight.length) notifyReply("assistant_done", reply.text);
      }
      // 待っている発言が無ければ入力を閉じる（プロセスが終わる）。あれば Claude が続けて取り込む。
      // 会話が大きくなっていれば、閉じる前に整理を頼む（本人が読んでいる間に済む）
      if (!r.inFlight.length) {
        if (!r.killed && !ev.is_error && r.inputOpen && (session.context?.tokens ?? 0) >= COMPACT_AT && shouldHandOff(session)) {
          r.handingOff = true;
          reportLog("system", `[Assistant] 会話が ${Math.round((session.context?.tokens ?? 0) / 1000)}k トークンになったので新しい会話へ引き継ぎます: ${session.title}`, "info");
          r.write({ type: "user", message: { role: "user", content: HANDOFF_PROMPT } });
        } else if (!r.killed && !ev.is_error && r.inputOpen && (session.context?.tokens ?? 0) >= COMPACT_AT) {
          r.compacting = true;
          reportLog("system", `[Assistant] 会話が ${Math.round((session.context?.tokens ?? 0) / 1000)}k トークンになったので整理します: ${session.title}`, "info");
          r.write({ type: "user", message: { role: "user", content: COMPACT_COMMAND } });
        } else {
          closeInput();
        }
      }
      touch();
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
      // ★Windows では、Claude が動かした命令（孫）が出力の口を掴んでいると close が来ない。
      //   終わったら、残りの出力を少し待ってから片付ける
      child.on("exit", (c, signal) => setTimeout(() => resolve(signal ? -2 : c), 1000));
    });
    if (r.superseded) return; // 片付けは止めた側で済んでいる
    if (buf.trim()) handleLine(buf.trim());
    r.inputOpen = false;
    r.turnActive = false;
    r.superseded = true; // 二度片付けない（close と exit の両方が来る）

    // 結果が来ないまま終わった返答
    if (turnOpen) {
      // 止めたときは、claude がシグナルを受けて自分で終わる（143 で返る）こともある
      if (code === -2 || r.killed || r.interrupting) finishReply("cancelled");
      else {
        finishReply(stderr.trim().split("\n").slice(-3).join(" ") || `claude exited with ${code}`);
        notifyReply("assistant_error", reply.error ?? "");
      }
    } else if (code !== 0 && !r.killed && !reply.error) {
      reportLog("system", `[Assistant] claude exited with ${code}`, "error");
    }
    // 取り込まれないまま残った発言（入力を閉じたあとに来た・プロセスが先に終わった）は、次のプロセスで送る
    const leftover = [...r.inFlight.filter((x) => !x.recorded).map((x) => x.text), ...r.backlog];
    // ★止めたときは、待っていた発言を送らない（入れ直してもらう）
    if (leftover.length && r.killed) {
      session.messages.push({ role: "user", text: leftover.join("\n\n"), at: new Date().toISOString() });
      session.messages.push({ role: "assistant", text: "", error: "cancelled", at: new Date().toISOString() });
    }
    delete session.queued;
    session.updatedAt = new Date().toISOString();
    r.release();
    if (leftover.length && !r.killed) startRun(session, leftover.join("\n\n"), r.mode, r.openProject);
  })();
}
