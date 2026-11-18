// ---------------------------------------------------------------------------
// 処理の回数と時間を測る（要求・仕事ごとに、ファイルの読み書き・子プロセス・Unity の常駐への呼び出し・
// Redis・外への HTTP を数える）。
//
// ★「各操作で何を何回読み、何を何回走らせ、どれだけかかっているか」を測って無駄を探すため
//   （2026-11-15、本人の要望）。プロジェクトを選ぶたびに git を 50 回起こしていたのは、測らないと
//   気づけなかった。
//
// 既定では止まっている（包みは起動のときに入れるが、止まっている間は元の関数をそのまま呼ぶだけ。
// 起動のときに入れるのは、promisify(execFile) のように読み込みの時点で関数を控えるものも数えるため）。`UNIBRIDGE_PERF=1` で起動するか、
// `POST /api/perf { "enabled": true }` で始める。結果は `GET /api/perf`（直近の要求・仕事ごとの内訳と、
// 種類ごとの合計）。数えるのはこのプロセスの中だけ（Unity の中の時間は、常駐への呼び出しの時間として出る）
// ---------------------------------------------------------------------------

import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";
import path from "node:path";

export type PerfCategory = "fs" | "proc" | "unity" | "redis" | "http";

type Counter = { n: number; ms: number };

export type PerfSpan = {
  id: number;
  kind: "req" | "job" | "bg";
  name: string;
  project: string | null;
  start: number;
  ms: number;
  status?: number;
  counts: Partial<Record<PerfCategory, Counter>>;
  /** 中身（何を・何回・何 ms）。同じものはまとめる */
  detail: Record<string, Counter>;
};

const storage = new AsyncLocalStorage<PerfSpan>();
let enabled = false;
let installed = false;
let seq = 0;
const finished: PerfSpan[] = [];
const MAX_SPANS = 5000;
/** どの要求・仕事にも入らない処理（見張り・タイマー） */
let background: PerfSpan = newSpan("bg", "background", null);

function newSpan(kind: PerfSpan["kind"], name: string, project: string | null): PerfSpan {
  return { id: ++seq, kind, name, project, start: Date.now(), ms: 0, counts: {}, detail: {} };
}

export function perfEnabled(): boolean {
  return enabled;
}

/** 1件数える（測っていなければ何もしない） */
export function perfRecord(cat: PerfCategory, label: string, ms: number): void {
  if (!enabled) return;
  const span = storage.getStore() ?? background;
  const c = (span.counts[cat] ??= { n: 0, ms: 0 });
  c.n++;
  c.ms += ms;
  const key = `${cat} ${label}`;
  const d = (span.detail[key] ??= { n: 0, ms: 0 });
  d.n++;
  d.ms += ms;
}

/** 要求・仕事を1つの区切りとして測る */
export async function perfSpan<T>(kind: "req" | "job", name: string, project: string | null, fn: () => Promise<T>, status?: () => number): Promise<T> {
  if (!enabled) return fn();
  const span = newSpan(kind, name, project);
  const t0 = performance.now();
  try {
    return await storage.run(span, fn);
  } finally {
    span.ms = Math.round(performance.now() - t0);
    if (status) span.status = status();
    finished.push(span);
    if (finished.length > MAX_SPANS) finished.splice(0, finished.length - MAX_SPANS);
  }
}

export function setPerfEnabled(on: boolean): void {
  if (on) install();
  enabled = on;
}

export function resetPerf(): void {
  finished.length = 0;
  background = newSpan("bg", "background", null);
}

export function perfSnapshot(since = 0): { enabled: boolean; spans: PerfSpan[]; background: PerfSpan } {
  return { enabled, spans: finished.filter((s) => s.start >= since), background };
}

// --- 包み ---------------------------------------------------------------------

/** 道筋を短くする（プロジェクトの中なら Assets/... の形、それ以外は最後の2つ） */
function shortPath(p: unknown): string {
  const s = String(p ?? "").replace(/\\/g, "/");
  const m = /\/(Assets|Packages|ProjectSettings|Library|Temp|\.git)(\/.*)?$/.exec(s);
  if (m) return `${m[1]}${(m[2] ?? "").split("/").slice(0, 3).join("/")}`;
  return s.split("/").slice(-2).join("/");
}

let fsDepth = 0;

function wrapSync<F extends (...a: never[]) => unknown>(obj: Record<string, unknown>, name: string, label: (args: unknown[]) => string): void {
  const orig = obj[name] as F;
  if (typeof orig !== "function") return;
  obj[name] = function (this: unknown, ...args: unknown[]) {
    // 包んだ関数の中で呼ばれたもの（readFileSync の中の openSync・readSync）は数えない
    if (!enabled || fsDepth > 0) return (orig as unknown as (...a: unknown[]) => unknown).apply(this, args);
    const t0 = performance.now();
    fsDepth++;
    try {
      return (orig as unknown as (...a: unknown[]) => unknown).apply(this, args);
    } finally {
      fsDepth--;
      perfRecord("fs", `${name} ${label(args)}`, performance.now() - t0);
    }
  };
}

