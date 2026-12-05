"use client";

import { withProject } from "@/lib/project-scope";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { localizeReason, UiError } from "@/lib/i18n";
import { useLocale, useT } from "./LocaleContext";
import type { Locale } from "@/lib/i18n/locale";
import { useAutoPreview } from "./AutoPreviewContext";
import { compileErrorOf, knownFailureKey } from "@/lib/jobs";
import { appendStepLine, executeSteps, prepareSteps, type UploadStepGroup } from "@/lib/upload-steps";
import {
  ApiError,
  claimUploadRequest,
  declineUploadRequest,
  fetchActiveUploadRequest,
  fetchBlueprint,
  fetchMyAvatars,
  fetchRemoteAvatar,
  fetchUploadRequest,
  fetchUploadFlow,
  startUploadFlow,
  fetchUploadResult,
  reportUploadRequest,
  submitUploadExecute,
  submitUploadPrepare,
} from "@/lib/api";
import type {
  UploadPrepareRequest,
  UploadBuildTarget,
  UploadInfo,
  UploadResult,
  UploadTargetOutcome,
} from "@/lib/types";
import { KNOWN_AGREEMENT_TEXT, preAgreementHolds, type PreAgreement } from "@/lib/upload-agreement";
import { isStaleBuild } from "@/lib/build-check";

// ---------------------------------------------------------------------------
// VRChatアバターのアップロードの導線（Phase 3 タスク3）
//
// **同意はブラウザでユーザーに取る**（2026-07-31のユーザー決定）。
// そのため prepare と execute の間に必ず人の操作が1回入る:
//
//   prepare（読み取りだけ・約28秒）
//     → 確認ダイアログ（同意文を全文表示。上書きなら対象も表示）
//     → ユーザーが承諾
//     → execute（約143秒。ここで初めて採番・ビルド・アップロードが起きる）
//
// **`agreed` を立てるのは本人が押した同意だけ**:
//   - agreeAndExecute: confirming（＝ダイアログが出ている）ときに限る
//   - agreeConsent: 下調べの前の確認（Upload パネルで押した瞬間・Claude のチャットのカード）で本人が
//     押したとき。下調べの結果が同意した内容のとおり（lib/upload-agreement.ts）なら、そのまま execute。
//     違えば confirming に落として聞き直す
// プログラムの判断だけで execute を投げる経路を作らないこと。
//
// AutoPreviewContext と同じくprovider階層に置いてある。理由は2つ:
//   - executeは3分近くかかる。dockviewのタブを切り替えるとパネルは
//     アンマウントされるので、パネル内に状態を置くと進捗が失われる
//   - 確認ダイアログはパネルの中ではなく画面全体のモーダルとして出したい
// ---------------------------------------------------------------------------

/**
 * 送る順。**ユーザーがチェックした順ではなくこの順に正規化する。**
 *
 * 2つ目以降のプラットフォームは1つ目で採番されたidへの上書きになる
 * （backendの `runUploadExecute` がそうしている）ので、順序が結果に効く。
 */
export const UPLOAD_BUILD_TARGET_ORDER: readonly UploadBuildTarget[] = [
  "Win64",
  "Android",
  "iOS",
];

/** 画面に出す名前。`Win64` のような内部名だけを見せない */
/** backend（projects/mirror.ts）が写しを揃え終えたときの行の頭。文面を変えるときは両方を変える */
const MIRROR_SYNCED_LINE = "[Mirror] 写しを揃えました";

export const UPLOAD_BUILD_TARGET_LABEL: Record<UploadBuildTarget, string> = {
  Win64: "PC (Windows)",
  Android: "Quest (Android)",
  iOS: "iOS",
};

/** チェックされたものを送る順に並べ直す */
export function sortBuildTargets(
  targets: readonly UploadBuildTarget[],
): UploadBuildTarget[] {
  return UPLOAD_BUILD_TARGET_ORDER.filter((t) => targets.includes(t));
}

export type UploadStage =
  | "idle"
  /** prepareのジョブが走っている */
  | "preparing"
  /** 確認ダイアログを出している。**ここでしか同意は取れない** */
  | "confirming"
  /** executeのジョブが走っている */
  | "executing"
  | "succeeded"
  | "failed";

/** 失敗の記録。errorCodeごとの出し分けは UploadErrorNotice が行う */
export type UploadFailure = {
  phase: "prepare" | "execute";
  /** Unityが結果JSONを書けた場合の中身（errorCode入り）。無い＝書く前に死んだ */
  result: UploadResult | null;
  /** ジョブの失敗理由（結果JSONが無い場合の唯一の手がかり） */
  reason: string;
  /** executeのとき、どのプラットフォームで失敗したか */
  buildTarget?: UploadBuildTarget;
};

type UploadContextValue = {
  /**
   * 直前の「情報だけ更新」の結果（どのアバターに送ったか）。パネルの外に置く:
   * 送ったあと Unity が起動し直す間にパネルが外され、「更新しました」が消えていたため
   */
  infoUpdate: { id: string; result: UploadResult } | null;
  setInfoUpdate: (v: { id: string; result: UploadResult } | null) => void;
  stage: UploadStage;
  /** 確認ダイアログの材料（prepareの結果） */
  prepared: UploadResult | null;
  /** 同意した時点で確定したアバター情報。ダイアログに出した内容がそのまま送られる */
  info: UploadInfo | null;
  /**
   * 同意した時点で確定したアップロード先。**送る順に正規化済み**。
   * 確認ダイアログと結果表示はこれを見る（プロジェクトの
   * アクティブビルドターゲットではなく、ユーザーが選んだもの）
   */
  buildTargets: UploadBuildTarget[];
  /**
   * executeの結果。**選んだプラットフォームの数だけ並ぶ**。
   *
   * **失敗しても捨てない。** 片方成功・片方失敗のときに
   * 「PCは上がっている」という事実を画面から読み取れなくなるため。
   */
  executed: UploadTargetOutcome[];
  failure: UploadFailure | null;
  /**
   * いま何をしているか（1行）。
   *
   * **元はジョブのログ行を全部溜めた配列だった。** ログ行はログパネルへ寄せたが、
   * 「下調べを始めます」「取りやめました」のような**ログではない案内**が
   * その中に混ざっていたので、そちらだけをここに残す
   */
  notice: string | null;
  /** API・SSEレベルの失敗（結果JSON以前の問題） */
  error: unknown;
  /**
   * いまの（直前の）下調べ・アップロードの段階。Unity のダイアログと同じく「何をしているか」を見せる。
   * 何も始めていなければ空
   */
  steps: UploadStepGroup[];
  /** 写しで上げていて、写しを揃え終えた（それより後の変更は今回のアップロードに入らない） */
  mirrored: boolean;
  /** steps が下調べのものかアップロードのものか */
  stepsPhase: "prepare" | "execute" | null;
  /** 下調べ・アップロードを始めた時刻（経過時間を出すため。ページを更新しても引き継ぐ） */
  startedAt: number | null;

  /**
   * 下調べを始める。**この時点ではVRChat側は何も変わらない**。
   *
   * `targetId`（GlobalObjectId）と `targetPath`（シーンルートからのパス）は
   * シーンにアバターが複数ある場合の指定（タスク5）。どちらも省略すると
   * Unity側が自動で選び、複数あれば `ambiguous_target` で候補を返す。
   */
  prepare: (req: PrepareReq, pre?: PreAgreement) => void;
  /**
   * ユーザーが同意文を読んで承諾した。**ここで初めて execute を投げる。**
   * confirming 以外では何もしない（プログラムからの自動同意を防ぐ）。
   */
  agreeAndExecute: () => void;
  /** 確認ダイアログを閉じる（アップロードはしない） */
  cancel: () => void;
  /** 下調べの前の確認（先に同意する）。出していなければ null */
  consent: UploadConsent | null;
  /** 下調べの前の確認を出す（Upload パネルで押した瞬間） */
  askConsent: (req: PrepareReq, targetName: string) => void;
  /** 下調べの前の確認で本人が同意した。下調べのあと、内容が同じならそのまま上げる */
  agreeConsent: () => void;
  /** 下調べの前の確認をやめる */
  declineConsent: () => void;
  /** チャットが確認のカードを出せる（出せる間は画面全体のダイアログにしない）。外す関数を返す */
  registerConsentHost: () => () => void;
  consentHosts: number;
  /** 結果表示を消して最初に戻る */
  reset: () => void;
};

