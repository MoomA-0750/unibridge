import type { Context } from "hono";
import type { SSEStreamingApi } from "hono/streaming";
import { apiError, errorText } from "./api-errors.js";
import { streamSSEUnbuffered } from "./routes/sse.js";
import { activeProjectId } from "./projects/scope.js";

// ---------------------------------------------------------------------------
// ジョブにしていない長い操作（VPM・プロジェクトの作成と clone・Git）の記録。
//
// ★これらは押した画面への SSE（Git は返事）でしか進み具合と結果を返していなかった。ページを更新すると
//   進み具合も結果も消え、ボタンがまた押せて、同じ操作が並んで走った（vrc-get が2つ同時に
//   Packages を書き換える、git の index.lock で落ちる等）。そこで:
//   - 同じ種類の操作が走っていれば、新しく始めずに断る（`operation_busy`）
//   - 送った出来事（SSE のイベント）を全部控え、`GET /api/operations/:id/stream` で最初から流し直す。
//     画面は開いたときに `GET /api/operations` で走っているものを探し、同じ受け取り方で続きを出す
//   - 処理は押した画面の接続から切り離して走らせる（接続が切れても最後まで進む）
// 記録はメモリだけ（backend を起動し直すと消える。そのとき操作自体も止まっている）。
//
// ★ 2026-11-15: 「走っているか」と一覧がプロジェクトをまたいでいた。別のタブのプロジェクトで VPM を
//   入れていると、こちらのプロジェクトの VPM が断られ、一覧にもよそのプロジェクトの操作が出た。
//   始めたときのプロジェクトを控え、プロジェクトごとに見る（プロジェクトの作成はプロジェクトに属さないので全体で1つ）
// ---------------------------------------------------------------------------

export type OperationKind = "vpm" | "project-create" | "git" | "migration";

type OpEvent = { event: string; data: string };

type Operation = {
  id: string;
  kind: OperationKind;
  /** 始めたときのプロジェクト（プロジェクトの作成は null） */
  projectId: string | null;
  /** 画面に出す短い説明（「インストール: com.foo」など） */
  label: string;
  startedAt: number;
  finishedAt: number | null;
  events: OpEvent[];
  /** 新しい出来事を待っている流し直し */
  waiters: Set<() => void>;
};

/** 終わった操作の記録を残す時間（開き直したときに結果を出すため） */
const KEEP_FINISHED_MS = 60 * 60 * 1000;

const operations = new Map<string, Operation>();
let seq = 0;

function prune(): void {
  const now = Date.now();
  for (const [id, op] of operations) {
    if (op.finishedAt !== null && now - op.finishedAt > KEEP_FINISHED_MS) operations.delete(id);
  }
}

/** 操作が属するプロジェクト（プロジェクトの作成と環境移行は全体で1つなので null） */
function projectOf(kind: OperationKind): string | null {
  return kind === "project-create" || kind === "migration" ? null : activeProjectId();
}

function runningOf(kind: OperationKind): Operation | null {
  const projectId = projectOf(kind);
  for (const op of operations.values()) {
    if (op.kind === kind && op.finishedAt === null && op.projectId === projectId) return op;
  }
  return null;
}

function record(op: Operation, ev: OpEvent): void {
  op.events.push(ev);
  for (const w of op.waiters) w();
  op.waiters.clear();
}

function finish(op: Operation): void {
  op.finishedAt = Date.now();
  for (const w of op.waiters) w();
  op.waiters.clear();
}

function create(kind: OperationKind, label: string): Operation {
  prune();
  const op: Operation = {
    id: `${kind}-${Date.now().toString(36)}-${(seq++).toString(36)}`,
    kind,
    projectId: projectOf(kind),
    label,
    startedAt: Date.now(),
    finishedAt: null,
    events: [],
    waiters: new Set(),
  };
  operations.set(op.id, op);
  return op;
}

/** 処理に渡す「SSE の書き口」。中身は記録で、接続の有無とは関係なく書ける */
export type OperationStream = Pick<SSEStreamingApi, "writeSSE" | "closed">;

function busyResponse(c: Context, busy: Operation): Response {
  return c.json(apiError("operation_busy", { label: busy.label }), 409);
}

/**
 * SSE で進み具合を返す操作を、記録つき・同じ種類は1つずつで走らせる。
 * 返事は記録の流し直し（最初から）なので、画面の受け取り方は今までと同じでよい
 */
