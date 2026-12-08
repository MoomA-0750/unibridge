import { config } from "../config.js";
import { Hono } from "hono";
import { apiError, CodedError } from "../api-errors.js";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { unityQueue } from "../jobs/queue.js";
import { previewPoseSchema } from "./jobs.js";
import { addUnlessRunning } from "../jobs/running.js";
import { avatarThumbDir, readUploadResult, UPLOAD_BUILD_TARGETS } from "../unity/upload.js";
import { runUnityJob } from "../unity/process.js";
import { isDaemonInModal } from "../unity/daemon.js";
import fs from "fs";
import { getCurrentProject } from "../projects/manager.js";
import { getUploadFlow, startUploadFlow } from "../upload-flows.js";
import {
  activeUploadRequest,
  cancelUploadRequest,
  claimUploadRequest,
  markUploadRequestShown,
  notePresence,
  createUploadRequest,
  getUploadRequest,
  reportUploadRequest,
} from "../upload-requests.js";
import path from "path";
import {
  depositLoginSecret,
  discardLoginSecret,
  readLoginStatus,
  requestLoginCancel,
  submitLoginCode,
} from "../unity/vrchat-login.js";

// ---------------------------------------------------------------------------
// /api/upload — VRChatアバターのアップロード
//
// 2段構え:
//   1. POST /api/upload/prepare … 読み取りだけ。対象・ログイン・新規/上書きの判定と
//      著作権同意文を返す（実測33秒）
//   2. ブラウザで同意と（上書きなら）確認を取る
//   3. POST /api/upload/execute … 採番 → 同意 → ビルド → アップロード（実測約200秒）
//
// どちらもBullMQに載せる。Unityは同一プロジェクトで2つ起動できないので、
// 撮影やInspectorのダンプと同じ1本のキューで直列化する必要がある。
// 進捗は GET /api/jobs/:id/logs/stream（SSE）で流れる。
//
// 結果JSONは GET /api/upload/result/:phase で読む
// （/api/hierarchy・/api/inspector と同じ「ジョブが書いたJSONをGETで読む」形）。
// ---------------------------------------------------------------------------

export const uploadRouter = new Hono();

const buildTargetSchema = z.enum(UPLOAD_BUILD_TARGETS);

/**
 * 画面が決めたジョブの番号。画面は送る前にこれを控えておき、送っている途中でページを更新しても追い直せる
 * （ブラウザの同時接続の上限で送信が待たされ、更新で取り消されると、ジョブが無いまま画面だけ戻っていた）。
 * 同じ番号で2回送っても、ジョブは1つ（BullMQ が同じ番号のジョブを足さない）
 */
const requestIdSchema = z.string().regex(/^ub-[A-Za-z0-9-]{8,64}$/).optional();

const prepareSchema = z.object({
  requestId: requestIdSchema,
  scenePath: z.string().min(1).optional(),
  targetId: z.string().min(1).optional(),
  targetPath: z.string().min(1).optional(),
  buildTarget: buildTargetSchema.optional(),
});

const executeSchema = z
  .object({
    requestId: requestIdSchema,
    scenePath: z.string().min(1).optional(),
    targetId: z.string().min(1).optional(),
    targetPath: z.string().min(1).optional(),
    /** 省略時はPC（Windows）だけ。Quest・iOS を足す時はここに "Android"・"iOS" を並べる */
    buildTargets: z.array(buildTargetSchema).min(1).optional(),

    // --- 確認を経ていないリクエストは通さない（Unity側でも弾くが、APIでも要求する）---
    /** ブラウザで著作権所有の同意文を見せ、ユーザーが承諾したことの表明 */
    agreed: z.literal(true),
    /** 上書きの許可。対象idの明示（expectedBlueprintId）とセットでなければ受け付けない */
    allowOverwrite: z.boolean().optional(),
    expectedBlueprintId: z.string().min(1).optional(),
    /**
     * サムネイルを、上げる直前にこのジョブの中で今の視点から撮り直す（thumbnailPose はその視点）。
     * 画面が別のジョブで撮ってから送っていたが、その間（常駐の起動で数十秒）にページを更新すると
     * アップロードのジョブがまだ無く、追い直せなかった
     */
    captureThumbnail: z.boolean().optional(),
    thumbnailPose: previewPoseSchema.optional(),

    info: z
      .object({
        name: z.string().optional(),
        description: z.string().optional(),
        tags: z.array(z.string()).optional(),
        releaseStatus: z.enum(["private", "public"]).optional(),
        thumbnailPath: z.string().min(1).optional(),
        /** 上書きでサムネイルを送らない（現在の画像を残す）。新規作成では使えない */
        keepThumbnail: z.boolean().optional(),
      })
      .optional(),
  })
  .refine((d) => !d.allowOverwrite || !!d.expectedBlueprintId, {
    message:
      "Overwriting needs expectedBlueprintId (the avatar id shown on the confirmation screen)",
    path: ["expectedBlueprintId"],
  })
  .refine((d) => d.allowOverwrite || !d.expectedBlueprintId, {
    message: "expectedBlueprintId also needs allowOverwrite",
    path: ["allowOverwrite"],
  })
  // 新規作成でサムネイルを送らないと、Unity側が missing_thumbnail で止まる。
  // ただしそれが分かるのはGUIモードのUnityを起こしたあと＝3分待たされたあとなので、
  // ここで弾く。上書きは必ず allowOverwrite を伴う（無いとUnityが
  // overwrite_not_allowed で中止する）ので、正しい経路を塞ぐことはない
  .refine((d) => !d.info?.keepThumbnail || d.allowOverwrite === true, {
    message:
      "keepThumbnail can only be used when overwriting; a new avatar always needs a thumbnail",
    path: ["info", "keepThumbnail"],
  });

