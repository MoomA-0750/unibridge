// ---------------------------------------------------------------------------
// Claude などから頼まれたアップロード（「アップロードの依頼」）
//
// ★同意は人が画面で押す。依頼は「画面に、いつもの下調べと確認ダイアログを出してほしい」という
//   お願いで、agreed を立てる経路ではない。流れ:
//
//   1. 道具（unibridge-mcp の upload_avatar）が POST /api/upload/requests で依頼を置く（pending）
//   2. そのプロジェクトを開いている画面のうち、見えているものが claim して下調べを始める
//   3. 画面は段階が変わるたびに報告する（preparing → confirming → executing → succeeded / failed / cancelled）
//   4. 道具は GET /api/upload/requests/:id で終わるまで待ち、結果を Claude に返す
//
// 依頼は backend の中だけに持つ（短い命で、backend が起動し直したら道具の側も切れる）
// ---------------------------------------------------------------------------

import type { UploadBuildTarget } from "./unity/upload.js";

export type UploadRequestStatus =
  | "pending"
  | "preparing"
  | "confirming"
  | "executing"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "expired";

export type UploadRequestInfo = {
  name?: string;
  description?: string;
  tags?: string[];
  releaseStatus?: "private" | "public";
  keepThumbnail?: boolean;
};

export type UploadRequest = {
  id: string;
  projectId: string;
  scenePath?: string;
  targetId?: string;
  targetPath?: string;
  buildTargets: UploadBuildTarget[];
  info: UploadRequestInfo;
  status: UploadRequestStatus;
  createdAt: number;
  updatedAt: number;
  /** 受け持った画面の目印（同じ依頼を2つの画面が始めないため） */
  claimedBy?: string;
  /** 終わったときの一言（失敗の理由・取りやめ・届いた版など） */
  message?: string;
  /** プラットフォームごとの結果（成功・失敗、アバターの id・版） */
  results?: unknown[];
};

const FINAL: UploadRequestStatus[] = ["succeeded", "failed", "cancelled", "expired"];

/** 画面が受け持たないまま、これより経ったら諦める（画面を開いていない） */
const UNCLAIMED_TTL_MS = 2 * 60 * 1000;
/** 終わった依頼を覚えておく時間（道具が結果を読みに来るまで） */
const FINISHED_TTL_MS = 60 * 60 * 1000;

const requests = new Map<string, UploadRequest>();
let seq = 0;

function sweep(now = Date.now()): void {
  for (const r of requests.values()) {
    if (r.status === "pending" && now - r.createdAt > UNCLAIMED_TTL_MS) {
      r.status = "expired";
      r.message = "No unibridge page with this project was open to show the upload confirmation.";
      r.updatedAt = now;
    }
    if (isFinal(r.status) && now - r.updatedAt > FINISHED_TTL_MS) requests.delete(r.id);
  }
}

export function isFinal(s: UploadRequestStatus): boolean {
  return FINAL.includes(s);
}

/** まだ終わっていない依頼（1つだけ） */
export function activeUploadRequest(): UploadRequest | null {
  sweep();
  for (const r of requests.values()) if (!isFinal(r.status)) return r;
  return null;
}

export function createUploadRequest(
  data: Omit<UploadRequest, "id" | "status" | "createdAt" | "updatedAt">,
): UploadRequest {
  const now = Date.now();
  const r: UploadRequest = { ...data, id: `ureq-${now.toString(36)}-${++seq}`, status: "pending", createdAt: now, updatedAt: now };
  requests.set(r.id, r);
  return r;
}

export function getUploadRequest(id: string): UploadRequest | null {
  sweep();
  return requests.get(id) ?? null;
}

/** 画面が受け持つ。先に受け持った画面だけが true */
export function claimUploadRequest(id: string, by: string): UploadRequest | null {
  sweep();
  const r = requests.get(id);
  if (!r || r.status !== "pending") return null;
  r.status = "preparing";
  r.claimedBy = by;
  r.updatedAt = Date.now();
  return r;
}

/** 受け持った画面からの報告。受け持っていない画面・終わった依頼は受け付けない */
export function reportUploadRequest(
  id: string,
  by: string,
  patch: { status: UploadRequestStatus; message?: string; results?: unknown[] },
): UploadRequest | null {
  const r = requests.get(id);
  if (!r || r.claimedBy !== by || isFinal(r.status)) return null;
  r.status = patch.status;
  if (patch.message !== undefined) r.message = patch.message;
  if (patch.results !== undefined) r.results = patch.results;
  r.updatedAt = Date.now();
  return r;
}

/** 道具の側がやめる（Claude の返答を止めたときなど）。画面は次に見たとき確認ダイアログを閉じる */
export function cancelUploadRequest(id: string): UploadRequest | null {
  const r = requests.get(id);
  if (!r || isFinal(r.status)) return r ?? null;
  // 押したあと（アップロード中）は止めない。VRChat 側に上がりかけている
  if (r.status === "executing") return r;
  r.status = "cancelled";
  r.message = "Cancelled by the requester.";
  r.updatedAt = Date.now();
  return r;
}
