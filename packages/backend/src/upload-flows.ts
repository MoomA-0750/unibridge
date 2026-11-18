// ---------------------------------------------------------------------------
// 同意済みのアップロードの進行（下調べ → 同意どおりならアップロード）を backend が自分で進める
//
// ★下調べが終わったあとアップロードを始めるのは、同意を押した画面のプログラムだった。スマホでは別の
//   アプリに切り替える・画面を閉じるとブラウザが止まり、戻るまで先へ進まなかった（2026-11-14、本人の要望）。
//   同意は本人が画面で押したもの（`agreed` を立てるのはこの経路と確認ダイアログだけ）。ここは押された
//   同意を、下調べの結果と照らしてから使うだけで、自分で同意を作らない。
//   照らし合わせの決まりは frontend の lib/upload-agreement.ts と同じ（違えば確認ダイアログで聞き直す）
//
// 進行は backend の中だけに持つ（backend が起動し直したら消える。画面は「見失った」と出す）
// ---------------------------------------------------------------------------

import { unityQueue } from "./jobs/queue.js";
import { runInProject } from "./projects/scope.js";
import { readUploadResult, type UploadBuildTarget, type UploadResult } from "./unity/upload.js";
import { reportLog } from "./logs/bus.js";
import { setUploadRequestStatus } from "./upload-requests.js";
import { jobEvents } from "./jobs/worker.js";
import { notifyUploadConfirm, notifyUploadResult } from "./push/upload-notify.js";

export type PreAgreement = {
  agreementText: string;
  mode: "create" | "overwrite" | null;
  blueprintId: string | null;
  remote: { name: string; version: number } | null;
  claude: boolean;
};

export type UploadInfoInput = {
  name?: string;
  description?: string;
  tags?: string[];
  releaseStatus?: "private" | "public";
  thumbnailPath?: string;
  keepThumbnail?: boolean;
};

export type FlowState = "preparing" | "executing" | "confirming" | "succeeded" | "failed";

export type UploadFlow = {
  id: string;
  projectId: string;
  /** Claude からの依頼（あれば、段階をこの依頼にも書く） */
  requestId?: string;
  scenePath?: string;
  targetId?: string;
  targetPath?: string;
  buildTargets: UploadBuildTarget[];
  info: UploadInfoInput;
  pre: PreAgreement;
  captureThumbnail: boolean;
  thumbnailPose?: unknown;
  /** 試し: アップロードの代わりにビルドだけを走らせる（VRChat には何も書かない。流れを端から確かめる） */
  dryRun?: boolean;
  prepareJobId: string;
  executeJobId?: string;
  state: FlowState;
  /** 下調べの結果（聞き直すときに確認ダイアログに出す） */
  prepared?: UploadResult;
  message?: string;
  results?: unknown[];
  createdAt: number;
  updatedAt: number;
};

const flows = new Map<string, UploadFlow>();
/** 終わった進行を覚えておく時間（画面が結果を読みに来るまで） */
const FINISHED_TTL_MS = 2 * 60 * 60 * 1000;
/** 1つの仕事を待つ上限（アップロードは送り先ごとに数分〜十数分） */
const JOB_WAIT_MS = 90 * 60 * 1000;

function sweep(now = Date.now()): void {
  for (const f of flows.values()) {
    if ((f.state === "succeeded" || f.state === "failed" || f.state === "confirming") && now - f.updatedAt > FINISHED_TTL_MS) flows.delete(f.id);
  }
}

export function getUploadFlow(id: string): UploadFlow | null {
  sweep();
  return flows.get(id) ?? null;
}

/** 下調べの結果が、先に同意した内容のとおりか（frontend の lib/upload-agreement.ts と同じ決まり） */
export function preAgreementHolds(result: UploadResult, pre: PreAgreement, info: UploadInfoInput): boolean {
  if (!result.ok) return false;
  if (result.agreementText !== pre.agreementText) return false;
  if ((result as { contentKind?: string }).contentKind === "world") return false;
  const remote = (result as { remote?: { ownedByCurrentUser?: boolean; releaseStatus?: string } }).remote;
  if (result.mode === "overwrite") {
    if (pre.mode !== "overwrite") return false;
    if (result.blueprintId !== pre.blueprintId) return false;
    if (!remote?.ownedByCurrentUser) return false;
    if (pre.claude && remote.releaseStatus === "public") return false;
    return true;
  }
  if (result.mode === "create") {
    if (pre.mode === "overwrite") return false;
    if (!info.name?.trim() || info.keepThumbnail) return false;
    return true;
  }
  return false;
}

function update(f: UploadFlow, patch: Partial<UploadFlow>): void {
  const before = f.state;
  Object.assign(f, patch, { updatedAt: Date.now() });
  // 終わった（試しのビルドは除く）・聞き直しの確認が要る。画面を見ていないときのためにブラウザへ知らせる
  if (before !== f.state && !f.dryRun) {
    const name = f.info.name ?? f.targetPath ?? "";
    if (f.state === "succeeded" || f.state === "failed") notifyUploadResult(f.projectId, name, f.state === "succeeded", f.message, `flow-${f.id}`);
    else if (f.state === "confirming" && !f.requestId) notifyUploadConfirm(f.projectId, name, f.id);
  }
  if (f.requestId) {
    const status = f.state === "confirming" ? "confirming" : f.state;
    setUploadRequestStatus(f.requestId, status, f.message, f.results);
  }
}