function procLabel(cmd: unknown, args: unknown): string {
  const base = path.basename(String(cmd)).replace(/\.exe$/i, "");
  const list = Array.isArray(args) ? (args as unknown[]).map(String) : [];
  // git は最初のサブコマンド、powershell は最初の数語まで
  if (base === "git") return `git ${list.find((a) => !a.startsWith("-") && !a.includes("=")) ?? ""}`;
  if (/powershell|pwsh/i.test(base)) return `powershell ${(list.find((a) => !a.startsWith("-")) ?? "").slice(0, 40)}`;
  return base;
}

function install(): void {
  if (installed) return;
  installed = true;
  const f = fs as unknown as Record<string, unknown>;
  for (const n of ["readFileSync", "readdirSync", "statSync", "lstatSync", "existsSync", "writeFileSync", "openSync", "readSync", "copyFileSync", "rmSync", "renameSync", "mkdirSync"]) {
    wrapSync(f, n, (a) => (n === "readSync" ? "" : shortPath(a[0])));
  }
  const fp = fs.promises as unknown as Record<string, unknown>;
  for (const n of ["readFile", "readdir", "stat", "writeFile", "copyFile", "rm"]) {
    const orig = fp[n] as (...a: unknown[]) => Promise<unknown>;
    fp[n] = async function (this: unknown, ...args: unknown[]) {
      if (!enabled) return orig.apply(this, args);
      const t0 = performance.now();
      try {
        return await orig.apply(this, args);
      } finally {
        perfRecord("fs", `${n} ${shortPath(args[0])}`, performance.now() - t0);
      }
    };
  }

  const cp = childProcess as unknown as Record<string, unknown>;
  for (const n of ["execFileSync", "execSync", "spawnSync"]) {
    const orig = cp[n] as (...a: unknown[]) => unknown;
    cp[n] = function (this: unknown, ...args: unknown[]) {
      if (!enabled) return orig.apply(this, args);
      const t0 = performance.now();
      try {
        return orig.apply(this, args);
      } finally {
        perfRecord("proc", procLabel(args[0], args[1]), performance.now() - t0);
      }
    };
  }
  for (const n of ["execFile", "exec", "spawn"]) {
    const orig = cp[n] as (...a: unknown[]) => childProcess.ChildProcess;
    cp[n] = function (this: unknown, ...args: unknown[]) {
      if (!enabled) return orig.apply(this, args);
      const span = storage.getStore();
      const t0 = performance.now();
      const child = orig.apply(this, args);
      const label = procLabel(args[0], args[1]);
      child.once("close", () => {
        const ms = performance.now() - t0;
        if (span) storage.run(span, () => perfRecord("proc", label, ms));
        else perfRecord("proc", label, ms);
      });
      return child;
    };
    // ★promisify(execFile) は元の関数に付いた印（util.promisify.custom）で { stdout, stderr } を返す。包んだ関数に
    //   印が無く、promisify が stdout の文字列だけを返すようになり、`const { stdout } = await …` が全部 undefined に
    //   なっていた（2026-11-15〜11-18。git のパネルがどのプロジェクトでも「Gitリポジトリではない」と出た）。
    //   印を引き継ぐ（印の側は元の関数を呼ぶので、子プロセスの時間はそこでは数えない）
    const custom = (orig as unknown as Record<symbol, unknown>)[promisify.custom];
    if (custom) (cp[n] as unknown as Record<symbol, unknown>)[promisify.custom] = custom;
  }
  syncBuiltinESMExports();

  const origFetch = globalThis.fetch;
  globalThis.fetch = async function (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) {
    if (!enabled) return origFetch(input, init);
    const t0 = performance.now();
    let label = "";
    try {
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      label = `${u.host}${u.pathname.split("/").slice(0, 4).join("/")}`;
    } catch {
      label = "?";
    }
    try {
      return await origFetch(input, init);
    } finally {
      perfRecord("http", label, performance.now() - t0);
    }
  } as typeof fetch;
}

/** Redis の呼び出しを数える（共有の接続に付ける） */
export function instrumentRedis(client: { sendCommand: (...a: never[]) => unknown }): void {
  const c = client as unknown as { sendCommand: (cmd: { name: string; promise?: Promise<unknown> }, ...rest: unknown[]) => unknown };
  const orig = c.sendCommand.bind(client);
  c.sendCommand = (cmd, ...rest) => {
    if (!enabled) return orig(cmd, ...rest);
    const span = storage.getStore();
    const t0 = performance.now();
    const r = orig(cmd, ...rest);
    void cmd.promise
      ?.catch(() => undefined)
      .finally(() => {
        const ms = performance.now() - t0;
        if (span) storage.run(span, () => perfRecord("redis", cmd.name, ms));
        else perfRecord("redis", cmd.name, ms);
      });
    return r;
  };
}

/** 道筋の中の番号・id を :id にまとめる（同じ受け口を1つに数える） */
export function routeName(method: string, pathname: string): string {
  const p = pathname
    .split("/")
    .map((seg) => (/^(ub-[\w-]+|[0-9a-f]{8,}[\w-]*|\d+|[a-z0-9]{6,}-[a-z0-9]{4,})$/i.test(seg) ? ":id" : seg))
    .join("/");
  return `${method} ${p}`;
}

// ★index.ts の一番最初に読み込む（ほかのモジュールが fs・child_process の関数を控える前に包む）
install();
if (process.env.UNIBRIDGE_PERF === "1") setPerfEnabled(true);
