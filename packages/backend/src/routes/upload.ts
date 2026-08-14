import { Hono } from "hono";
import { apiError } from "../api-errors";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { unityQueue } from "../jobs/queue.js";
import { readUploadResult, UPLOAD_BUILD_TARGETS } from "../unity/upload.js";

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

const prepareSchema = z.object({
  scenePath: z.string().min(1).optional(),
  targetId: z.string().min(1).optional(),
  targetPath: z.string().min(1).optional(),
  buildTarget: buildTargetSchema.optional(),
});

const executeSchema = z
  .object({
    scenePath: z.string().min(1).optional(),
    targetId: z.string().min(1).optional(),
    targetPath: z.string().min(1).optional(),
    /** 省略時はPC（Windows）だけ。Questを足す時はここに "Android" を並べる */
    buildTargets: z.array(buildTargetSchema).min(1).optional(),

    // --- 確認を経ていないリクエストは通さない（Unity側でも弾くが、APIでも要求する）---
    /** ブラウザで著作権所有の同意文を見せ、ユーザーが承諾したことの表明 */
    agreed: z.literal(true),
    /** 上書きの許可。対象idの明示（expectedBlueprintId）とセットでなければ受け付けない */
    allowOverwrite: z.boolean().optional(),
    expectedBlueprintId: z.string().min(1).optional(),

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
  const data = c.req.valid("json");
  const job = await unityQueue.add("upload-prepare", { name: "upload-prepare", ...data });
  return c.json({ id: job.id, name: "upload-prepare", status: "queued" }, 201);
});

/** 本番。ここから先はVRChatに実際にアバターが作られる／上書きされる */
uploadRouter.post("/execute", zValidator("json", executeSchema), async (c) => {
  const data = c.req.valid("json");
  const job = await unityQueue.add("upload-execute", {
    name: "upload-execute",
    ...data,
    buildTargets: data.buildTargets ?? ["Win64"],
  });
  return c.json({ id: job.id, name: "upload-execute", status: "queued" }, 201);
});

/**
 * 直前の結果JSON。
 *
 * 404は「まだ実行していない」か「結果を書く前にUnityが死んだ」のどちらか
 * （ジョブ側のログに理由が出る）。
 */
uploadRouter.get("/result/:phase", (c) => {
  const phase = c.req.param("phase");
  if (phase !== "prepare" && phase !== "execute" && phase !== "delete-record") {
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
