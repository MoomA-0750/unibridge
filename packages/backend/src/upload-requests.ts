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
import { notifyUploadConfirm, notifyUploadResult } from "./push/upload-notify.js";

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
  /** 受け持った画面の機器（「iPhone の Safari」など。道具が Claude に、確認がどこに出たかを伝える） */
  claimedLabel?: string;
  /** 確認に出す名前（Claude が指したアバターの道筋） */
  targetName?: string;
  /** そのプロジェクトの画面が最後に依頼を見に来た時刻（確認のカードを出せる画面がある） */
  shownAt?: number;
  /** 終わったときの一言（失敗の理由・取りやめ・届いた版など） */
  message?: string;
  /** プラットフォームごとの結果（成功・失敗、アバターの id・版） */
  results?: unknown[];
};

const FINAL: UploadRequestStatus[] = ["succeeded", "failed", "cancelled", "expired"];

/**
 * どの画面も見に来ないまま、これより経ったら諦める（画面を開いていない）。
 * ★2 分で諦めていたので、本人がプロジェクトのページを開いていないと依頼が消え、開いてから「アップロードして」と
 *   頼み直すことになった（2026-11-19、検証用アバタープロジェクト の会話）。開いたら確認のカードが出て、押せばそのまま上がるように待つ
 */
const UNCLAIMED_TTL_MS = 60 * 60 * 1000;
/** 確認のカードを出したまま本人が押さずに、これより経ったら諦める */
const UNANSWERED_TTL_MS = 60 * 60 * 1000;
/** 終わった依頼を覚えておく時間（道具が結果を読みに来るまで） */
const FINISHED_TTL_MS = 60 * 60 * 1000;
/** 下調べ中・確認待ちのまま動きが無いとき、これより経ったら諦める */
const STALLED_TTL_MS = 30 * 60 * 1000;
/** 実行中のまま動きが無いとき、これより経ったら諦める */
const EXECUTING_TTL_MS = 2 * 60 * 60 * 1000;

const requests = new Map<string, UploadRequest>();
let seq = 0;