/** 下調べ（読み取りだけ。何も採番しないしアップロードもしない） */
uploadRouter.post("/prepare", zValidator("json", prepareSchema), async (c) => {
  const { requestId, ...data } = c.req.valid("json");
  const job = await unityQueue.add("upload-prepare", { name: "upload-prepare", ...data }, { jobId: requestId });
  return c.json({ id: job.id, name: "upload-prepare", status: "queued" }, 201);
});

/**
 * ビルドだけ（送らない・採番しない・同意も送らない）。送り先ごとの写しで並べたときと順のときの速さを測る。
 * VRChat には何も書かない
 */
uploadRouter.post("/bench", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { scenePath?: string; targetId?: string; buildTargets?: string[]; parallel?: boolean };
  const targets = (body.buildTargets ?? ["Win64", "Android"]).filter((t) => ["Win64", "Android", "iOS"].includes(t)) as ("Win64" | "Android" | "iOS")[];
  // シーンが渡されなければ、いま開いているシーン（最後に読んだ Hierarchy のもの）。★渡さないと、新しい写しの
  //   Unity が最後に開いていた NDMF のプレビューのシーンを選び、「アバターが無い」で止まった
  let scenePath = body.scenePath;
  if (!scenePath) {
    try {
      scenePath = (JSON.parse(fs.readFileSync(path.join(config.screenshotDir, "hierarchy.json"), "utf-8")) as { scenePath?: string }).scenePath;
    } catch {
      // 読めなければ Unity に任せる
    }
  }
  const job = await unityQueue.add("upload-bench", {
    name: "upload-bench",
    scenePath,
    targetId: body.targetId,
    buildTargets: targets.length ? targets : ["Win64"],
    parallel: body.parallel === true,
  });
  return c.json({ id: job.id, name: "upload-bench", status: "queued" }, 201);
});

// ---------------------------------------------------------------------------
// 同意済みのアップロード（upload-flows.ts）。画面が下調べの前の確認で本人の同意を受けたら、ここに送る。
// backend が下調べを積み、結果が同意どおりならアップロードも積む（画面を閉じても止まらない）
//   POST /flows      … 始める（prepareJobId は画面が決める。送り直しても2つにならない）
//   GET  /flows/:id  … 様子（preparing / executing / confirming / succeeded / failed）
// ---------------------------------------------------------------------------

const flowSchema = z.object({
  prepareJobId: requestIdSchema.unwrap(),
  requestId: z.string().max(100).optional(),
  scenePath: z.string().min(1).optional(),
  targetId: z.string().min(1).optional(),
  targetPath: z.string().min(1).optional(),
  buildTargets: z.array(buildTargetSchema).min(1),
  info: z
    .object({
      name: z.string().optional(),
      description: z.string().optional(),
      tags: z.array(z.string()).optional(),
      releaseStatus: z.enum(["private", "public"]).optional(),
      thumbnailPath: z.string().optional(),
      keepThumbnail: z.boolean().optional(),
    })
    .default({}),
  pre: z.object({
    agreementText: z.string().min(1),
    mode: z.enum(["create", "overwrite"]).nullable(),
    blueprintId: z.string().nullable(),
    remote: z.object({ name: z.string(), version: z.number() }).nullable(),
    claude: z.boolean(),
  }),
  /** 本人が同意を押した、という画面からの表明（確認ダイアログの agreed と同じ） */
  agreed: z.literal(true),
  captureThumbnail: z.boolean().default(false),
  thumbnailPose: previewPoseSchema.optional(),
  /** 試し（アップロードの代わりにビルドだけ。VRChat には何も書かない） */
  dryRun: z.boolean().optional(),
});

