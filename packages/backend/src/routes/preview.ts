import { Hono } from "hono";
import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { isUnityRunning, runUnityJob } from "../unity/process.js";

// ---------------------------------------------------------------------------
// /api/preview
// ---------------------------------------------------------------------------

export const previewRouter = new Hono();

/** 最新のスクリーンショットを返す */
previewRouter.get("/", async (c) => {
  const screenshotPath = path.join(config.screenshotDir, "latest.png");

  if (!fs.existsSync(screenshotPath)) {
    return c.json({ error: "No screenshot available yet" }, 404);
  }

  const stat = fs.statSync(screenshotPath);
  const buf = fs.readFileSync(screenshotPath);

  c.header("Content-Type", "image/png");
  c.header("Content-Length", String(buf.length));
  c.header("Last-Modified", stat.mtime.toUTCString());
  c.header("Cache-Control", "no-cache");

  return c.body(buf);
});

// ---------------------------------------------------------------------------
// ストリーム用の1枚（S8）
//
// **ジョブ（BullMQ）には積まない。** キューはconcurrency=1で、Hierarchy取得も
// Inspector取得も編集もそこを通る。毎秒15枚をそこへ流し込むと全部が詰まる。
// 常駐Unityへ直接投げる（常駐側もbackend側も、そこで1件ずつ直列化される）。
//
// frontendは「1枚受け取ってから次を頼む」ので、飛んでいるリクエストは常に1件。
// 編集が割り込むのを待つのは最大1フレーム（実測で約40ms）で済む。
// ---------------------------------------------------------------------------

/** 出力ファイルの取り合いを避けるための連番 */
let frameSeq = 0;

/** Unityが返す視点（`[UnibridgePreview] pose {...}` の行） */
const POSE_LINE = /^\[UnibridgePreview\] pose (\{.*\})$/;

/**
 * 寄せた結果（`[UnibridgePreview] focus {...}` の行）。
 *
 * **引けなかったことを黙って飲み込まない。** Unityは対象を引けなければ
 * シーン全体に落として絵は返すので、この行が無いと
 * 「寄ったつもりで別のものを見ている」に気づけない
 */
const FOCUS_LINE = /^\[UnibridgePreview\] focus (\{.*\})$/;

function numberParam(c: { req: { query: (k: string) => string | undefined } }, name: string): string | null {
  const raw = c.req.query(name);
  if (raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? String(n) : null;
}

previewRouter.get("/frame", async (c) => {
  const width = numberParam(c, "width") ?? "960";
  const height = numberParam(c, "height") ?? "540";
  const quality = numberParam(c, "quality") ?? "75";

  const outPath = path.join(config.screenshotDir, `preview-frame-${frameSeq++}.jpg`);
  const args = ["-out", outPath, "-width", width, "-height", height, "-quality", quality];

  // 視点は毎回frontendから渡ってくる（Unity側に状態を持たせない）。
  // 1枚目は渡ってこないので、Unityが自動フレーミングして視点を返す
  const pose = ["targetX", "targetY", "targetZ", "yaw", "pitch", "distance"]
    .map((k) => [k, numberParam(c, k)] as const)
    .filter((kv): kv is readonly [string, string] => kv[1] !== null);
  if (pose.length === 6) for (const [k, v] of pose) args.push(`-${k}`, v);

  const scenePath = c.req.query("scenePath");
  if (scenePath) args.push("-scenePath", scenePath);

  // 寄せる対象。Unity側は視点を計算する時にだけ見るので、視点を渡している間は
  // 付いていても効かない（frontendも寄せ直す時だけ視点を捨てて渡してくる）
  const focusId = c.req.query("focusId");
  if (focusId) args.push("-focusId", focusId);

  // 1枚ごとのログは集約バスへ流さない（毎秒15行流れて、他のログが読めなくなる）。
  // 視点の行だけここで拾う
  let poseJson: string | null = null;
  let focusJson: string | null = null;
  const lines: string[] = [];
  const onLog = (line: string) => {
    lines.push(line);
    const m = POSE_LINE.exec(line);
    if (m) poseJson = m[1];
    const f = FOCUS_LINE.exec(line);
    if (f) focusJson = f[1];
  };

  try {
    await runUnityJob(
      { executeMethod: "UnibridgeTools.RenderPreviewFrame", idempotent: true, extraArgs: args },
      onLog
    );

    const buf = fs.readFileSync(outPath);
    c.header("Content-Type", "image/jpeg");
    c.header("Content-Length", String(buf.length));
    c.header("Cache-Control", "no-store");
    // frontendは視点を持っていない1枚目だけこれを読んで、以後の操作の起点にする
    if (poseJson) c.header("X-Preview-Pose", poseJson);
    // 寄せるよう頼まれた時だけ出る。frontendは寄れたかどうかをここで知る
    if (focusJson) c.header("X-Preview-Focus", focusJson);
    return c.body(buf);
  } catch (e) {
    return c.json(
      {
        error: e instanceof Error ? e.message : String(e),
        // 失敗の理由はUnityのログ行にしか無いことがある
        logs: lines.slice(-10),
      },
      500
    );
  } finally {
    try {
      fs.unlinkSync(outPath);
    } catch {
      // 描けなかった場合は存在しない
    }
  }
});

/** スクリーンショットのメタ情報（タイムスタンプなど） */
previewRouter.get("/meta", (c) => {
  const screenshotPath = path.join(config.screenshotDir, "latest.png");

  if (!fs.existsSync(screenshotPath)) {
    return c.json({ available: false, unityRunning: isUnityRunning() });
  }

  const stat = fs.statSync(screenshotPath);
  return c.json({
    available: true,
    lastModified: stat.mtime.toISOString(),
    unityRunning: isUnityRunning(),
  });
});