export type PrepareReq = {
  scenePath?: string;
  targetId?: string;
  targetPath?: string;
  info: UploadInfo;
  /** アップロード先。1件以上。順序はここで正規化される */
  buildTargets: UploadBuildTarget[];
};

/** 下調べの前の確認。draft は分かったもの（シーンの Blueprint ID・自分のアバターの一覧）から組み立てた仮の下調べ結果 */
export type UploadConsent = {
  source: "panel" | "claude";
  /** Claude からの依頼の id（押したら受け持つ） */
  requestId?: string;
  req: PrepareReq;
  draft: UploadResult;
  modeKnown: boolean;
  remoteKnown: boolean;
  loading: boolean;
};

const UploadContext = createContext<UploadContextValue | null>(null);

/** UploadProvider の外（プロジェクト一覧の Claude パネル）では null */
export function useUploadOptional(): UploadContextValue | null {
  return useContext(UploadContext);
}

/** 下調べの前の仮の結果 */
function draftResult(req: PrepareReq, targetName: string): UploadResult {
  return {
    phase: "draft", ok: true, errorCode: "", error: "",
    scenePath: req.scenePath ?? "", targetId: req.targetId ?? "", targetName, candidates: [],
    buildTarget: "", platform: "", loggedIn: true, userDisplayName: "", canPublishAvatars: true,
    mode: "", contentKind: "avatar", blueprintId: "", agreementText: KNOWN_AGREEMENT_TEXT,
    remote: { id: "", name: "", description: "", releaseStatus: "", version: 0, updatedAt: "", thumbnailImageUrl: "", authorId: "", authorName: "", ownedByCurrentUser: true },
    uploaded: false, avatarUrl: "", version: 0, bundleBytes: 0, blueprintIdSaved: false, orphanRecordId: "",
    recordMs: 0, agreeMs: 0, buildMs: 0, uploadMs: 0, totalMs: 0,
  } as UploadResult;
}

export function useUpload(): UploadContextValue {
  const ctx = useContext(UploadContext);
  if (!ctx) {
    throw new Error("useUpload must be used within UploadProvider");
  }
  return ctx;
}

type JobOutcome = { state: "completed" | "failed"; reason?: string };

/**
 * 続けてこの回数だけジョブの状態を読めなかったら諦める。
 *
 * 見に行くのは5秒おきなので、**1分近く読めない**ということ。
 * 諦めるときも「失敗しました」とは言わない（`job.lost_track`）——
 * **VRChat側には上がっているかもしれない**ので、上げ直させてはいけない。
 */
const MAX_UNREADABLE_POLLS = 10;

/**
 * ジョブ1件をSSEで最後まで追う。
 *
 * 他のパネルと違い**失敗でもrejectしない**。アップロードは失敗しても
 * Unityが結果JSON（errorCode入り）を書いているので、状態を返して
 * 呼び出し側に結果JSONを読ませる必要があるため。
 */
function followJob(jobId: string, onLog: (line: string) => void): Promise<JobOutcome> {
  const es = new EventSource(withProject(`/api/jobs/${jobId}/logs/stream`));

  return new Promise<JobOutcome>((resolve, reject) => {
    let settled = false;
    /** SSEで受け取った最後のログ行の番号。取りこぼしの検出に使う */
    let lastIndex = -1;
    /** 続けて何回、ジョブの状態を読めなかったか（`lib/jobs.ts` と同じ考え方） */
    let unreadable = 0;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      es.close();
      window.clearInterval(poll);
      fn();
    };

    /**
     * **SSEが黙って死んでも先へ進めるための保険。**
     *
     * アップロードは1回で数分かかり、その間に**EventSourceが無言で止まることが
     * 実際に起きる**（`error` も `done` も飛ばず、ログだけが途中で止まる。
     * 張り直した接続では即座に `done` が返るので、切れているのは
     * この接続だけ）。これが起きると**ジョブは正常に終わっているのに
     * パネルが「アップロード中…」のまま永久に止まる** —— しかも
     * VRChat側にはアバターが上がっているので、ユーザーは
     * 「失敗したのか」が分からないまま上げ直してしまう。
     *
     * そこでジョブの状態そのものを定期的に見に行き、終わっていたら
     * SSEを待たずに確定させる。**進捗ログはSSEのままなので、
     * 正常時の体験は何も変わらない**（保険が働くのは壊れたときだけ）。
     *
     * **確定するときに、SSEが取りこぼした行も足す。**
     * ここで叩いている `GET /api/jobs/:id` のレスポンスにログが全部入って
     * いるので、追加のリクエストは要らない。これが無いと
     * 「切れた時点から後のログが画面に出ないまま終わる」ことになり、
     * 何が起きたのか（どのプラットフォームでどう失敗したのか）を
     * ログから追えなくなる。
     */
    const poll = window.setInterval(() => {
      void (async () => {
        try {
          // ★状態だけを見る（5秒おきにログ全文を取っていた）。終わっていたら、SSE で
          //   届いていない分のログだけをもう一度取りに行く
          const res = await fetch(`/api/jobs/${jobId}?logs=0`);
          if (!res.ok) return;
          const job = (await res.json()) as {
            state?: string;
            failedReason?: string;
          };
          if (job.state === "completed" || job.state === "failed") {
            const rest = await fetch(`/api/jobs/${jobId}?logsSince=${lastIndex + 1}`)
              .then((r) => (r.ok ? (r.json() as Promise<{ logs?: string[] }>) : { logs: [] }))
              .catch(() => ({ logs: [] as string[] }));
            finish(() => {
              // SSEが届いていた行の続きだけを足す（全部届いていれば何も足さない）
              for (const line of rest.logs ?? []) {
                onLog(line);
              }
              resolve({
                state: job.state as "completed" | "failed",
                reason: job.failedReason,
              });
            });
          }
          // 読めた（まだ走っている）。**数え直す**
          unreadable = 0;
        } catch {
          // 一時的な通信失敗はSSE側で拾えることもあるので握って続ける。
          // ただし**続くようなら諦める**（backendごと落ちている）
          unreadable += 1;
          if (unreadable >= MAX_UNREADABLE_POLLS) {
            finish(() => reject(new UiError("job.lost_track")));
          }
        }
      })();
    }, 5000);

    es.addEventListener("log", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        line: string;
        index: number;
      };
      lastIndex = data.index;
      onLog(data.line);
    });
    es.addEventListener("done", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as JobOutcome;
      finish(() => resolve(data));
    });
    // ★**接続が切れただけでは諦めない**（`lib/jobs.ts` と同じ考え方）。
    //   アップロードは1回に数分かかり、しかも**VRChat側にはもう上がっている
    //   かもしれない**。ここで「失敗」と言うと上げ直される。
    //   EventSourceは自分で張り直すし、張り直せなくても上の `poll` が
    //   状態を見に行って決着させる。**読めない状態が続いたときだけ**諦める
    es.addEventListener("error", () => {
      unreadable += 1;
      if (unreadable >= MAX_UNREADABLE_POLLS) {
        finish(() => reject(new UiError("job.lost_track")));
      }
    });
  });
}

