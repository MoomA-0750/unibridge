// ---------------------------------------------------------------------------
// 仕事の列（BullMQ）を通らない、backend の中で進む短い仕事（zip の展開など）の進み具合。
//
// 画面の「裏の仕事」に、Unity の仕事・長い操作（VPM・Git）・ダウンロードと並べて出す。
// 終わったものは少しの間だけ残す（何が起きたかを後から見られるように）
// ---------------------------------------------------------------------------

export type TaskKind = "extract" | "libraryScan" | "boothMeta";

export type LocalTask = {
  id: string;
  kind: TaskKind;
  /** 画面に出す名前（zip の名前など） */
  label: string;
  state: "running" | "completed" | "failed";
  /** 0〜1。分からなければ null */
  progress: number | null;
  /** 補足（「12 / 340 件」など、言語に依らない数だけ） */
  done?: number;
  total?: number;
  startedAt: number;
  finishedAt: number | null;
  error?: string;
  /** 終わってできたもの（展開先のフォルダなど） */
  result?: string;
};

const KEEP_MS = 30 * 60 * 1000;
const tasks = new Map<string, LocalTask>();
let seq = 0;

function prune(): void {
  const now = Date.now();
  for (const [id, t] of tasks) if (t.finishedAt !== null && now - t.finishedAt > KEEP_MS) tasks.delete(id);
}

export function startTask(kind: TaskKind, label: string): LocalTask {
  prune();
  const t: LocalTask = {
    id: `${kind}-${Date.now().toString(36)}-${(seq++).toString(36)}`,
    kind,
    label,
    state: "running",
    progress: 0,
    startedAt: Date.now(),
    finishedAt: null,
  };
  tasks.set(t.id, t);
  return t;
}

export function finishTask(t: LocalTask, outcome: { error?: unknown; result?: string }): void {
  t.finishedAt = Date.now();
  if (outcome.error !== undefined) {
    t.state = "failed";
    t.error = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
  } else {
    t.state = "completed";
    t.progress = 1;
    t.result = outcome.result;
  }
}

/** 新しい順 */
export function listTasks(): LocalTask[] {
  prune();
  return [...tasks.values()].sort((a, b) => b.startedAt - a.startedAt);
}