uploadRouter.post("/flows", zValidator("json", flowSchema), async (c) => {
  const project = getCurrentProject();
  if (!project) return c.json({ error: "No project is open in unibridge." }, 409);
  const { agreed: _agreed, ...data } = c.req.valid("json");
  const f = await startUploadFlow(project.id, { ...data, buildTargets: [...new Set(data.buildTargets)] });
  return c.json(f, 201);
});

uploadRouter.get("/flows/:id", (c) => {
  const f = getUploadFlow(c.req.param("id"));
  if (!f) return c.json({ error: "no such upload flow" }, 404);
  return c.json(f);
});

/** 本番。ここから先はVRChatに実際にアバターが作られる／上書きされる */
uploadRouter.post("/execute", zValidator("json", executeSchema), async (c) => {
  const { requestId, ...data } = c.req.valid("json");
  const job = await unityQueue.add(
    "upload-execute",
    {
      name: "upload-execute",
      ...data,
      buildTargets: data.buildTargets ?? ["Win64"],
    },
    { jobId: requestId }
  );
  return c.json({ id: job.id, name: "upload-execute", status: "queued" }, 201);
});

const fixSchema = z.object({
  scenePath: z.string().min(1).optional(),
  targetId: z.string().min(1).optional(),
  targetPath: z.string().min(1).optional(),
  issues: z.array(z.string().min(1)).min(1),
});

/**
 * SDKの検査で見つかった問題を Auto Fix で直す（Control Panel の Validations 欄の
 * ボタンと同じ処理）。テクスチャのインポート設定などアセットが書き換わる
 */
uploadRouter.post("/fix", zValidator("json", fixSchema), async (c) => {
  const data = c.req.valid("json");
  // 直している最中にもう一度押しても（ページを更新して押し直しても）、2回は走らせない
  const job = await addUnlessRunning({ name: "upload-fix", ...data }, "fix");
  return c.json({ id: job.id, name: "upload-fix", status: job.existing ? "running" : "queued" }, 201);
});

/**
 * 名前・説明・タグ・公開範囲・サムネイルだけを更新する（ビルドしない）。VRChat 側を書き換えるので、
 * 画面で今の値と送る値を見せて押させること。空欄は今の値を引き継ぐ。サムネイルは指定したときだけ送る
 */
uploadRouter.post(
  "/update-info",
  zValidator(
    "json",
    z.object({
      avatarId: z.string().regex(/^avtr_[0-9a-f-]+$/),
      info: z.object({
        name: z.string().optional(),
        description: z.string().optional(),
        tags: z.array(z.string()).optional(),
        releaseStatus: z.enum(["private", "public"]).optional(),
        thumbnailPath: z.string().min(1).optional(),
      }),
      usePreviewThumbnail: z.boolean().optional(),
      captureThumbnail: z.boolean().optional(),
      thumbnailPose: previewPoseSchema.optional(),
      scenePath: z.string().min(1).optional(),
    }),
  ),
  async (c) => {
    const data = c.req.valid("json");
    // 同じアバターへの更新が走っていれば、それを返す（VRChat 側へ二重に送らない）
    const job = await addUnlessRunning({ name: "upload-update-info", ...data }, data.avatarId);
    return c.json({ id: job.id, name: "upload-update-info", status: job.existing ? "running" : "queued" }, 201);
  },
);

/** SDKの検査だけを走らせる（Validations 欄とパフォーマンスランク。何も変えない） */
uploadRouter.post(
  "/check",
  zValidator("json", fixSchema.omit({ issues: true })),
  async (c) => {
    const data = c.req.valid("json");
    const job = await addUnlessRunning({ name: "upload-check", ...data }, "check");
    return c.json({ id: job.id, name: "upload-check", status: job.existing ? "running" : "queued" }, 201);
  },
);

/** 自分が上げたアバターの一覧を VRChat から取り直す（数十秒。結果は GET /avatars） */
uploadRouter.post("/avatars/refresh", async (c) => {
  const job = await addUnlessRunning({ name: "upload-list-avatars" }, "list");
  return c.json({ id: job.id, name: "upload-list-avatars", status: job.existing ? "running" : "queued" }, 201);
});