/** ジョブの失敗の理由。コンパイルエラーで始まらなかったときは、訳してエラーの場所を出す */
function describeReason(reason: string | undefined, t: ReturnType<typeof useT>, locale: Locale): string | undefined {
  const known = knownFailureKey(reason);
  if (known) return t(known);
  const compile = compileErrorOf(reason);
  // 取り決めの形（`ub:<code>{…} 英語`。Unity 側の失敗など）が混ざっていれば訳す
  if (!compile) return reason ? localizeReason(locale, reason) : reason;
  return t(compile.more > 0 ? "job.compile_errors_more" : "job.compile_errors", compile);
}

/**
 * ページを更新しても下調べ・アップロードを追い直すための控え（プロジェクトごと）。
 *
 * ★本人の要望「Review the upload 中にページ更新などをしても、その状態を追えるようにしてほしい」。
 *   状態はこの provider の中にしか無く、更新すると最初の画面に戻り、裏では Unity が動き続けていた
 *   （もう一度押せてしまい、キューの後ろに積まれた）。ジョブの番号と、同意した中身を控えておき、
 *   開き直したらジョブを追い直す（ログは最初から届くので段階も組み立て直せる）。
 *
 * ★同意そのものは控えから作らない。控えから戻すのは「確認ダイアログを出している」状態までで、
 *   押すのは必ず本人（agreeAndExecute は confirming でしか動かない）
 */
type UploadSession =
  | {
      phase: "prepare";
      jobId: string;
      /** 送った中身。送信が届く前に更新で取り消されていたら、同じ番号で送り直す（読み取りだけなので安全） */
      request: UploadPrepareRequest;
      info: UploadInfo;
      buildTargets: UploadBuildTarget[];
      startedAt: number;
      /** 下調べの前に本人が同意した内容（あれば、結果がこのとおりならそのまま上げる） */
      pre?: PreAgreement;
    }
  | { phase: "confirming"; prepared: UploadResult; info: UploadInfo; buildTargets: UploadBuildTarget[]; savedAt: number }
  | {
      /** 同意済みのアップロードを backend が進めている（upload-flows.ts）。画面は様子を見るだけ */
      phase: "flow";
      flowId: string;
      info: UploadInfo;
      buildTargets: UploadBuildTarget[];
      thumbnail: boolean;
      startedAt: number;
    }
  | {
      phase: "execute";
      jobId: string;
      prepared: UploadResult;
      info: UploadInfo;
      buildTargets: UploadBuildTarget[];
      thumbnail: boolean;
      startedAt: number;
    };

/** 確認ダイアログを出したまま離れて、これより経ってから開き直したら戻さない（下調べの結果が古い） */
const CONFIRMING_TTL_MS = 30 * 60 * 1000;

/** 試しの印（localStorage の unibridge.upload.dryRun が "1"）。流れを確かめるときだけ立てる */
function readDryRun(): boolean {
  try {
    return localStorage.getItem("unibridge.upload.dryRun") === "1";
  } catch {
    return false;
  }
}

function sessionKey(projectId: string): string {
  return `unibridge.upload.session.${projectId}`;
}

function readSession(projectId: string): UploadSession | null {
  try {
    const raw = localStorage.getItem(sessionKey(projectId));
    return raw ? (JSON.parse(raw) as UploadSession) : null;
  } catch {
    return null;
  }
}

function writeSession(projectId: string, session: UploadSession | null): void {
  try {
    if (session) localStorage.setItem(sessionKey(projectId), JSON.stringify(session));
    else localStorage.removeItem(sessionKey(projectId));
  } catch {
    // 控えられなくても、この画面の中では追える
  }
}

/**
 * 画面が決めるジョブの番号。送る前に控えに書くので、送信が届く前に更新しても番号で追える。
 * ★crypto.randomUUID は http（localhost 以外）では使えないので自前で作る
 */