async function waitJob(id: string): Promise<{ state: "completed" | "failed"; reason?: string }> {
  const deadline = Date.now() + JOB_WAIT_MS;
  for (;;) {
    const job = await unityQueue.getJob(id);
    if (job) {
      const state = await job.getState();
      if (state === "completed") return { state: "completed" };
      if (state === "failed") return { state: "failed", reason: job.failedReason };
    }
    if (Date.now() > deadline) return { state: "failed", reason: "timed out waiting for the job" };
    // ★終わった知らせ（同じプロセスの worker）で起きる。取りこぼしに備えて 30 秒でも確かめ直す
    //   （2 秒ごとに Redis を 3 往復していた。2026-11-15 のレビュー）
    await new Promise<void>((resolve) => {
      const onSettled = (settledId: string) => {
        if (settledId === id) done();
      };
      const timer = setTimeout(() => done(), 30_000);
      function done() {
        clearTimeout(timer);
        jobEvents.off("settled", onSettled);
        resolve();
      }
      jobEvents.on("settled", onSettled);
    });
  }
}

/**
 * 同意済みのアップロードを始める（要求の中で呼ぶ。プロジェクトはその要求のもの）。
 * 下調べの仕事を積んですぐ返し、あとは裏で進める
 */
export async function startUploadFlow(
  projectId: string,
  input: Omit<UploadFlow, "id" | "projectId" | "executeJobId" | "state" | "createdAt" | "updatedAt" | "prepared" | "message" | "results">,
): Promise<UploadFlow> {
  sweep();
  const now = Date.now();
  const existing = flows.get(input.prepareJobId);
  // 同じ番号で送り直された（画面が更新で送信を見失った）。2つ目は作らない
  if (existing) return existing;
  const f: UploadFlow = { ...input, id: input.prepareJobId, projectId, state: "preparing", createdAt: now, updatedAt: now };
  flows.set(f.id, f);
  try {
    await unityQueue.add(
      "upload-prepare",
      { name: "upload-prepare", scenePath: f.scenePath, targetId: f.targetId, targetPath: f.targetPath },
      { jobId: f.prepareJobId },
    );
  } catch (e) {
    // 積めなかった進行を残さない（同じ番号で送り直すと、止まったままの進行が返っていた）
    flows.delete(f.id);
    throw e;
  }
  update(f, { state: "preparing" });
  void runInProject(projectId, () => drive(f)).catch((e: unknown) => {
    update(f, { state: "failed", message: e instanceof Error ? e.message : String(e) });
  });
  return f;
}

async function drive(f: UploadFlow): Promise<void> {
  const prep = await waitJob(f.prepareJobId);
  const result = readUploadResult("prepare");
  if (prep.state !== "completed" || !result) {
    update(f, { state: "failed", message: prep.reason ?? "The upload check returned no result" });
    return;
  }
  if (!result.ok) {
    update(f, { state: "failed", prepared: result, message: [result.errorCode, result.error].filter(Boolean).join(": ") });
    return;
  }
  if (!preAgreementHolds(result, f.pre, f.info)) {
    // 同意と違う（上書き先・同意文・持ち主など）。画面の確認ダイアログで聞き直す
    update(f, { state: "confirming", prepared: result });
    reportLog("upload", "[Upload] 下調べの結果が先の同意と違ったので、確認をもう一度出します");
    return;
  }
  const overwrite = result.mode === "overwrite";
  const job = f.dryRun
    ? await unityQueue.add("upload-bench", {
        name: "upload-bench",
        scenePath: result.scenePath || undefined,
        targetId: result.targetId || undefined,
        buildTargets: f.buildTargets,
        parallel: false,
      } as never)
    : await unityQueue.add("upload-execute", {
    name: "upload-execute",
    scenePath: result.scenePath || undefined,
    targetId: result.targetId || undefined,
    buildTargets: f.buildTargets,
    agreed: true,
    ...(f.captureThumbnail ? { captureThumbnail: true, thumbnailPose: f.thumbnailPose as never } : {}),
    ...(overwrite ? { allowOverwrite: true, expectedBlueprintId: result.blueprintId } : {}),
    info: f.info,
  } as never);
  update(f, { state: "executing", prepared: result, executeJobId: String(job.id) });
  reportLog("upload", f.dryRun ? "[Upload] 試し: 先の同意のとおりだったので、アップロードの代わりにビルドだけを走らせます" : "[Upload] 先の同意のとおりだったので、そのままアップロードを始めます");
  const exec = await waitJob(String(job.id));
  const outcomes = f.buildTargets.map((t) => ({ buildTarget: t, result: readUploadResult("execute", t) }));
  const results = outcomes.map((o) => ({
    buildTarget: o.buildTarget,
    ok: o.result?.ok === true,
    ...(o.result
      ? {
          mode: o.result.mode,
          avatarId: o.result.blueprintId,
          avatarName: (o.result as { avatarName?: string }).avatarName,
          version: (o.result as { version?: number }).version,
          error: o.result.ok ? undefined : [o.result.errorCode, o.result.error].filter(Boolean).join(": "),
        }
      : { error: "no result" }),
  }));
  const failed = outcomes.find((o) => !o.result?.ok);
  if (exec.state !== "completed" || failed) {
    update(f, {
      state: "failed",
      results,
      message: failed?.result ? [failed.result.errorCode, failed.result.error].filter(Boolean).join(": ") : exec.reason ?? "The upload failed",
    });
    return;
  }
  update(f, { state: "succeeded", results });
}