function sweep(now = Date.now()): void {
  for (const r of requests.values()) {
    if (r.status === "pending" && r.shownAt && now - r.createdAt > UNANSWERED_TTL_MS) {
      r.status = "expired";
      r.message = "The user did not answer the upload confirmation in the Claude panel for an hour.";
      r.updatedAt = now;
    }
    if (r.status === "pending" && !r.shownAt && now - r.createdAt > UNCLAIMED_TTL_MS) {
      r.status = "expired";
      r.message =
        "No unibridge page with this project was open and recently used, so the upload confirmation could not be shown. " +
        "Ask the user to open the project in unibridge (and tap the page once), then call upload_avatar again.";
      r.updatedAt = now;
    }
    // ★受け持った画面が閉じられる（スマホでアプリを切り替える）と、preparing・confirming のまま残り、次の依頼を
    //   backend の起動し直しまで断り続けていた（2026-11-15 のレビュー）。動きが無いまま経ったものは諦める
    //   （アップロード本体は 1 つの仕事を最長 90 分待つので、executing は長めに見る）
    const stale =
      (r.status === "preparing" || r.status === "confirming") ? STALLED_TTL_MS : r.status === "executing" ? EXECUTING_TTL_MS : 0;
    if (stale && now - r.updatedAt > stale) {
      r.message = `The upload stayed "${r.status}" without progress and was given up. Check the Upload panel, then try again.`;
      r.status = "expired";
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

/** そのプロジェクトの画面が依頼を見た（確認のカードを出した） */
export function markUploadRequestShown(r: UploadRequest, projectId: string | undefined, now = Date.now()): void {
  if (r.status === "pending" && projectId && projectId === r.projectId) r.shownAt = now;
}

export function createUploadRequest(
  data: Omit<UploadRequest, "id" | "status" | "createdAt" | "updatedAt">,
): UploadRequest {
  const now = Date.now();
  const r: UploadRequest = { ...data, id: `ureq-${now.toString(36)}-${++seq}`, status: "pending", createdAt: now, updatedAt: now };
  requests.set(r.id, r);
  // 本人の同意が要る。画面を見ていないときのためにブラウザへ知らせる
  notifyUploadConfirm(r.projectId, r.targetName ?? r.targetPath ?? "", r.id);
  return r;
}

export function getUploadRequest(id: string): UploadRequest | null {
  sweep();
  return requests.get(id) ?? null;
}

// ---------------------------------------------------------------------------
// どの画面に出すか
//
// ★見えている画面ならどれでも受け持てたので、確かめのために開いたままの iPhone の Safari が受け持ち、
//   本人の見ていない画面に確認が出て、30分だれも押さないまま打ち切られた（2026-11-14、検証機 の
//   検証用アバタープロジェクト）。画面は見に来るたびに「最後に触られた時刻」を名乗り、ほかに後で触られた画面が
//   見に来ている間は受け持たない。しばらく触られていない画面（置きっぱなしの端末）は受け持たない
// ---------------------------------------------------------------------------

type Presence = { lastInputAt: number; seenAt: number; label?: string };
const presence = new Map<string, Presence>();
/** 見に来ているとみなす間（画面は 3 秒ごとに見に来る） */
const PRESENCE_TTL_MS = 10_000;
/** これより触られていない画面は受け持たない */
export const IDLE_CLAIM_MS = 15 * 60 * 1000;

export function notePresence(client: string, lastInputAt: number, label?: string, now = Date.now()): void {
  presence.set(client, { lastInputAt, seenAt: now, label });
  for (const [k, v] of presence) if (now - v.seenAt > PRESENCE_TTL_MS * 6) presence.delete(k);
}

/** この画面が受け持ってよいか（いちばん最近触られた画面か） */
export function mayClaim(client: string, now = Date.now()): boolean {
  const me = presence.get(client);
  if (!me) return true; // 名乗らない古い画面は今まで通り
  if (now - me.lastInputAt > IDLE_CLAIM_MS) return false;
  for (const [k, v] of presence) {
    if (k === client || now - v.seenAt > PRESENCE_TTL_MS) continue;
    if (v.lastInputAt > me.lastInputAt) return false;
  }
  return true;
}

/** 画面が受け持つ。先に受け持った画面だけが true */
export function claimUploadRequest(id: string, by: string, label?: string, consented = false): UploadRequest | null {
  sweep();
  const r = requests.get(id);
  if (!r || r.status !== "pending") return null;
  // 本人がその画面の確認で同意を押したなら、その画面が受け持つ（先に押した1つだけ）
  if (!consented && !mayClaim(by)) return null;
  r.status = "preparing";
  r.claimedBy = by;
  if (label) r.claimedLabel = label;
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
  const before = r.status;
  r.status = patch.status;
  if (patch.message !== undefined) r.message = patch.message;
  if (patch.results !== undefined) r.results = patch.results;
  r.updatedAt = Date.now();
  if (before !== r.status) noteStatusForPush(r);
  return r;
}

/** 段階が変わったら知らせる（聞き直しの確認・終わった） */
function noteStatusForPush(r: UploadRequest) {
  if (r.status === "confirming") notifyUploadConfirm(r.projectId, r.targetName ?? r.targetPath ?? "", r.id);
  else if (r.status === "succeeded" || r.status === "failed") notifyUploadResult(r.projectId, r.targetName ?? r.targetPath ?? "", r.status === "succeeded", r.message, `ureq-${r.id}`);
}

/** 道具の側がやめる（Claude の返答を止めたときなど）。画面は次に見たとき確認ダイアログを閉じる */
export function cancelUploadRequest(id: string, byUser = false): UploadRequest | null {
  const r = requests.get(id);
  if (!r || isFinal(r.status)) return r ?? null;
  // 押したあと（アップロード中）は止めない。VRChat 側に上がりかけている
  if (r.status === "executing") return r;
  r.status = "cancelled";
  r.message = byUser ? "The user declined the upload in the confirmation." : "Cancelled by the requester.";
  r.updatedAt = Date.now();
  return r;
}

/**
 * backend が進める同意済みのアップロード（upload-flows.ts）が、段階をそのまま書く（受け持った画面が
 * 閉じていても、頼んだ側に結果が届くように）。終わった依頼は書き換えない
 */
export function setUploadRequestStatus(id: string, status: string, message?: string, results?: unknown[]): void {
  const r = requests.get(id);
  if (!r || isFinal(r.status)) return;
  const allowed: UploadRequestStatus[] = ["preparing", "confirming", "executing", "succeeded", "failed"];
  if (!allowed.includes(status as UploadRequestStatus)) return;
  const before = r.status;
  r.status = status as UploadRequestStatus;
  if (message !== undefined) r.message = message;
  if (results !== undefined) r.results = results;
  r.updatedAt = Date.now();
  // 終わったことは upload-flows.ts が知らせる（ここで重ねない）。聞き直しの確認だけ
  if (before !== r.status && r.status === "confirming") noteStatusForPush(r);
}
