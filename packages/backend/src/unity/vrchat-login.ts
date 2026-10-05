import crypto from "crypto";
import fs from "fs";
import path from "path";
import type { OnLog } from "../logs/bus.js";
import { runUnityJob } from "./process.js";
import {
  clearResult,
  finishOutcome,
  logPathFor,
  resultPathFor,
  uploadDir,
  type UploadRunOutcome,
} from "./upload.js";

// ---------------------------------------------------------------------------
// VRChatへのログイン（Unity側 UnibridgeUpload.Login との橋渡し）
//
// SDKの資格情報はプロジェクトの製品名ごとに保存されるので、新しく作った
// プロジェクトでは必ず not_logged_in で止まる。これを画面から越えるための経路。
//
// **パスワードとコードの置き場所を最小にする:**
//   - BullMQのジョブデータ（Redis）には載せない。ジョブには使い捨ての合言葉だけを
//     載せ、本体はこのモジュールのメモリに置く。ワーカーが取り出した時点で消す
//   - Unityへは 0600 のファイルで渡す。Unityは読んだ直後に消し、backendも終了時に消す
//   - コマンドライン引数・ログ・履歴には載せない
//   - backendが再起動すると預かった値は消える（入れ直してもらう）
// ---------------------------------------------------------------------------

type Secret = { username: string; password: string; storedAt: number };

/** 合言葉 → 預かった値。ジョブが走るまでの間だけ持つ */
const pending = new Map<string, Secret>();

/** 走らないまま残った値を捨てるまでの時間 */
const PENDING_TTL_MS = 15 * 60 * 1000;

/** Unityがコードを待つ時間を含めた、ログイン全体の上限 */
export const LOGIN_TIMEOUT_MS = 11 * 60 * 1000;

function dropStale(): void {
  const now = Date.now();
  for (const [token, secret] of pending) {
    if (now - secret.storedAt > PENDING_TTL_MS) pending.delete(token);
  }
}

/** 値を預かって合言葉を返す。ジョブにはこの合言葉だけを載せる */
export function depositLoginSecret(username: string, password: string): string {
  dropStale();
  const token = crypto.randomUUID();
  pending.set(token, { username, password, storedAt: Date.now() });
  return token;
}

export function discardLoginSecret(token: string): void {
  pending.delete(token);
}

function loginDir(): string {
  const dir = path.join(uploadDir(), "login");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  return dir;
}

const files = () => {
  const dir = loginDir();
  return {
    request: path.join(dir, "request.json"),
    status: path.join(dir, "status.json"),
    code: path.join(dir, "code.txt"),
    cancel: path.join(dir, "cancel"),
  };
};

function removeQuietly(p: string): void {
  try {
    fs.unlinkSync(p);
  } catch {
    // 無ければそれでよい
  }
}

export type LoginStatus = {
  state: "logging_in" | "needs_code" | "checking_code";
  codeType: "totp" | "email" | "";
  invalidCode: boolean;
};

/** Unityが書いた途中の状態（秘密は含まない）。走っていなければ null */
export function readLoginStatus(): LoginStatus | null {
  try {
    return JSON.parse(fs.readFileSync(files().status, "utf-8")) as LoginStatus;
  } catch {
    return null;
  }
}

/** 2FAのコードをUnityに渡す */
export function submitLoginCode(code: string): void {
  const f = files();
  fs.writeFileSync(f.code, code, { mode: 0o600 });
}

/** コード待ちのUnityに取り消しを伝える */
export function requestLoginCancel(): void {
  fs.writeFileSync(files().cancel, "", { mode: 0o600 });
}

export async function runVrchatLogin(token: string, onLog: OnLog): Promise<UploadRunOutcome> {
  const secret = pending.get(token);
  pending.delete(token);
  if (!secret) {
    throw new Error(
      "The login details are no longer held (the backend restarted or too much time passed). Enter them again"
    );
  }

  const f = files();
  for (const p of [f.request, f.status, f.code, f.cancel]) removeQuietly(p);
  clearResult("login");
  fs.writeFileSync(
    f.request,
    JSON.stringify({ username: secret.username, password: secret.password }),
    { mode: 0o600 }
  );

  try {
    const run = await runUnityJob(
      {
        executeMethod: "UnibridgeUpload.Login",
        requiresFreshDomain: true, // 常駐は使わない（アップロードと同じ）
        selfExits: true,
        logPath: logPathFor("login"),
        streamUnityLog: true,
        timeoutMs: LOGIN_TIMEOUT_MS,
        tolerateNonZeroExit: true,
        extraArgs: [
          "-loginRequestPath", f.request,
          "-loginStatusPath", f.status,
          "-loginCodePath", f.code,
          "-loginCancelPath", f.cancel,
          "-uploadResultPath", resultPathFor("login"),
          "-uploadTimeout", String(Math.round((LOGIN_TIMEOUT_MS - 60_000) / 1000)),
        ],
      },
      onLog
    );
    return finishOutcome(run, "login", undefined, onLog);
  } finally {
    for (const p of [f.request, f.status, f.code, f.cancel]) removeQuietly(p);
  }
}