/** 直前に取った一覧。まだ取っていなければ 404 */
uploadRouter.get("/avatars", (c) => {
  const result = readUploadResult("list-avatars") as
    | { ok?: boolean; myAvatars?: unknown[]; userDisplayName?: string; error?: string; errorCode?: string }
    | null;
  if (!result) return c.json(apiError("phase_result_missing", { phase: "list-avatars" }), 404);
  return c.json({
    ok: result.ok === true,
    errorCode: result.errorCode ?? "",
    error: result.error ?? "",
    userDisplayName: result.userDisplayName ?? "",
    avatars: result.myAvatars ?? [],
  });
});

/**
 * 対象のアバターの Blueprint ID（PipelineManager の blueprintId。Inspector には出ない欄）。
 * 書き換えは apply-edit（componentIndex・typeId をそのまま渡す。操作履歴に残る）
 */
/**
 * 上書き先のアバターの今の情報（名前・版・最終更新・公開範囲・持ち主）を、常駐の Unity から VRChat に問い合わせる。
 * アップロードの確認（下調べの前）に出す。★自分のアバターの一覧の控えでは版が古く、同意したあとに
 * 聞き直していた（2026-11-14）。Unity は問い合わせを始めて結果をファイルに書くので、ここで少し待つ
 */
uploadRouter.post("/remote", zValidator("json", z.object({ blueprintId: z.string().min(1).max(100) })), async (c) => {
  const { blueprintId } = c.req.valid("json");
  if (await isDaemonInModal()) return c.json(apiError("unity_in_modal"), 409);
  const out = path.join(config.screenshotDir, `remote-${Date.now().toString(36)}.json`);
  try {
    await runUnityJob({ executeMethod: "UnibridgeTools.FetchRemoteAvatar", idempotent: true, failInModal: true, extraArgs: ["-blueprintId", blueprintId, "-out", out] });
  } catch (e) {
    if (e instanceof CodedError) return c.json(e.body(), 409);
    return c.json({ ok: false, error: String(e) }, 502);
  }
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (fs.existsSync(out)) {
      try {
        const r = JSON.parse(fs.readFileSync(out, "utf-8"));
        fs.rmSync(out, { force: true });
        return c.json(r);
      } catch {
        // 書きかけ
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return c.json({ ok: false, error: "timed out waiting for VRChat" }, 504);
});

uploadRouter.post(
  "/blueprint",
  zValidator("json", z.object({ targetId: z.string().min(1), scenePath: z.string().min(1).optional() })),
  async (c) => {
    const { targetId, scenePath } = c.req.valid("json");
    // Unity がダイアログの中に居る間は後ろに積まれて返らない（ブラウザの接続を1本占有し続ける）。すぐ断る
    if (await isDaemonInModal()) return c.json(apiError("unity_in_modal"), 409);
    const lines: string[] = [];
    try {
      const args = ["-targetId", targetId, "-componentType", "VRC.Core.PipelineManager", "-paths", "blueprintId"];
      if (scenePath) args.push("-scenePath", scenePath);
      await runUnityJob({ executeMethod: "UnibridgeTools.ReadComponentValues", extraArgs: args, failInModal: true }, (l) => lines.push(l));
      let found: { found: boolean; componentIndex?: number; typeId?: string; values?: Record<string, string | null> } | null = null;
      for (const line of lines) {
        const m = /\[UnibridgeTools\] component-values (\{.*\})/.exec(line);
        if (m) found = JSON.parse(m[1]);
      }
      if (!found) return c.json(apiError("phase_result_missing", { phase: "blueprint" }), 500);
      return c.json({
        found: found.found,
        componentIndex: found.componentIndex ?? -1,
        typeId: found.typeId ?? "",
        blueprintId: found.values?.blueprintId ?? "",
      });
    } catch (e) {
      if (e instanceof CodedError) return c.json(e.body(), 409);
      return c.json({ error: String(e), lines: lines.slice(-5) }, 500);
    }
  },
);

/** 一覧と一緒に取ったサムネイル */
uploadRouter.get("/avatars/:id/thumbnail", (c) => {
  const id = c.req.param("id");
  if (!/^avtr_[0-9a-f-]+$/.test(id)) return c.json(apiError("unknown_phase", { phase: id }), 400);
  const file = path.join(avatarThumbDir(), `${id}.jpg`);
  if (!fs.existsSync(file)) return c.body(null, 404);
  const body = fs.readFileSync(file);
  // 情報だけ更新したときは送った絵（PNG のことがある）をそのまま置くので、中身で見分ける
  c.header("Content-Type", body[0] === 0x89 && body[1] === 0x50 ? "image/png" : "image/jpeg");
  c.header("Cache-Control", "no-cache");
  return c.body(body);
});

/**
 * 直前の結果JSON。
 *
 * 404は「まだ実行していない」か「結果を書く前にUnityが死んだ」のどちらか
 * （ジョブ側のログに理由が出る）。
 */
uploadRouter.get("/result/:phase", (c) => {
  const phase = c.req.param("phase");
  if (
    phase !== "prepare" &&
    phase !== "execute" &&
    phase !== "delete-record" &&
    phase !== "login" &&
    phase !== "fix" &&
    phase !== "check" &&
    phase !== "update-info"
  ) {
    return c.json(apiError("unknown_phase", { phase }), 400);
  }

  // executeはプラットフォームごとに結果が分かれる
  const buildTarget =
    phase === "execute" ? (c.req.query("buildTarget") ?? "Win64") : undefined;
  if (buildTarget && !UPLOAD_BUILD_TARGETS.includes(buildTarget as never)) {
    return c.json(apiError("unknown_build_target", { target: buildTarget }), 400);
  }

  const result = readUploadResult(phase, buildTarget);
  if (!result) {
    return c.json(apiError("phase_result_missing", { phase }), 404);
  }
  return c.json(result);
});

// ---------------------------------------------------------------------------
// VRChatへのログイン
//
// SDKの資格情報はプロジェクト（製品名）ごとに保存されるので、新しいプロジェクトでは
// 下調べが not_logged_in で止まる。ここから入れ直せるようにする。
//
//   POST /login        … ユーザー名とパスワードを預けてログインのジョブを投入する
//   GET  /login        … 進み具合（コード待ちか等）と、終わっていれば結果
//   POST /login/code   … 2FAのコードを渡す（間違えたら何度でも）
//   POST /login/cancel … やめる
//
// パスワードとコードはジョブデータ・ログ・履歴に載せない（unity/vrchat-login.ts）。
// ---------------------------------------------------------------------------

/** 直近のログインのジョブ。状態を問い合わせるのに使う */
let loginJob: { id: string; token: string } | null = null;

async function loginJobState(): Promise<string | null> {
  if (!loginJob) return null;
  const job = await unityQueue.getJob(loginJob.id);
  return job ? await job.getState() : null;
}

const loginSchema = z.object({
  username: z.string().min(1).max(256),
  password: z.string().min(1).max(1024),
});

uploadRouter.post("/login", zValidator("json", loginSchema), async (c) => {
  const state = await loginJobState();
  if (state === "active" || state === "waiting" || state === "delayed") {
    return c.json(apiError("login_in_progress"), 409);
  }
  const { username, password } = c.req.valid("json");
  const token = depositLoginSecret(username, password);
  const job = await unityQueue.add("vrchat-login", { name: "vrchat-login", token });
  loginJob = { id: String(job.id), token };
  return c.json({ id: job.id, name: "vrchat-login", status: "queued" }, 201);
});

uploadRouter.get("/login", async (c) => {
  const state = await loginJobState();
  const finished = state === "completed" || state === "failed";
  return c.json({
    jobId: loginJob?.id ?? null,
    jobState: state,
    status: state === "active" ? readLoginStatus() : null,
    result: finished ? readUploadResult("login") : null,
  });
});

const codeSchema = z.object({
  code: z.string().trim().regex(/^[0-9A-Za-z-]{4,32}$/),
});

uploadRouter.post("/login/code", zValidator("json", codeSchema), async (c) => {
  const status = (await loginJobState()) === "active" ? readLoginStatus() : null;
  if (status?.state !== "needs_code") {
    return c.json(apiError("login_not_waiting_for_code"), 409);
  }
  submitLoginCode(c.req.valid("json").code);
  return c.json({ ok: true });
});

uploadRouter.post("/login/cancel", async (c) => {
  const state = await loginJobState();
  if (loginJob && (state === "waiting" || state === "delayed")) {
    const job = await unityQueue.getJob(loginJob.id);
    await job?.remove();
    discardLoginSecret(loginJob.token);
  } else if (state === "active") {
    requestLoginCancel();
  }
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// アップロードの依頼（Claude などから。`upload-requests.ts`）
//
//   POST /requests             … 依頼を置く（道具から）。ほかの依頼が終わっていなければ 409
//   GET  /requests/active      … まだ終わっていない依頼（画面が見に来る）
//   GET  /requests/:id         … 依頼の様子（道具が終わるまで見に来る）
//   POST /requests/:id/claim   … 画面が受け持つ（先に来た1つだけ）
//   POST /requests/:id/report  … 受け持った画面が段階を知らせる
//   POST /requests/:id/cancel  … 道具の側がやめる（押したあとは止めない）
//
// ★ここに agreed は無い。アップロードの本体は、画面の確認ダイアログで人が押したときに
//   いつもの POST /execute で始まる
// ---------------------------------------------------------------------------

const uploadRequestSchema = z.object({
  scenePath: z.string().min(1).optional(),
  targetId: z.string().min(1).optional(),
  targetPath: z.string().min(1).optional(),
  targetName: z.string().max(200).optional(),
  buildTargets: z.array(buildTargetSchema).min(1).default(["Win64"]),
  info: z
    .object({
      name: z.string().optional(),
      description: z.string().optional(),
      tags: z.array(z.string()).optional(),
      releaseStatus: z.enum(["private", "public"]).optional(),
      keepThumbnail: z.boolean().optional(),
    })
    .default({}),
});

uploadRouter.post("/requests", zValidator("json", uploadRequestSchema), async (c) => {
  const project = getCurrentProject();
  if (!project) return c.json({ error: "No project is open in unibridge." }, 409);
  const busy = activeUploadRequest();
  // 押されないまま開いている確認は、頼み直しで置き換える（画面は次に見たときダイアログを閉じる）
  if (busy && (busy.status === "pending" || busy.status === "confirming")) cancelUploadRequest(busy.id);
  else if (busy) return c.json({ error: "Another upload request is in progress.", request: busy }, 409);
  const data = c.req.valid("json");
  const r = createUploadRequest({ ...data, buildTargets: [...new Set(data.buildTargets)], projectId: project.id });
  return c.json(r, 201);
});

uploadRouter.get("/requests/active", (c) => {
  // 画面は見に来るたびに名乗る（どの画面に確認を出すかを決める。upload-requests.ts）
  const client = c.req.query("client");
  const lastInputAt = Number(c.req.query("lastInputAt"));
  if (client && Number.isFinite(lastInputAt)) notePresence(client.slice(0, 100), lastInputAt, c.req.query("label")?.slice(0, 60));
  const r = activeUploadRequest();
  // そのプロジェクトの画面が見に来た＝確認のカードを出せる（出したまま待つ）
  if (r && client) markUploadRequestShown(r, c.req.header("X-Unibridge-Project") ?? c.req.query("project") ?? undefined);
  return c.json({ request: r });
});

uploadRouter.get("/requests/:id", (c) => {
  const r = getUploadRequest(c.req.param("id"));
  if (!r) return c.json({ error: "no such upload request" }, 404);
  return c.json(r);
});

const clientSchema = z.object({ client: z.string().min(1).max(100) });

uploadRouter.post(
  "/requests/:id/claim",
  zValidator("json", clientSchema.extend({ label: z.string().max(60).optional(), consented: z.boolean().optional() })),
  (c) => {
  const { client, label, consented } = c.req.valid("json");
  const r = claimUploadRequest(c.req.param("id"), client, label, consented === true);
  if (!r) return c.json({ error: "already taken or finished" }, 409);
  return c.json(r);
},
);

uploadRouter.post(
  "/requests/:id/report",
  zValidator(
    "json",
    clientSchema.extend({
      status: z.enum(["preparing", "confirming", "executing", "succeeded", "failed", "cancelled"]),
      message: z.string().max(4000).optional(),
      results: z.array(z.unknown()).max(10).optional(),
    }),
  ),
  (c) => {
    const { client, ...patch } = c.req.valid("json");
    const r = reportUploadRequest(c.req.param("id"), client, patch);
    if (!r) return c.json({ error: "not yours or already finished" }, 409);
    return c.json(r);
  },
);

uploadRouter.post("/requests/:id/cancel", async (c) => {
  // by: "user" … 本人が確認のカードで「やめる」を押した
  const body = (await c.req.json().catch(() => null)) as { by?: string } | null;
  const r = cancelUploadRequest(c.req.param("id"), body?.by === "user");
  if (!r) return c.json({ error: "no such upload request" }, 404);
  return c.json(r);
});