function newRequestId(): string {
  return `ub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Claude などから頼まれたアップロードを受け持っているとき、その番号と、受け持った画面の目印。
 * ページを更新しても段階を知らせ続けられるよう控える（下調べ・アップロードの控えと同じく同じブラウザだけ）
 */
type HandledRequest = { id: string; client: string };

function handledKey(projectId: string): string {
  return `unibridge.upload.asked.${projectId}`;
}

function readHandled(projectId: string): HandledRequest | null {
  try {
    const raw = localStorage.getItem(handledKey(projectId));
    return raw ? (JSON.parse(raw) as HandledRequest) : null;
  } catch {
    return null;
  }
}

function writeHandled(projectId: string, v: HandledRequest | null): void {
  try {
    if (v) localStorage.setItem(handledKey(projectId), JSON.stringify(v));
    else localStorage.removeItem(handledKey(projectId));
  } catch {
    // 控えられなくても、この画面の中では知らせられる
  }
}

/** 依頼の主に返す結果（プラットフォームごと。長い原文やログは入れない） */
function summarizeOutcomes(outcomes: UploadTargetOutcome[]): unknown[] {
  return outcomes.map(({ buildTarget, result }) => ({
    buildTarget,
    ok: result?.ok === true,
    errorCode: result?.errorCode || undefined,
    error: result?.error || undefined,
    mode: result?.mode,
    avatarId: result?.blueprintId || undefined,
    avatarName: result?.avatarName || result?.targetName || undefined,
    version: result?.version,
    bundleBytes: result?.bundleBytes,
    issues: result?.validationIssues?.map((i) => i.text) ?? result?.logIssues,
    // ビルドで焼いたアバターの点検（効かないメニュー・bit 数・動かす先の無いアニメーション）
    ...(result?.audit?.issues?.length ? { audit: result.audit.issues.map((i) => `${i.severity}: ${i.message}`) } : {}),
  }));
}

/** 控えのジョブが backend に見当たらないとき、送り直してよい期間（下調べだけ。古いものは捨てる） */
const RESEND_TTL_MS = 10 * 60 * 1000;

/** 終わった下調べ・アップロードの結果を、開き直したときに出し直す期間 */
const FINISHED_TTL_MS = 60 * 60 * 1000;

/**
 * 控えのジョブの様子。
 *   - "follow": 追い直す（走っている・待っている・終わってまだ新しい）
 *   - "missing": backend に無い（送信が届く前に更新で取り消された／終わって消された）
 *   - "stale": 終わってから時間が経った（出し直さない）
 */
async function sessionJobStatus(jobId: string, startedAt: number): Promise<"follow" | "missing" | "stale"> {
  try {
    const res = await fetch(`/api/jobs/${jobId}`);
    if (res.status === 404) return "missing";
    if (!res.ok) return "follow";
    const job = (await res.json()) as { state?: string };
    const finished = job.state === "completed" || job.state === "failed";
    return finished && Date.now() - startedAt > FINISHED_TTL_MS ? "stale" : "follow";
  } catch {
    // 繋がらないだけかもしれない。追い直してみる（読めなければ followJob が諦める）
    return "follow";
  }
}


// ---------------------------------------------------------------------------
// どの画面に確認を出すか（backend の upload-requests.ts）。画面は最後に触られた時刻と機器を名乗る
// ---------------------------------------------------------------------------
let lastInput = Date.now();
if (typeof window !== "undefined") {
  const mark = () => {
    lastInput = Date.now();
  };
  for (const ev of ["pointerdown", "keydown", "wheel", "touchstart"]) window.addEventListener(ev, mark, { capture: true, passive: true });
}
function lastInputAt(): number {
  return lastInput;
}
/** 「iPhone の Safari」のような機器の名前（Claude が利用者に、確認がどこに出たかを伝える） */
export function deviceLabel(): string {
  const ua = navigator.userAgent;
  const device = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Windows/.test(ua)
          ? "Windows"
          : /Macintosh/.test(ua)
            ? "Mac"
            : /Linux/.test(ua)
              ? "Linux"
              : "unknown device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) || /CriOS/.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "browser";
  return `${device} ${browser}`;
}

export function UploadProvider({ projectId, children }: { projectId: string; children: React.ReactNode }) {
  const { t, locale } = useLocale();
  const { getPose: getPreviewPose } = useAutoPreview();
  const [stage, setStage] = useState<UploadStage>("idle");
  const [prepared, setPrepared] = useState<UploadResult | null>(null);
  const [info, setInfo] = useState<UploadInfo | null>(null);
  const [infoUpdate, setInfoUpdate] = useState<{ id: string; result: UploadResult } | null>(null);
  const [buildTargets, setBuildTargets] = useState<UploadBuildTarget[]>(["Win64"]);
  const [executed, setExecuted] = useState<UploadTargetOutcome[]>([]);
  const [failure, setFailure] = useState<UploadFailure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  /** いま追っているジョブのログ行（段階を組み立てるため。ページを更新したら最初から届き直す） */
  const [jobLines, setJobLines] = useState<readonly string[]>([]);
  /** 段階を出しているのは下調べかアップロードか */
  const [phase, setPhase] = useState<"prepare" | "execute" | null>(null);
  /** アップロードのジョブの中でサムネイルを撮り直すか（段階の一覧に出す） */
  const [thumbnail, setThumbnail] = useState(false);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  /** 下調べの前の確認（先に同意する） */
  const [consent, setConsent] = useState<UploadConsent | null>(null);
  const consentRef = useRef<UploadConsent | null>(null);
  useEffect(() => {
    consentRef.current = consent;
  }, [consent]);
  /** チャットの Claude パネルが確認のカードを出せる数（0 なら画面全体のダイアログで出す） */
  const [consentHosts, setConsentHosts] = useState(0);
  const registerConsentHost = useCallback(() => {
    setConsentHosts((n) => n + 1);
    return () => setConsentHosts((n) => n - 1);
  }, []);

  // stageのsetStateの反映を待たずに二重投入を弾く（連打対策）。
  // executeは押し間違いがそのままVRChatへの書き込みになるので、
  // 「たぶん大丈夫」ではなく確実に1回に絞る
  const busyRef = useRef(false);
  /** アップロードの仕事を始めてから終わるまで（開き直しの処理が busyRef を外さないように） */
  const executingRef = useRef(false);

  /**
   * ジョブのログ行1件。
   *
   * **画面に出すためではなく、段階を組み立てるために溜めている**（`lib/upload-steps.ts`）。
   * 行そのものはbackendが集約バスへ流していて、ログパネルで読める。
   * 段階はUnity側が `[UnibridgeUpload]` の行として出すので、ここを外すと段階が進まなくなる
   */
  const onJobLog = useCallback((line: string) => {
    // 段階に関わる行だけを溜める（数千行を毎回写し・照らし直さない）
    setJobLines((prev) => appendStepLine(prev, line));
  }, []);

  /** 下調べのジョブを最後まで追って、確認ダイアログか失敗へ進める（ページを更新したあとも使う） */
  const runExecuteRef = useRef<(target: UploadResult, info: UploadInfo, targets: UploadBuildTarget[]) => void>(() => {});
  const followPrepare = useCallback(async (jobId: string, reqInfo: UploadInfo, targets: UploadBuildTarget[], pre?: PreAgreement): Promise<void> => {
    let go: UploadResult | null = null;
    try {
      const outcome = await followJob(jobId, onJobLog);
      const result = await fetchUploadResult("prepare").catch(() => null);

      // ★失敗しても控えは残す。開き直したときも、どこで止まったか・なぜかを出し直す
      if (!result) {
        setFailure({
          phase: "prepare",
          result: null,
          reason: describeReason(outcome.reason, t, locale) ?? t("upload.no_result"),
        });
        setStage("failed");
        return;
      }
      if (!result.ok) {
        setFailure({ phase: "prepare", result, reason: result.error });
        setStage("failed");
        return;
      }

      // 先に同意した内容のとおりなら、確認ダイアログを出さずに上げる（下の finally のあと）。
      // ★ここで return すると、finally のあとの「上げる」行まで飛ばしてしまい、同意どおりのときに限って
      //   「下調べ中」のまま止まっていた（2026-11-14、Galaxy の kite で salt-avatar）
      if (pre && preAgreementHolds(result, pre, reqInfo)) {
        go = result;
        setPrepared(result);
      } else {
        writeSession(projectId, { phase: "confirming", prepared: result, info: reqInfo, buildTargets: targets, savedAt: Date.now() });
        setPrepared(result);
        if (pre) setNotice(t("upload.notice.reconfirm"));
        setStage("confirming");
      }
    } catch (e) {
      writeSession(projectId, null);
      setError(e);
      setStage("failed");
    } finally {
      busyRef.current = false;
    }
    if (go) runExecuteRef.current(go, reqInfo, targets);
  }, [onJobLog, t, projectId]);

  const prepare = useCallback(
    (req: PrepareReq, pre?: PreAgreement) => {
      if (busyRef.current) return;
      const targets = sortBuildTargets(req.buildTargets);
      // 呼び出し側（パネル）が0件では押せないようにしているが、ここでも止める。
      // 0件のまま通すとAPIのzod（min(1)）で落ちるだけで理由が出ない
      if (targets.length === 0) return;
      busyRef.current = true;

      void (async () => {
        setStage("preparing");
        setPrepared(null);
        setExecuted([]);
        setFailure(null);
        setError(null);
        // 同意ダイアログに出す内容はここで確定させる。ダイアログを開いてから
        // 入力欄をいじられると「確認した内容」と「送る内容」がずれるため
        setInfo(req.info);
        setBuildTargets(targets);
        setNotice(t("upload.notice.preparing"));

        const now = Date.now();
        setPhase("prepare");
        setJobLines([]);
        setStartedAt(now);
        try {
          // ★番号を決めて控えてから送る。Unity の起動中は、ブラウザが送信を待たせる（同じ相手への接続は
          //   6本まで）ことがあり、その間に更新すると送信ごと消えて、画面は何も無い状態に戻っていた
          const request: UploadPrepareRequest = {
            requestId: newRequestId(),
            scenePath: req.scenePath,
            targetId: req.targetId,
            targetPath: req.targetPath,
          };
          writeSession(projectId, {
            phase: "prepare",
            jobId: request.requestId!,
            request,
            info: req.info,
            buildTargets: targets,
            startedAt: now,
            ...(pre ? { pre } : {}),
          });
          const job = await submitUploadPrepare(request);
          await followPrepare(job.id, req.info, targets, pre);
        } catch (e) {
          writeSession(projectId, null);
          setError(e);
          setStage("failed");
          busyRef.current = false;
        }
      })();
    },
    [followPrepare, projectId, t],
  );


  /** アップロードのジョブを最後まで追って、結果を読む（ページを更新したあとも使う） */
  const followExecute = useCallback(async (jobId: string, targets: UploadBuildTarget[]): Promise<void> => {
    try {
      const outcome = await followJob(jobId, onJobLog);

      // **選んだ全プラットフォーム分を読む。** 結果はターゲットごとに
      // 別ファイルで、backendが実行前に全部消しているので、
      // 404 = 「このターゲットは結果を書かなかった」が今回の実行について言える
      const results: UploadTargetOutcome[] = [];
      for (const buildTarget of targets) {
        const result = await fetchUploadResult("execute", buildTarget).catch(
          () => null,
        );
        results.push({ buildTarget, result });
      }
      setExecuted(results);
      // ★終わっても控えは残す（「最初に戻る」か次の下調べで消える）。終わった直後にページを更新すると、
      //   結果が消えて何も出ない画面に戻っていた（本人の報告。アップロードは済んでいた）

      // 最初に失敗したものを失敗として出す（それ以降は実行されていない）
      const failed = results.find((r) => !r.result?.ok);
      if (failed) {
        setFailure({
          phase: "execute",
          result: failed.result,
          reason:
            failed.result?.error ??
            describeReason(outcome.reason, t, locale) ??
            t("upload.failed"),
          buildTarget: failed.buildTarget,
        });
        setStage("failed");
        return;
      }

      setStage("succeeded");
    } catch (e) {
      // ★控えは消さない。追えなくなっただけで、VRChat 側には上がっているかもしれない
      //   （開き直せばまた追える）
      setError(e);
      setStage("failed");
    } finally {
      busyRef.current = false;
      executingRef.current = false;
    }
  }, [onJobLog, t]);

  /** 本人が同意した（確認ダイアログか、下調べの前の確認で）ものを上げる。呼ぶのは同意の経路だけ */
  const runExecute = useCallback((target: UploadResult, info: UploadInfo | null, targets: UploadBuildTarget[]) => {
    if (busyRef.current) return;
    busyRef.current = true;
    executingRef.current = true;
    const overwrite = target.mode === "overwrite";

    const platforms = targets
      .map((bt) => UPLOAD_BUILD_TARGET_LABEL[bt])
      .join(t("upload.platform_join"));
    // 1プラットフォームあたり約3分。2つ選べばその分だけ伸びる（backendが
    // Unityを1プラットフォームにつき1回起動するため）
    const estimate = t("upload.estimate", { minutes: targets.length * 3 });

    void (async () => {
      setStage("executing");
      setFailure(null);
      setError(null);
      const now = Date.now();
      const capture = !info?.thumbnailPath && !info?.keepThumbnail;
      setPhase("execute");
      setJobLines([]);
      setStartedAt(now);
      setThumbnail(capture);
      const session = {
        phase: "execute" as const,
        prepared: target,
        info: info ?? {},
        buildTargets: targets,
        thumbnail: capture,
        startedAt: now,
      };
      setNotice(
        overwrite
          ? t("upload.notice.overwrite", {
              name: target.remote.name,
              platforms,
              estimate,
            })
          : t("upload.notice.create", { platforms, estimate }),
      );

      try {
        // 対象はprepareの結果をそのまま使う（自動選択でもtargetIdは必ず埋まっている）。
        // 確認したものと違うアバターを上げないための固定
        // ★番号を決めて控えてから送る（下調べと同じ）。ただし届いていなかったときに送り直すことはしない
        //   （終わったジョブが消された後かもしれず、二重に上がりうる）
        const requestId = newRequestId();
        writeSession(projectId, { ...session, jobId: requestId });
        const job = await submitUploadExecute({
          requestId,
          scenePath: target.scenePath || undefined,
          targetId: target.targetId || undefined,
          buildTargets: targets,
          agreed: true,
          // ★サムネイルが「Scene の絵」なら、上げる直前に今の視点で撮り直す。最後に撮った絵を
          //   そのまま使っていたので、撮り直さずにシーンを変えたあと（API や Claude での変更など）は
          //   古い絵が上がった（ギズモの試しで傾けた Plum がサムネイルになった）。
          // ★撮るのはアップロードのジョブの中。画面で別のジョブとして撮ってから送っていたら、
          //   その間（常駐の起動で数十秒）にページを更新するとジョブがまだ無く、追い直せなかった
          ...(capture ? { captureThumbnail: true, thumbnailPose: getPreviewPose() ?? undefined } : {}),
          ...(overwrite
            ? { allowOverwrite: true, expectedBlueprintId: target.blueprintId }
            : {}),
          info: info ?? undefined,
        });

        await followExecute(job.id, targets);
      } catch (e) {
        writeSession(projectId, null);
        setError(e);
        setStage("failed");
        busyRef.current = false;
        executingRef.current = false;
      }
    })();
  }, [t, getPreviewPose, projectId, followExecute]);
  useEffect(() => {
    runExecuteRef.current = runExecute;
  }, [runExecute]);

  const agreeAndExecute = useCallback(() => {
    // 「confirming である」＝確認ダイアログが出ていて、ユーザーがそこで
    // 押した、ということ。この条件を外すと自動同意の経路ができてしまう
    if (stage !== "confirming" || !prepared || busyRef.current) return;
    runExecute(prepared, info, buildTargets);
  }, [stage, prepared, info, buildTargets, runExecute]);

  /**
   * 同意済みのアップロードの様子を、終わるか聞き直しになるまで追う。進めるのは backend
   * （画面を閉じても止まらない。開き直したらここから追い直す）
   */
  const followFlow = useCallback(
    async (flowId: string, flowInfo: UploadInfo, targets: UploadBuildTarget[], capture: boolean, startedAt: number): Promise<void> => {
      try {
        for (;;) {
          const f = await fetchUploadFlow(flowId).catch((e: unknown) =>
            e instanceof ApiError && e.status === 404 ? ("missing" as const) : null,
          );
          if (f === null) {
            await new Promise((r) => setTimeout(r, 3000));
            continue;
          }
          if (f === "missing") {
            // backend が起動し直して進行が消えた。VRChat 側に上がりかけているかもしれないので、上げ直させない
            writeSession(projectId, null);
            setError(new UiError("upload.flow_lost"));
            setStage("failed");
            return;
          }
          if (f.state === "preparing") {
            setPhase("prepare");
            setStage("preparing");
            // 追い直すと仕事のログが頭から届くので、溜めた行を空にしてから追う（二重に数えない）
            setJobLines([]);
            await followJob(f.prepareJobId, onJobLog);
            await new Promise((r) => setTimeout(r, 1500));
            continue;
          }
          if (f.state === "confirming" && f.prepared) {
            writeSession(projectId, { phase: "confirming", prepared: f.prepared, info: flowInfo, buildTargets: targets, savedAt: Date.now() });
            setPrepared(f.prepared);
            setNotice(t("upload.notice.reconfirm"));
            setStage("confirming");
            return;
          }
          if (f.executeJobId && (f.state === "executing" || f.state === "succeeded" || f.state === "failed")) {
            if (f.prepared) {
              setPrepared(f.prepared);
              // ここからは今までのアップロードと同じ控えにする（backend が進行を忘れたあとも、仕事の番号で追い直せる）
              writeSession(projectId, {
                phase: "execute",
                jobId: f.executeJobId,
                prepared: f.prepared,
                info: flowInfo,
                buildTargets: targets,
                thumbnail: capture,
                startedAt,
              });
            }
            setPhase("execute");
            setJobLines([]);
            setThumbnail(capture);
            setStartedAt(startedAt);
            // 案内も「アップロード中」に替える（下調べの案内のまま残っていた）
            {
              const platforms = targets.map((bt) => UPLOAD_BUILD_TARGET_LABEL[bt]).join(t("upload.platform_join"));
              const estimate = t("upload.estimate", { minutes: targets.length * 3 });
              setNotice(
                f.prepared?.mode === "overwrite"
                  ? t("upload.notice.overwrite", { name: f.prepared.remote.name, platforms, estimate })
                  : t("upload.notice.create", { platforms, estimate }),
              );
            }
            setStage("executing");
            executingRef.current = true;
            busyRef.current = true;
            await followExecute(f.executeJobId, targets);
            return;
          }
          if (f.state === "failed") {
            setFailure({ phase: "prepare", result: f.prepared ?? null, reason: f.message ?? t("upload.no_result") });
            setStage("failed");
            return;
          }
          await new Promise((r) => setTimeout(r, 2000));
        }
      } catch (e) {
        setError(e);
        setStage("failed");
      } finally {
        if (!executingRef.current) busyRef.current = false;
      }
    },
    [projectId, onJobLog, t, followExecute],
  );

  /** 本人の同意（下調べの前の確認）を backend に渡し、下調べからアップロードまで backend に進めてもらう */
  const startFlow = useCallback(
    (req: PrepareReq, pre: PreAgreement, requestId?: string) => {
      if (busyRef.current) return;
      const targets = sortBuildTargets(req.buildTargets);
      if (targets.length === 0) return;
      busyRef.current = true;
      void (async () => {
        const now = Date.now();
        const capture = !req.info.thumbnailPath && !req.info.keepThumbnail;
        const flowId = newRequestId();
        setStage("preparing");
        setPrepared(null);
        setExecuted([]);
        setFailure(null);
        setError(null);
        setInfo(req.info);
        setBuildTargets(targets);
        setNotice(t("upload.notice.preparing"));
        setPhase("prepare");
        setJobLines([]);
        setStartedAt(now);
        // ★番号を決めて控えてから送る（送信中に更新しても、同じ番号で追い直せる）
        writeSession(projectId, { phase: "flow", flowId, info: req.info, buildTargets: targets, thumbnail: capture, startedAt: now });
        try {
          await startUploadFlow({
            prepareJobId: flowId,
            ...(requestId ? { requestId } : {}),
            scenePath: req.scenePath,
            targetId: req.targetId,
            targetPath: req.targetPath,
            buildTargets: targets,
            info: req.info,
            pre,
            agreed: true,
            // 試し（この端末の localStorage に unibridge.upload.dryRun=1 があるときだけ）。アップロードの代わりに
            // ビルドだけを走らせ、同意から最後までの流れを VRChat に書かずに確かめる
            ...(readDryRun() ? { dryRun: true } : {}),
            captureThumbnail: capture,
            ...(capture ? { thumbnailPose: getPreviewPose() ?? undefined } : {}),
          });
        } catch (e) {
          writeSession(projectId, null);
          setError(e);
          setStage("failed");
          busyRef.current = false;
          return;
        }
        await followFlow(flowId, req.info, targets, capture, now);
      })();
    },
    [projectId, t, getPreviewPose, followFlow],
  );

  const cancel = useCallback(() => {
    // 承諾せずに閉じた場合。prepareは何も採番していないので後始末は要らない。
    //
    // **prepared は消さない。** 上書きのときにパネルが「リモートの現在値」を
    // 見せて入力欄へ取り込ませるため（タスク5）。stageがidleに落ちるので
    // ダイアログは閉じるし、agreeAndExecute は confirming でしか動かないので、
    // 残っている prepared が勝手にアップロードに使われることはない
    setStage("idle");
    setNotice(t("upload.notice.cancelled"));
    writeSession(projectId, null);
  }, [t, projectId]);

  const reset = useCallback(() => {
    if (busyRef.current) return;
    setStage("idle");
    setPrepared(null);
    setExecuted([]);
    setFailure(null);
    setError(null);
    setNotice(null);
    setPhase(null);
    setJobLines([]);
    setStartedAt(null);
    writeSession(projectId, null);
  }, [projectId]);

  // ★開き直したら、控えてあった下調べ・アップロードを追い直す（ページの更新・別のタブで開いた直後）
  const resumedRef = useRef(false);
  useEffect(() => {
    if (resumedRef.current) return;
    resumedRef.current = true;
    const session = readSession(projectId);
    if (!session) return;
    busyRef.current = true;
    void (async () => {
      try {
        if (session.phase === "flow") {
          setInfo(session.info);
          setBuildTargets(session.buildTargets);
          setStartedAt(session.startedAt);
          setNotice(t("upload.notice.preparing"));
          setStage("preparing");
          setPhase("prepare");
          await followFlow(session.flowId, session.info, session.buildTargets, session.thumbnail, session.startedAt);
          return;
        }
        if (session.phase === "confirming") {
          // 下調べは済んでいて、同意を待っていた。古すぎる結果では出さない（送り先が変わっているかもしれない）
          if (Date.now() - session.savedAt > CONFIRMING_TTL_MS) {
            writeSession(projectId, null);
            return;
          }
          setInfo(session.info);
          setBuildTargets(session.buildTargets);
          setPrepared(session.prepared);
          setStage("confirming");
          return;
        }
        const jobId = session.jobId;
        // ★jobId が無い控え（前の版が撮影の間に書いていたもの）は追えないので捨てる
        if (!jobId) {
          writeSession(projectId, null);
          return;
        }
        // 先に「追っている」状態を出す（送り直しも、ブラウザに待たされることがあるので）
        const showFollowing = () => {
          setInfo(session.info);
          setBuildTargets(session.buildTargets);
          setStartedAt(session.startedAt);
          setJobLines([]);
          if (session.phase === "prepare") {
            setPhase("prepare");
            setStage("preparing");
            setNotice(t("upload.notice.preparing"));
          } else {
            setPhase("execute");
            setPrepared(session.prepared);
            setThumbnail(session.thumbnail);
            setStage("executing");
          }
        };
        const status = await sessionJobStatus(jobId, session.startedAt);
        if (status === "stale") {
          writeSession(projectId, null);
          return;
        }
        if (status === "missing") {
          const young = Date.now() - session.startedAt < RESEND_TTL_MS;
          if (session.phase === "prepare" && young && session.request) {
            // 送信が届く前に更新で取り消された。下調べは読み取りだけなので、同じ番号で送り直す
            // （届いていたなら同じジョブが返るだけで、2つにはならない）
            showFollowing();
            try {
              await submitUploadPrepare(session.request);
            } catch (e) {
              writeSession(projectId, null);
              setError(e);
              setStage("failed");
              return;
            }
          } else if (session.phase === "execute" && young) {
            // アップロードは送り直さない。届かなかったなら、まだ何も始まっていないので確認ダイアログに戻す
            setInfo(session.info);
            setBuildTargets(session.buildTargets);
            setPrepared(session.prepared);
            setStage("confirming");
            writeSession(projectId, { phase: "confirming", prepared: session.prepared, info: session.info, buildTargets: session.buildTargets, savedAt: Date.now() });
            return;
          } else {
            writeSession(projectId, null);
            return;
          }
        } else {
          showFollowing();
        }
        if (session.phase === "prepare") await followPrepare(jobId, session.info, session.buildTargets, session.pre);
        else await followExecute(jobId, session.buildTargets);
      } finally {
        // 追い直した下調べがそのままアップロードを始めたときは外さない（多重に始めない）
        if (!executingRef.current) busyRef.current = false;
      }
    })();
  }, [projectId, t, followPrepare, followExecute, followFlow]);

  // ---------------------------------------------------------------------------
  // ★Claude などから頼まれたアップロード。見えている画面が受け持ち、いつもの下調べを始めて
  //   確認ダイアログを出す。**同意は本人がダイアログで押す**（ここから agreeAndExecute は呼ばない）。
  //   段階が変わるたびに backend へ知らせ、頼んだ側はそれを読んで結果を受け取る
  // ---------------------------------------------------------------------------
  const clientId = useMemo(() => newRequestId(), []);
  const handledRef = useRef<HandledRequest | null>(null);
  const reportedRef = useRef<string | null>(null);
  const setHandled = useCallback(
    (v: HandledRequest | null) => {
      handledRef.current = v;
      reportedRef.current = null;
      writeHandled(projectId, v);
    },
    [projectId],
  );
  // 開き直したら、受け持っていた依頼を引き継ぐ（下調べ・アップロードの追い直しと同じく）。
  // 知らせるのは段階が動いてから（開いた直後の「何もしていない」を取りやめと取り違えない）
  useEffect(() => {
    handledRef.current = readHandled(projectId);
    reportedRef.current = null;
  }, [projectId]);
  /**
   * 下調べの前の確認を出す。新規か上書きか・上書き先を、Unity を起動し直さずに分かる範囲で調べる
   * （シーンの Blueprint ID は常駐の Unity から、名前・版は前に取った自分のアバターの一覧から）
   */
  const openConsent = useCallback((req: PrepareReq, targetName: string, source: "panel" | "claude", requestId?: string) => {
    const base: UploadConsent = {
      source,
      requestId,
      req: { ...req, buildTargets: sortBuildTargets(req.buildTargets) },
      draft: draftResult(req, targetName),
      modeKnown: false,
      remoteKnown: false,
      loading: !!req.targetId,
    };
    setConsent(base);
    if (!req.targetId) return;
    void (async () => {
      const bp = await fetchBlueprint(req.targetId!, req.scenePath).catch(() => null);
      const list = await fetchMyAvatars().catch(() => null);
      const next: UploadConsent = { ...base, loading: false, draft: { ...base.draft } };
      if (list?.userDisplayName) next.draft.userDisplayName = list.userDisplayName;
      if (bp) {
        next.modeKnown = true;
        if (bp.found && bp.blueprintId) {
          next.draft.mode = "overwrite";
          next.draft.blueprintId = bp.blueprintId;
          // 今の情報を VRChat に問い合わせる。取れなければ自分のアバターの一覧の控えで出す
          const live = await fetchRemoteAvatar(bp.blueprintId).catch(() => null);
          if (live?.ok && live.remote) {
            next.remoteKnown = true;
            next.draft.remote = live.remote;
            if (live.userDisplayName) next.draft.userDisplayName = live.userDisplayName;
          }
          const remote = next.remoteKnown ? null : list?.avatars.find((a) => a.id === bp.blueprintId);
          if (remote) {
            next.remoteKnown = true;
            next.draft.remote = {
              ...next.draft.remote,
              id: remote.id,
              name: remote.name,
              description: remote.description,
              releaseStatus: remote.releaseStatus,
              version: remote.version,
              updatedAt: remote.updatedAt,
            };
          }
        } else next.draft.mode = "create";
      }
      setConsent((c) => (c && c.source === base.source && c.requestId === base.requestId && c.req === base.req ? next : c));
    })();
  }, []);

  const askConsent = useCallback(
    (req: PrepareReq, targetName: string) => {
      if (busyRef.current) return;
      openConsent(req, targetName, "panel");
    },
    [openConsent],
  );

  const agreeConsent = useCallback(() => {
    const c = consentRef.current;
    if (!c || c.loading || busyRef.current) return;
    const pre: PreAgreement = {
      agreementText: c.draft.agreementText,
      mode: c.modeKnown ? (c.draft.mode as "create" | "overwrite") : null,
      blueprintId: c.draft.blueprintId || null,
      remote: c.remoteKnown ? { name: c.draft.remote.name, version: c.draft.remote.version } : null,
      claude: c.source === "claude",
    };
    setConsent(null);
    void (async () => {
      if (c.source === "claude" && c.requestId) {
        // 押した画面が受け持つ（別の画面で先に押されていたら断られる）
        const claimed = await claimUploadRequest(c.requestId, clientId, deviceLabel(), true).catch(() => null);
        if (!claimed) {
          setNotice(t("upload.consent.taken"));
          return;
        }
        setHandled({ id: c.requestId, client: clientId });
      }
      startFlow(c.req, pre, c.source === "claude" ? c.requestId : undefined);
    })();
  }, [clientId, setHandled, startFlow, t]);

  const declineConsent = useCallback(() => {
    const c = consentRef.current;
    if (!c) return;
    setConsent(null);
    setNotice(t("upload.notice.cancelled"));
    if (c.source === "claude" && c.requestId) void declineUploadRequest(c.requestId).catch(() => {});
  }, [t]);
  const openConsentRef = useRef(openConsent);
  useEffect(() => {
    openConsentRef.current = openConsent;
  });

  const stageRef = useRef(stage);
  const prepareRef = useRef(prepare);
  const cancelRef = useRef(cancel);
  useEffect(() => {
    stageRef.current = stage;
    prepareRef.current = prepare;
    cancelRef.current = cancel;
  });

  useEffect(() => {
    let running = false;
    const tick = async () => {
      if (running || document.visibilityState !== "visible") return;
      running = true;
      try {
        const handled = handledRef.current;
        if (handled) {
          if (stageRef.current === "preparing" || stageRef.current === "executing") return;
          const r = await fetchUploadRequest(handled.id).catch((e: unknown) =>
            e instanceof ApiError && e.status === 404 ? ("missing" as const) : null,
          );
          if (r === null) return;
          // 頼んだ側がやめた・backend が起動し直して依頼が消えた。確認を待っていたらダイアログを閉じる
          if (r === "missing" || ["cancelled", "expired", "succeeded", "failed"].includes(r.status)) {
            setHandled(null);
            if (stageRef.current === "confirming") cancelRef.current();
          }
          return;
        }
        const st = stageRef.current;
        const label = deviceLabel();
        const r = await fetchActiveUploadRequest({ client: clientId, lastInputAt: lastInputAt(), label }).catch(() => null);
        const shown = consentRef.current?.source === "claude" ? consentRef.current : null;
        // ★Claude からの依頼は、受け持たずに確認のカードを出す（そのプロジェクトのどの画面にも出る）。
        //   本人が押した画面が受け持って下調べを始める（以前は見えている画面が受け持ってすぐ下調べを始め、
        //   本人の見ていない画面に確認が出て止まった）
        if (!r || r.status !== "pending" || r.projectId !== projectId) {
          if (shown) setConsent(null);
          return;
        }
        if (shown?.requestId === r.id) return;
        // 古い版のまま開いている画面は、依頼を受け持たない（読み込み直してもらう）
        if (isStaleBuild()) return;
        if (busyRef.current || consentRef.current || st === "preparing" || st === "confirming" || st === "executing") return;
        openConsentRef.current(
          {
            scenePath: r.scenePath,
            targetId: r.targetId,
            targetPath: r.targetPath,
            info: r.info ?? {},
            buildTargets: r.buildTargets,
          },
          r.targetName ?? r.targetPath ?? "",
          "claude",
          r.id,
        );
      } finally {
        running = false;
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 3000);
    return () => window.clearInterval(id);
  }, [projectId, clientId, setHandled]);

  // 段階が変わったら、頼んだ側へ知らせる
  useEffect(() => {
    const handled = handledRef.current;
    if (!handled) return;
    let status: string;
    let message: string | undefined;
    let results: unknown[] | undefined;
    if (stage === "preparing") status = "preparing";
    else if (stage === "confirming") {
      // 新規作成は名前が要る（ダイアログで押せない）。頼んだ側に名前を付けて頼み直してもらう
      if (prepared && prepared.mode !== "overwrite" && !info?.name?.trim()) {
        status = "failed";
        message = "This avatar is new on VRChat, so it needs a name. Ask again with a name.";
      } else if (prepared && prepared.mode === "overwrite" && prepared.remote?.releaseStatus === "public") {
        // ★公開中のアバターは Claude から上書きさせない（他の人が今使っている物を、確かめきれない変更で
        //   置き換えない）。本人が Upload パネルから上げる（2026-11-13。TunaSync の Unity MCP と同じ決まり）
        status = "failed";
        message =
          "This avatar is public on VRChat. unibridge does not let Claude overwrite a public avatar. " +
          "Tell the user to upload it themselves from the Upload panel, or to make it private first.";
      } else if (prepared && prepared.mode === "overwrite" && prepared.remote && !prepared.remote.ownedByCurrentUser) {
        status = "failed";
        message = "This avatar belongs to another VRChat account. Ask the user what to do.";
      } else status = "confirming";
    } else if (stage === "executing") status = "executing";
    else if (stage === "succeeded") {
      status = "succeeded";
      results = summarizeOutcomes(executed);
    } else if (stage === "failed") {
      status = "failed";
      results = executed.length ? summarizeOutcomes(executed) : undefined;
      const r = failure?.result;
      message =
        [failure?.phase, r?.errorCode, failure?.reason, ...(r?.validationIssues?.map((i) => i.text) ?? r?.logIssues ?? [])]
          .filter(Boolean)
          .join(" / ") || (error instanceof Error ? error.message : error ? String(error) : "failed");
    } else {
      // 確認ダイアログを閉じたときだけ（開き直した直後の「何もしていない」は知らせない）
      if (reportedRef.current !== "confirming") return;
      status = "cancelled";
      message = "The user closed the upload confirmation without uploading.";
    }
    if (reportedRef.current === status) return;
    reportedRef.current = status;
    void reportUploadRequest(handled.id, { client: handled.client, status, message, results }).catch(() => {});
    const final = status === "succeeded" || status === "failed" || status === "cancelled";
    if (final) {
      setHandled(null);
      if (stage === "confirming") cancelRef.current();
    }
  }, [stage, prepared, info, executed, failure, error, setHandled]);

  const steps = useMemo<UploadStepGroup[]>(() => {
    if (phase === "prepare") return prepareSteps(jobLines, stage !== "preparing");
    if (phase === "execute")
      return executeSteps(jobLines, buildTargets, {
        thumbnail,
        finished: stage !== "executing",
      });
    return [];
  }, [phase, jobLines, buildTargets, thumbnail, stage]);

  const mirrored = useMemo(() => jobLines.some((l) => l.startsWith(MIRROR_SYNCED_LINE)), [jobLines]);

  return (
    <UploadContext.Provider
      value={{
        infoUpdate,
        setInfoUpdate,
        stage,
        prepared,
        info,
        buildTargets,
        executed,
        failure,
        notice,
        error,
        steps,
        mirrored,
        stepsPhase: phase,
        startedAt,
        prepare,
        agreeAndExecute,
        cancel,
        reset,
        consent,
        askConsent,
        agreeConsent,
        declineConsent,
        registerConsentHost,
        consentHosts,
      }}
    >
      {children}
    </UploadContext.Provider>
  );
}