export function operationSSE(
  c: Context,
  kind: OperationKind,
  label: string,
  work: (stream: OperationStream) => Promise<void>,
): Response {
  const busy = runningOf(kind);
  if (busy) return busyResponse(c, busy);
  const op = create(kind, label);
  const stream: OperationStream = {
    closed: false,
    writeSSE: async (m) => {
      record(op, { event: m.event ?? "message", data: String(m.data) });
    },
  };
  void work(stream)
    .catch((e) => record(op, { event: "done", data: JSON.stringify({ success: false, error: errorText(e) }) }))
    .finally(() => finish(op));
  return replay(c, op);
}

/**
 * 返事で結果を返す操作（Git）を、記録つき・同じ種類は1つずつで走らせる。
 * 結果は `done` の出来事として控える（開き直した画面が読む）
 */
export async function runOperation<T extends object>(
  c: Context,
  kind: OperationKind,
  label: string,
  work: (report: (step: object) => void) => Promise<T>,
): Promise<Response> {
  const busy = runningOf(kind);
  if (busy) return busyResponse(c, busy);
  const op = create(kind, label);
  try {
    const body = await work((step) => record(op, { event: "step", data: JSON.stringify(step) }));
    record(op, { event: "done", data: JSON.stringify({ success: true, ...body }) });
    return c.json(body);
  } catch (e) {
    record(op, { event: "done", data: JSON.stringify({ success: false, error: errorText(e) }) });
    throw e;
  } finally {
    finish(op);
  }
}

/** 記録を最初から流し、終わるまで続きを流す */
function replay(c: Context, op: Operation): Response {
  return streamSSEUnbuffered(c, async (stream) => {
    let i = 0;
    for (;;) {
      while (i < op.events.length) {
        if (stream.closed) return;
        await stream.writeSSE(op.events[i++]);
      }
      if (op.finishedAt !== null) return;
      // 新しい出来事か終わりを待つ。接続の生存確認も兼ねて30秒で一度起きる
      await new Promise<void>((resolve) => {
        op.waiters.add(resolve);
        setTimeout(resolve, 30_000);
      });
      if (stream.closed) return;
    }
  });
}

export type OperationSummary = {
  id: string;
  kind: OperationKind;
  projectId: string | null;
  label: string;
  startedAt: number;
  finishedAt: number | null;
  /** 終わっていれば done の中身（JSON） */
  done: unknown;
  /** 走っている間の進み（最後の step の出来事から。overall は 0〜1 で分かるときだけ） */
  progress: { step: string; overall: number | null; phase: string | null; line: string | null } | null;
};

function summary(op: Operation): OperationSummary {
  const done = [...op.events].reverse().find((e) => e.event === "done");
  let parsed: unknown = null;
  if (done) {
    try {
      parsed = JSON.parse(done.data);
    } catch {
      parsed = null;
    }
  }
  let progress: OperationSummary["progress"] = null;
  const last = [...op.events].reverse().find((e) => e.event === "step");
  if (last && op.finishedAt === null) {
    try {
      const d = JSON.parse(last.data) as { step?: string; overall?: number; progress?: { phase?: string; line?: string } };
      progress = { step: d.step ?? "", overall: typeof d.overall === "number" ? d.overall : null, phase: d.progress?.phase ?? null, line: d.progress?.line ?? null };
    } catch {
      progress = null;
    }
  }
  return { id: op.id, kind: op.kind, projectId: op.projectId, label: op.label, startedAt: op.startedAt, finishedAt: op.finishedAt, done: parsed, progress };
}

/** この要求のプロジェクトの（とプロジェクトの作成の）、走っているものと終わってまだ新しいもの（新しい順） */
export function listOperations(kind?: OperationKind): OperationSummary[] {
  prune();
  const projectId = activeProjectId();
  return [...operations.values()]
    .filter((op) => !kind || op.kind === kind)
    .filter((op) => op.projectId === null || op.projectId === projectId)
    .sort((a, b) => b.startedAt - a.startedAt)
    .map(summary);
}

/** 記録を流し直す（無ければ null） */
export function replayOperation(c: Context, id: string): Response | null {
  const op = operations.get(id);
  return op ? replay(c, op) : null;
}
