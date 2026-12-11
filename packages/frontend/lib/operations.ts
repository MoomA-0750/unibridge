import { fetchOperationsRaw } from "./api";

// ---------------------------------------------------------------------------
// ジョブにしていない長い操作（VPM・プロジェクトの作成・Git）を、ページを更新したあとに追い直す。
// backend の `operations.ts` が操作ごとに送った出来事を控えているので、走っているものを見つけたら
// `/api/operations/:id/stream` を、押したときと同じ受け取り方（`streamSSE`）で読めば続きが出る。
// ---------------------------------------------------------------------------

export type OperationKind = "vpm" | "project-create" | "git" | "migration";

export type OperationSummary = {
  id: string;
  kind: OperationKind;
  /** backend が付けた短い説明（"install com.foo" / "remove com.foo" / "update all" / "create Name" / "push" など） */
  label: string;
  startedAt: number;
  finishedAt: number | null;
  /** 終わっていれば done の中身 */
  done: unknown;
  /** 走っている間の進み（overall は 0〜1） */
  progress?: { step: string; overall: number | null; phase: string | null; line: string | null } | null;
};

export async function fetchOperations(kind: OperationKind): Promise<OperationSummary[]> {
  return (await fetchOperationsRaw(kind)) as OperationSummary[];
}

/** 走っている操作（無い・読めなければ null） */
export async function findRunningOperation(kind: OperationKind): Promise<OperationSummary | null> {
  try {
    return (await fetchOperations(kind)).find((op) => op.finishedAt === null) ?? null;
  } catch {
    return null;
  }
}

/** 記録を最初から流し直す口（`streamSSE(path, { method: "GET" })` で読む） */
export function operationStreamPath(id: string): string {
  return `/api/operations/${encodeURIComponent(id)}/stream`;
}
