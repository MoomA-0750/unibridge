import { Hono } from "hono";
import { onOutsideAssetRefresh } from "../unity/daemon.js";
import { onProjectWritten } from "../jobs/write-stamp.js";
import { packMessage } from "../stream-pack.js";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { isUnityRunning, runUnityJob } from "../unity/process.js";
import { H264Encoder, maxBitrateFor, probeVideoEncoder, type VideoEncoderInfo } from "../unity/video-encoder.js";
import { RateController } from "../unity/rate-control.js";
import { UnityFrameStream } from "../unity/frame-stream.js";
import { liveDaemonPort } from "../unity/daemon.js";
import { requireCurrentProjectPath } from "../projects/manager.js";
import { reportLog } from "../logs/bus.js";
import { CodedError } from "../api-errors.js";
import { activeProjectId, runInProject } from "../projects/scope.js";
import { sceneViewFlags } from "../unity/scene-view.js";
import { compareFit, listReferences, loadReference, saveReference, validReferenceName, type FitMeasure } from "../unity/fit-compare.js";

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
  const lastModified = stat.mtime.toUTCString();
  // ★画面は絵の更新時刻を ?t= に付けて読むので、同じ URL なら同じ絵。ブラウザに持たせる（毎回 345KB を送っていた。
  //   2026-11-20 の計測）。?t= が無い読み方は、変わっていなければ 304
  const versioned = !!c.req.query("t");
  c.header("Last-Modified", lastModified);
  c.header("Cache-Control", versioned ? "private, max-age=31536000, immutable" : "no-cache");
  const since = c.req.header("If-Modified-Since");
  if (!versioned && since && Date.parse(since) >= Math.floor(stat.mtimeMs / 1000) * 1000) return c.body(null, 304);

  const buf = fs.readFileSync(screenshotPath);
  c.header("Content-Type", "image/png");
  c.header("Content-Length", String(buf.length));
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
  if (pose.length === 6 && c.req.query("ortho") === "1") args.push("-ortho", "1");

  const scenePath = c.req.query("scenePath");
  if (scenePath) args.push("-scenePath", scenePath);
  const view = sceneViewFlags(c.req.query("view"));
  if (view) args.push("-sceneView", view);

  // 寄せる対象。Unity側は視点を計算する時にだけ見るので、視点を渡している間は
  // 付いていても効かない（frontendも寄せ直す時だけ視点を捨てて渡してくる）
  const focusId = c.req.query("focusId");
  if (focusId) args.push("-focusId", focusId);
  // 構図の名前（目元・顔・上半身・全身）。視点を計算するときだけ効く（Claude の写真の撮り直し）
  const framing = c.req.query("framing");
  if (framing && /^(eyes|face|upper|body)$/.test(framing)) args.push("-framing", framing);
  // 縁取り・ギズモを描く物（カンマ区切り。ストリームと同じ）
  const selectedId = c.req.query("selectedId");
  if (selectedId) args.push("-selectedId", selectedId);

  // 1枚ごとのログは集約バスへ流さない（毎秒15行流れて、他のログが読めなくなる）。
  // 視点の行だけここで拾う
  let poseJson: string | null = null;
  let focusJson: string | null = null;
  let lighting: string | null = null;
  const lines: string[] = [];
  const onLog = (line: string) => {
    lines.push(line);
    const m = POSE_LINE.exec(line);
    if (m) poseJson = m[1];
    const f = FOCUS_LINE.exec(line);
    if (f) focusJson = f[1];
    const l = /^\[UnibridgePreview\] lighting ([0-9a-f]+)$/.exec(line);
    if (l) lighting = l[1];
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
    // 光の印（比べる絵の光が同じか、Claude が確かめる）
    if (lighting) c.header("X-Preview-Lighting", lighting);
    return c.body(buf);
  } catch (e) {
    return c.json(
      {
        error: e instanceof Error ? e.message : String(e),
        ...(e instanceof CodedError ? { code: e.code, params: e.params } : {}),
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

// ---------------------------------------------------------------------------
// POST /api/preview/clips  { clips: string[], scenePath?, avatarId?, framing?: face|body|focus, focus?, yaw?, pitch?, zoom?, time?, width?, height? }
//
// アニメーション（表情など）を1つずつ当てて撮る（UnibridgeClipPreview.cs）。シーンは変えない。
// Claude の preview_clips が使う。絵は base64 で返す（道具がそのまま Claude と画面に渡す）
// ---------------------------------------------------------------------------

const CLIPS_LINE = /^\[UnibridgeClips\] result (\{.*\})$/;
const CLIPS_ERROR = /^\[UnibridgeClips\] error (.*)$/;

previewRouter.post("/clips", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    clips?: unknown;
    scenePath?: string;
    avatarId?: string;
    framing?: string;
    yaw?: number;
    pitch?: number;
    zoom?: number;
    time?: number;
    width?: number;
    height?: number;
    quality?: number;
    /** 値のカードで動かしている途中の値（書かずに、クリップの上から当てて撮る） */
    overrides?: { path?: unknown; type?: unknown; property?: unknown; value?: unknown }[];
    /** コマ撮り: クリップを何時点（秒）かで撮る。sheet なら全部を1枚に並べて返す */
    times?: unknown;
    sheet?: boolean;
    /** framing: "focus" のとき寄る値（カードの値。シェイプキーが動かす頂点・物の範囲に寄る） */
    focus?: { path?: unknown; type?: unknown; property?: unknown }[];
  } | null;
  const clips = Array.isArray(body?.clips) ? body!.clips.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
  if (!clips.length || clips.length > 32) return c.json({ error: "clips: 1 to 32 clip paths or names" }, 400);

  const id = `clips-${Date.now().toString(36)}-${frameSeq++}`;
  const outPrefix = path.join(config.screenshotDir, id);
  const clipsFile = `${outPrefix}.txt`;
  fs.mkdirSync(config.screenshotDir, { recursive: true });
  fs.writeFileSync(clipsFile, clips.map((x) => x.replace(/[\r\n]/g, " ")).join("\n"), "utf-8");
  const framing = body?.framing === "body" || body?.framing === "focus" ? body.framing : "face";
  const args = ["-out", outPrefix, "-clipsFile", clipsFile, "-framing", framing];
  const focus = (Array.isArray(body?.focus) ? body!.focus : [])
    .filter((o) => typeof o?.property === "string" && o.property !== "")
    .slice(0, 200)
    .map((o) => ({ path: typeof o.path === "string" ? o.path : "", type: typeof o.type === "string" ? o.type : "", property: o.property as string, value: 0, remove: false }));
  const focusFile = framing === "focus" && focus.length ? `${outPrefix}-focus.json` : null;
  if (focusFile) {
    fs.writeFileSync(focusFile, JSON.stringify({ items: focus }), "utf-8");
    args.push("-focusFile", focusFile);
  }
  const num = (k: "yaw" | "pitch" | "zoom" | "time" | "width" | "height" | "quality") => {
    const v = body?.[k];
    if (typeof v === "number" && Number.isFinite(v)) args.push(`-${k}`, String(v));
  };
  (["yaw", "pitch", "zoom", "time", "width", "height", "quality"] as const).forEach(num);
  // 向きをアバターの正面から数える（省けば、寄る向きから）
  if ((body as { yawFrom?: unknown } | null)?.yawFrom === "front") args.push("-yawFrom", "front");
  const times = Array.isArray(body?.times) ? body!.times.filter((x): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0).slice(0, 12) : [];
  if (times.length) args.push("-times", times.join(","));
  if (body?.sheet) args.push("-sheet", "1");
  const overrides = (Array.isArray(body?.overrides) ? body!.overrides : [])
    .filter((o) => typeof o?.property === "string" && o.property !== "" && typeof o.value === "number" && Number.isFinite(o.value))
    .slice(0, 200)
    .map((o) => ({ path: typeof o.path === "string" ? o.path : "", type: typeof o.type === "string" ? o.type : "", property: o.property as string, value: o.value as number, remove: false }));
  const overridesFile = overrides.length ? `${outPrefix}-overrides.json` : null;
  if (overridesFile) {
    fs.writeFileSync(overridesFile, JSON.stringify({ items: overrides }), "utf-8");
    args.push("-overridesFile", overridesFile);
  }
  if (body?.scenePath) args.push("-scenePath", body.scenePath);
  if (body?.avatarId) args.push("-avatarId", body.avatarId);

  type ClipsResult = { pose: unknown; avatar: string; sheet?: string; cells?: string[]; items: { clip: string; asset?: string; path?: string; ok: boolean; error?: string; skippedCurves?: number }[] };
  // コールバックの中で入るので、型を明示する（null のままと推論されないように）
  let result = null as ClipsResult | null;
  let error = null as string | null;
  const lines: string[] = [];
  try {
    await runUnityJob({ executeMethod: "UnibridgeTools.RenderClipPreviews", idempotent: true, extraArgs: args }, (line) => {
      lines.push(line);
      const m = CLIPS_LINE.exec(line);
      if (m) result = JSON.parse(m[1]);
      const e = CLIPS_ERROR.exec(line);
      if (e) error = e[1];
    });
  } catch (e) {
    return c.json({ error: error ?? (e instanceof Error ? e.message : String(e)), logs: lines.slice(-10) }, 500);
  } finally {
    fs.rmSync(clipsFile, { force: true });
    if (overridesFile) fs.rmSync(overridesFile, { force: true });
    if (focusFile) fs.rmSync(focusFile, { force: true });
  }
  if (!result) return c.json({ error: error ?? "Unity did not return the pictures", logs: lines.slice(-10) }, 500);
  const r = result;
  const items = r.items.map((it) => {
    if (it.ok && !it.path) return { clip: it.clip, asset: it.asset, ok: true, skippedCurves: it.skippedCurves ?? 0 };
    if (!it.ok || !it.path) return { clip: it.clip, ok: false, error: it.error ?? "failed" };
    try {
      const data = fs.readFileSync(it.path).toString("base64");
      fs.rmSync(it.path, { force: true });
      return { clip: it.clip, asset: it.asset, ok: true, skippedCurves: it.skippedCurves ?? 0, image: data };
    } catch {
      return { clip: it.clip, ok: false, error: "the picture was not written" };
    }
  });
  let sheet: string | undefined;
  if (r.sheet) {
    try {
      sheet = fs.readFileSync(r.sheet).toString("base64");
      fs.rmSync(r.sheet, { force: true });
    } catch {
      // 書けていなければ返さない
    }
  }
  return c.json({ avatar: r.avatar, pose: r.pose, items, ...(sheet ? { sheet, cells: r.cells ?? [] } : {}) });
});

// ---------------------------------------------------------------------------
// POST /api/preview/textures  { paths: string[], size?: number }
//
// テクスチャ（またはマテリアルのメインのテクスチャ）を絵にする（UnibridgeTexturePreview.cs）。
// Claude の preview_textures が、置き換えの候補を利用者に見せるのに使う
// ---------------------------------------------------------------------------

const TEXTURES_LINE = /^\[UnibridgeTextures\] result (\{.*\})$/;
const TEXTURES_ERROR = /^\[UnibridgeTextures\] error (.*)$/;

previewRouter.post("/textures", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { paths?: unknown; size?: unknown } | null;
  const paths = Array.isArray(body?.paths) ? body!.paths.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
  if (!paths.length || paths.length > 24) return c.json({ error: "paths: 1 to 24 texture or material paths" }, 400);
  const id = `textures-${Date.now().toString(36)}-${frameSeq++}`;
  const outPrefix = path.join(config.screenshotDir, id);
  const listFile = `${outPrefix}.txt`;
  fs.mkdirSync(config.screenshotDir, { recursive: true });
  fs.writeFileSync(listFile, paths.map((x) => x.replace(/[\r\n]/g, " ")).join("\n"), "utf-8");
  const args = ["-out", outPrefix, "-texturesFile", listFile];
  if (typeof body?.size === "number" && Number.isFinite(body.size)) args.push("-size", String(Math.round(body.size)));
  type Item = { asset: string; texture?: string; path?: string; ok: boolean; error?: string; width?: number; height?: number };
  let result = null as { items: Item[] } | null;
  let error = null as string | null;
  const lines: string[] = [];
  try {
    await runUnityJob({ executeMethod: "UnibridgeTools.RenderTexturePreviews", idempotent: true, extraArgs: args }, (line) => {
      lines.push(line);
      const m = TEXTURES_LINE.exec(line);
      if (m) result = JSON.parse(m[1]);
      const e = TEXTURES_ERROR.exec(line);
      if (e) error = e[1];
    });
  } catch (e) {
    return c.json({ error: error ?? (e instanceof Error ? e.message : String(e)), logs: lines.slice(-10) }, 500);
  } finally {
    fs.rmSync(listFile, { force: true });
  }
  if (!result) return c.json({ error: error ?? "Unity did not return the pictures", logs: lines.slice(-10) }, 500);
  const items = result.items.map((it) => {
    if (!it.ok || !it.path) return { asset: it.asset, ok: false, error: it.error || "failed" };
    try {
      const image = fs.readFileSync(it.path).toString("base64");
      fs.rmSync(it.path, { force: true });
      return { asset: it.asset, texture: it.texture, width: it.width, height: it.height, ok: true, image };
    } catch {
      return { asset: it.asset, ok: false, error: "the picture was not written" };
    }
  });
  return c.json({ items });
});

// ---------------------------------------------------------------------------
// POST /api/preview/clipping  { poses?: string[], scenePath?, avatarId?, bodyPath?, clothPaths?: string[], without?: string[], images?, width?, height? }
// without: その物を脱いだつもりで測る（衣装に数えず、その下の Shape Changer も効かせない）
// with: 今は出していない物を、測る間だけ出す（着脱で既定が「脱いでいる」服を着た状態で測る）
//
// 体の貫通を姿勢ごとに数で測る（UnibridgeClipping.cs）。シーンは変えない。Claude の check_clipping が使う
// ---------------------------------------------------------------------------

const CLIPPING_LINE = /^\[UnibridgeClipping\] result (\{.*\})$/;
const CLIPPING_ERROR = /^\[UnibridgeClipping\] error (.*)$/;

previewRouter.post("/clipping", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    poses?: unknown;
    scenePath?: string;
    avatarId?: string;
    bodyPath?: string;
    clothPaths?: unknown;
    without?: unknown;
    with?: unknown;
    images?: boolean;
    width?: number;
    height?: number;
    probe?: string;
  } | null;
  const id = `clipping-${Date.now().toString(36)}-${frameSeq++}`;
  const outPrefix = path.join(config.screenshotDir, id);
  fs.mkdirSync(config.screenshotDir, { recursive: true });
  const args = ["-out", outPrefix];
  const poses = Array.isArray(body?.poses) ? body!.poses.filter((x): x is string => typeof x === "string" && /^[a-z_]+$/.test(x)).slice(0, 8) : [];
  if (poses.length) args.push("-poses", poses.join(","));
  if (body?.scenePath) args.push("-scenePath", body.scenePath);
  if (body?.avatarId) args.push("-avatarId", body.avatarId);
  if (typeof body?.bodyPath === "string" && body.bodyPath) args.push("-bodyPath", body.bodyPath);
  const cloth = Array.isArray(body?.clothPaths) ? body!.clothPaths.filter((x): x is string => typeof x === "string" && x !== "") : [];
  if (cloth.length) args.push("-clothPaths", cloth.join(";"));
  const without = Array.isArray(body?.without) ? body!.without.filter((x): x is string => typeof x === "string" && x !== "" && !x.includes(";")).slice(0, 16) : [];
  if (without.length) args.push("-without", without.join(";"));
  const withPaths = Array.isArray(body?.with) ? body!.with.filter((x): x is string => typeof x === "string" && x !== "" && !x.includes(";")).slice(0, 16) : [];
  if (withPaths.length) args.push("-with", withPaths.join(";"));
  if (body?.images) args.push("-images", "1");
  // 調べるとき: 肩の上の縮めた頂点から各方向に何が当たるか（probe: "shoulder"）
  if (body?.probe === "shoulder") args.push("-probe", "shoulder");
  for (const k of ["width", "height"] as const) {
    const v = body?.[k];
    if (typeof v === "number" && Number.isFinite(v)) args.push(`-${k}`, String(Math.round(v)));
  }

  type PoseResult = { pose: string; poking: unknown[]; exposedHidden: unknown[]; image?: string };
  let result = null as ({ poses: PoseResult[] } & Record<string, unknown>) | null;
  let error = null as string | null;
  const lines: string[] = [];
  try {
    await runUnityJob({ executeMethod: "UnibridgeTools.MeasureClipping", idempotent: true, extraArgs: args }, (line) => {
      lines.push(line);
      const m = CLIPPING_LINE.exec(line);
      if (m) result = JSON.parse(m[1]);
      const e = CLIPPING_ERROR.exec(line);
      if (e) error = e[1];
    });
  } catch (e) {
    return c.json({ error: error ?? (e instanceof Error ? e.message : String(e)), logs: lines.slice(-10) }, 500);
  }
  if (!result) return c.json({ error: error ?? "Unity did not return the measurement", logs: lines.slice(-10) }, 500);
  const r = result;
  // 絵は base64 で返す（道具がそのまま Claude に渡す）。姿勢ごとの絵は1枚に並べてある
  if (typeof r.sheet === "string" && r.sheet) {
    try {
      const data = fs.readFileSync(r.sheet).toString("base64");
      fs.rmSync(r.sheet, { force: true });
      r.sheet = data;
    } catch {
      delete r.sheet;
    }
  } else delete r.sheet;
  for (const p of r.poses) {
    if (!p.image) continue;
    try {
      const data = fs.readFileSync(p.image).toString("base64");
      fs.rmSync(p.image, { force: true });
      p.image = data;
    } catch {
      delete p.image;
    }
  }
  return c.json(r);
});

// ---------------------------------------------------------------------------
// POST /api/preview/fit  { targetId, scenePath?, avatarId?, headPaths?: string[], saveAs?, compareTo? }
// GET  /api/preview/fit-references
//
// 頭に付ける物（髪など）が頭のどこに乗っているかを mm で測る（UnibridgeFit.cs）。シーンは変えない。
// saveAs で基準として残し、compareTo で基準と比べる（unity/fit-compare.ts）。Claude の measure_fit が使う
// ---------------------------------------------------------------------------

const FIT_LINE = /^\[UnibridgeFit\] result (\{.*\})$/;
const FIT_ERROR = /^\[UnibridgeFit\] error (.*)$/;

previewRouter.get("/fit-references", (c) => c.json({ references: listReferences(activeProjectId() ?? "") }));

previewRouter.post("/fit", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    targetId?: string;
    scenePath?: string;
    avatarId?: string;
    headPaths?: unknown;
    saveAs?: string;
    compareTo?: string;
  } | null;
  if (!body?.targetId) return c.json({ error: "targetId is required" }, 400);
  for (const k of ["saveAs", "compareTo"] as const) {
    const v = body[k];
    if (v !== undefined && (typeof v !== "string" || !validReferenceName(v))) return c.json({ error: `${k} must be a short name (letters, digits, - _ .)` }, 400);
  }
  const project = activeProjectId() ?? "";
  const reference = body.compareTo ? loadReference(project, body.compareTo) : null;
  if (body.compareTo && !reference) {
    return c.json({ error: `no reference named "${body.compareTo}"`, references: listReferences(project) }, 404);
  }
  const args = ["-targetId", body.targetId];
  if (body.scenePath) args.push("-scenePath", body.scenePath);
  if (body.avatarId) args.push("-avatarId", body.avatarId);
  const heads = Array.isArray(body.headPaths) ? body.headPaths.filter((x): x is string => typeof x === "string" && x !== "") : [];
  if (heads.length) args.push("-headPaths", heads.join(";"));

  let result = null as FitMeasure | null;
  let error = null as string | null;
  const lines: string[] = [];
  try {
    await runUnityJob({ executeMethod: "UnibridgeTools.MeasureFit", idempotent: true, extraArgs: args }, (line) => {
      lines.push(line);
      const m = FIT_LINE.exec(line);
      if (m) result = JSON.parse(m[1]);
      const e = FIT_ERROR.exec(line);
      if (e) error = e[1];
    });
  } catch (e) {
    return c.json({ error: error ?? (e instanceof Error ? e.message : String(e)), logs: lines.slice(-10) }, 500);
  }
  if (!result) return c.json({ error: error ?? "Unity did not return the measurement", logs: lines.slice(-10) }, 500);
  const measured: FitMeasure = result;
  const out: Record<string, unknown> = { ...measured };
  if (body.saveAs) {
    saveReference(project, body.saveAs, measured);
    out.savedAs = body.saveAs;
  }
  if (reference) out.comparison = { reference: body.compareTo, referenceAvatar: reference.measure.avatar, savedAt: reference.savedAt, ...compareFit(measured, reference.measure) };
  return c.json(out);
});

// ---------------------------------------------------------------------------
// POST /api/preview/audit  { scenePath?, avatarId?, fresh? }
//
// アバターを NDMF で焼いた写しで点検する（UnibridgeAudit.cs）。シーンは変えない。Claude の audit_avatar が使う。
// シーンもアセットも前の点検から変わっていなければ、Unity は前の結果を返す（cached）
// ---------------------------------------------------------------------------

const AUDIT_LINE = /^\[UnibridgeAudit\] result (\{.*\})$/;
const AUDIT_ERROR = /^\[UnibridgeAudit\] error (.*)$/;

previewRouter.post("/audit", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { scenePath?: string; avatarId?: string; fresh?: boolean } | null;
  const args: string[] = [];
  if (body?.scenePath) args.push("-scenePath", body.scenePath);
  if (body?.avatarId) args.push("-avatarId", body.avatarId);
  if (body?.fresh) args.push("-fresh", "1");
  let result = null as Record<string, unknown> | null;
  let error = null as string | null;
  const lines: string[] = [];
  try {
    await runUnityJob({ executeMethod: "UnibridgeTools.AuditAvatar", idempotent: true, extraArgs: args }, (line) => {
      lines.push(line);
      const m = AUDIT_LINE.exec(line);
      if (m) result = JSON.parse(m[1]);
      const e = AUDIT_ERROR.exec(line);
      if (e) error = e[1];
    });
  } catch (e) {
    return c.json({ error: error ?? (e instanceof Error ? e.message : String(e)), logs: lines.slice(-10) }, 500);
  }
  if (!result) return c.json({ error: error ?? "Unity did not return the audit", logs: lines.slice(-10) }, 500);
  return c.json(result);
});

// ---------------------------------------------------------------------------
// POST /api/preview/values  { kind: "scene"|"clip", clipPath?, avatarId?, scenePath?, bindings: [{path,type?,property}] }
//
// 値を読む（UnibridgeValues.cs）。Claude パネルの返答に埋めるカードが、開いたときの今の値を取る。
// 読むだけなので仕事の列は通さない。変えるのは values-edit の仕事（操作履歴に載る）
// ---------------------------------------------------------------------------

const VALUES_LINE = /^\[UnibridgeValues\] result (\{.*\})$/;
const VALUES_ERROR = /^\[UnibridgeValues\] error (.*)$/;

previewRouter.post("/values", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    kind?: string;
    clipPath?: string;
    avatarId?: string;
    scenePath?: string;
    bindings?: { path?: unknown; type?: unknown; property?: unknown }[];
  } | null;
  const kind = body?.kind === "clip" ? "clip" : body?.kind === "material" ? "material" : "scene";
  const bindings = (Array.isArray(body?.bindings) ? body!.bindings : [])
    .filter((b) => typeof b?.property === "string" && b.property !== "")
    .slice(0, 1200) // ★カードの「シェイプキーを足す」が、メッシュのシェイプキー全部（数百）の .anim の値を一度に読む
    .map((b) => ({ path: typeof b.path === "string" ? b.path : "", type: typeof b.type === "string" ? b.type : "", property: b.property as string, value: 0, remove: false }));
  if (!bindings.length) return c.json({ error: "bindings: at least one {path, property}" }, 400);
  if (kind === "clip" && !/^Assets\/.+\.anim$/.test(body?.clipPath ?? "")) return c.json({ error: "clipPath must be Assets/....anim" }, 400);
  if (kind === "material" && !/^Assets\/.+\.mat$/.test(body?.clipPath ?? "")) return c.json({ error: "clipPath must be Assets/....mat" }, 400);

  fs.mkdirSync(config.screenshotDir, { recursive: true });
  const file = path.join(config.screenshotDir, `values-read-${Date.now().toString(36)}-${frameSeq++}.json`);
  fs.writeFileSync(file, JSON.stringify({ items: bindings }), "utf-8");
  const args = ["-kind", kind, "-bindingsFile", file];
  if (body?.clipPath) args.push("-clipPath", body.clipPath);
  if (body?.avatarId) args.push("-avatarId", body.avatarId);
  if (body?.scenePath) args.push("-scenePath", body.scenePath);

  let result = null as { avatar: string; items: unknown[] } | null;
  let error = null as string | null;
  try {
    await runUnityJob({ executeMethod: "UnibridgeTools.ReadBindingValues", idempotent: true, extraArgs: args }, (line) => {
      const m = VALUES_LINE.exec(line);
      if (m) result = JSON.parse(m[1]);
      const e = VALUES_ERROR.exec(line);
      if (e) error = e[1];
    });
  } catch (e) {
    return c.json({ error: error ?? (e instanceof Error ? e.message : String(e)) }, 500);
  } finally {
    fs.rmSync(file, { force: true });
  }
  if (!result) return c.json({ error: error ?? "Unity did not return the values" }, 500);
  return c.json(result);
});

// ---------------------------------------------------------------------------
// GET /api/preview/object?assetPath=...|targetId=...&width=&height=&yaw=&pitch=
//
// 選んだ物のプレビュー（画面の「Preview」パネル）。Unity が自分で描いて返す
// （Inspector の下のプレビュー欄を撮るのではない。UnibridgePreview.cs）。
// 描けない物は 204。読むだけなので仕事の列は通さず、常駐へ直接頼む。
// アップロード・取り込みの最中は待たずに `editor_window_unity_busy` で断る
// ---------------------------------------------------------------------------
const OBJECT_LINE = /^\[UnibridgePreview\] object (\{.*\})$/;
let objectSeq = 0;

previewRouter.get("/object", async (c) => {
  const assetPath = c.req.query("assetPath") ?? "";
  const targetId = c.req.query("targetId") ?? "";
  if (!assetPath && !targetId) return c.json({ error: "assetPath or targetId is required" }, 400);
  const outPath = path.join(config.screenshotDir, `object-preview-${objectSeq++}.img`);
  const args = ["-out", outPath];
  for (const k of ["width", "height", "yaw", "pitch", "distance"]) {
    const v = numberParam(c, k);
    if (v !== null) args.push(`-${k}`, v);
  }
  const rev = c.req.query("rev");
  if (rev && /^[\w-]{1,32}$/.test(rev)) args.push("-rev", rev);
  if (assetPath) args.push("-assetPath", assetPath);
  else args.push("-targetId", targetId);
  const scenePath = c.req.query("scenePath");
  if (!assetPath && scenePath) args.push("-scenePath", scenePath);

  let meta: { kind?: string; format?: string } | null = null;
  const lines: string[] = [];
  try {
    await runUnityJob(
      { executeMethod: "UnibridgeTools.RenderObjectPreview", idempotent: true, failIfBusy: true, extraArgs: args },
      (line) => {
        lines.push(line);
        const m = OBJECT_LINE.exec(line);
        if (m) meta = JSON.parse(m[1]);
      }
    );
    const got = meta as { kind?: string; format?: string } | null;
    if (!got || got.kind === "none" || !fs.existsSync(outPath)) return c.body(null, 204);
    const buf = fs.readFileSync(outPath);
    c.header("Content-Type", got.format === "png" ? "image/png" : "image/jpeg");
    c.header("Cache-Control", "no-store");
    c.header("X-Preview-Kind", String(got.kind ?? ""));
    return c.body(buf);
  } catch (e) {
    if (e instanceof CodedError) return c.json(e.body(), 409);
    return c.json({ error: e instanceof Error ? e.message : String(e), logs: lines.slice(-10) }, 500);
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

// ---------------------------------------------------------------------------
// 押し出し型のストリーム
//
// `/frame` は「1枚頼む → 届くのを待つ → 次を頼む」なので、**1枚ごとに往復の時間が
// まるごと乗る**。手元では1枚約60msで16fps出るが、往復100msの回線では6fps、
// 200msでは4fpsまで落ちる（ローカル以外から使うと遅い、の主な原因）。
//
// ここでは接続を開いたままにして、描けた順に流す。視点・枠の大きさ・受け取った
// 番号（ack）は `POST /stream/:sid` で別に送ってもらう。
//
//   - **描くのは1枚ずつ**（常駐へ直接・直列）。編集などが割り込めるのは `/frame` と同じ
//   - **受け取りが追いついていない枚数が ACK_WINDOW を超えたら描かない。**
//     回線が細いと古い絵が溜まり、視点を動かしてから絵が追いつくまでが延びる
//   - **同じ絵が続くなら送らない**（視点が止まっていてシーンも変わらない間）。
//     描くこと自体はやめない（シーンの変化に気づけなくなる）が、間隔を空ける
//
// 形式（application/octet-stream）: [4バイト長][JSONの見出し][4バイト長][本体] の繰り返し。
// 最初の1件は {type:"hello", sid, codec}（本体は0バイト）。
//
// **`codec=h264` を頼まれ、ffmpeg で符号化できるなら動画で流す**（video-encoder.ts）。
// 本体は AVCC の1枚分で、デコーダの設定（avcC）が変わったときだけ、その前に
// {type:"config"}（本体が avcC）が来る。符号化に失敗したら、その配信は以後 JPEG に
// 切り替える（見出しの codec で分かる）。
//
// **動画のビットレートは回線に合わせて変える**（rate-control.ts）。ack が遅れ始めたら
// 1枚あたりの量を減らし、枚数を保つ。今の値は見出しの bitrate に載る。
// ---------------------------------------------------------------------------

type StreamSession = {
  pose: Record<string, number> | null;
  /**
   * Preview タブの選んだ物（UnibridgePreview.cs）。あれば Scene ではなくこれを描く。視点は pose の
   * yaw・pitch・distance（寄り。1 で形に合わせた距離）だけを使う。rev は画面が数えた中身の変化の番号
   */
  object?: { assetPath?: string; targetId?: string; rev: string };
  /** Game ビュー（シーンのカメラから見た絵。視点は使わない） */
  game: boolean;
  width: number;
  height: number;
  quality: number;
  scenePath?: string;
  /** 縁取る物（Hierarchy で選んでいる物の id）。Unity の Scene ビューと同じく選んだ物をオレンジで縁取る */
  selectedId?: string;
  /** Scene の表示（描き方・グリッド・空。`sceneViewFlags` の形）。Game ビューには効かない */
  view?: string;
  /**
   * 画面が頼んだ枠の大きさ。動画を流している間は width・height（描く・符号化する大きさ）と別になりうる
   * （scheduleResize）。その間は縦横比だけこちらに合わせて描く
   */
  wantWidth: number;
  wantHeight: number;
  /** 温めておいた次のエンコーダ（warmSpare） */
  spare: H264Encoder | null;
  resizeTimer: ReturnType<typeof setTimeout> | null;
  /** 送る形式。動画にできなければ jpeg */
  codec: "jpeg" | "h264";
  encoderInfo: VideoEncoderInfo | null;
  encoder: H264Encoder | null;
  rate: RateController;
  /** 常駐へつなぎっぱなしにした線（frame-stream.ts）。張れなければ null で、1枚ずつ `/run` で頼む */
  frames: UnityFrameStream | null;
  /** 線が張れなかったとき、次に試す時刻（古い常駐は `/preview-stream` を持たない） */
  framesRetryAt: number;
  ack: number;
  /**
   * 受け取った更新の通し番号の最大。更新は重ねて送られてくる（往復を待たない）ので、
   * 順番が入れ替わって**古い視点で上書きしない**ために使う
   */
  lastUpdate: number;
  /** 最後に視点を変えた更新の通し番号（1枚ごとに返し、画面が操作から表示までを測る） */
  poseN: number;
  /** 画面が実際に描けている fps（更新で知らせてくる。0 は分からない） */
  clientFps: number;
  /** 視点などが変わったら進める。同じ絵の判定に使う */
  version: number;
  /** 最後に version を進めた時刻（performance.now） */
  changedAt: number;
  /** POST が来たら起こす */
  wake: (() => void) | null;
  /** 視点などが変わったら呼ぶ（すぐ次の1枚を頼む。配信の側が入れる） */
  onChange: (() => void) | null;
};

/**
 * 画面が描ける速さに合わせた、送る間隔の下限（ms）。★画面が描けるより速く送ると、描けない分が溜まって
 * 遅れていった（MSE で 60fps 送って 10fps しか描けず、受け取ってから描くまで 0.4 秒。2026-11-13、
 * 手元の Chrome の実測）。描けている fps の 1.25 倍までにする（それより速く描けるようになれば、
 * 画面の fps も上がって間隔は縮む）
 */
function clientInterval(session: { clientFps: number }): number {
  return session.clientFps >= 1 ? 1000 / (session.clientFps * 1.25) : 0;
}

const streamSessions = new Map<string, StreamSession>();

/** エンコーダの fps の設定（動かしている間の押し出しの速さ。止まっている間はこれより少なく流れる） */
const ENCODER_FPS = 60;
/** 枠の大きさが変わってから、本当の大きさのエンコーダを温め始めるまで（引いている間は作らない） */
const RESIZE_SETTLE_MS = 150;

/**
 * 温めたエンコーダを用意しておく（作ってから最初の1枚まで 220〜300ms かかる。2026-11-19、tofu の NVENC）。
 * 配信が次に使う大きさ・形のもの。前の分は閉じる
 */
function warmSpare(s: StreamSession, width: number, height: number, pixFmt: "rgb24" | "rgba" | "nv12"): H264Encoder | null {
  if (!s.encoderInfo || s.codec !== "h264") return null;
  if (s.spare && s.spare.width === width && s.spare.height === height && s.spare.pixFmt === pixFmt) return s.spare;
  s.spare?.close();
  const bitrate = s.rate.bitrate(maxBitrateFor(width, height, ENCODER_FPS));
  s.spare = takePooledEncoder(width, height, pixFmt, bitrate) ?? new H264Encoder(s.encoderInfo, width, height, bitrate, pixFmt, ENCODER_FPS, true);
  return s.spare;
}

// ---------------------------------------------------------------------------
// 温めたエンコーダの置き場。★配信を開いてから1枚目が出るまでの待ちは、ほとんどがエンコーダの起き上がり
// （tofu の NVENC で 190〜250ms。Unity が描くのは約 20ms）だった。タブを切り替えた・画面に戻った・読み直した
// ときは、たいてい同じ大きさで開き直すので、閉じた配信と同じ大きさの温めたものを少しの間取っておく（2026-11-19）
// ---------------------------------------------------------------------------
const POOL_TTL_MS = 15 * 60 * 1000;
/** 最後に取り置いた大きさ（backend を起動し直したあとも、その大きさを温めておくため） */
const POOL_SIZES_FILE = () => path.join(config.configDir, "stream-encoder-sizes.json");
const POOL_MAX = 2;
const encoderPool: { enc: H264Encoder; until: number }[] = [];

function prunePool() {
  const now = Date.now();
  for (let i = encoderPool.length - 1; i >= 0; i--) {
    if (encoderPool[i].until < now) {
      encoderPool[i].enc.close();
      encoderPool.splice(i, 1);
    }
  }
}
setInterval(prunePool, 30_000).unref?.();

function takePooledEncoder(width: number, height: number, pixFmt: string, bitrate: number): H264Encoder | null {
  prunePool();
  const i = encoderPool.findIndex(
    (p) =>
      p.enc.width === width && p.enc.height === height && p.enc.pixFmt === pixFmt &&
      Math.max(p.enc.bitrate, bitrate) / Math.max(1, Math.min(p.enc.bitrate, bitrate)) < 1.3
  );
  if (i < 0) return null;
  return encoderPool.splice(i, 1)[0].enc;
}

/** 閉じた配信の大きさで、温めたものを置いておく（次に同じ大きさで開いたときに使う） */
function poolEncoderLike(s: StreamSession) {
  const e = s.encoder ?? s.spare;
  if (!s.encoderInfo || !e) return;
  prunePool();
  if (encoderPool.some((p) => p.enc.width === e.width && p.enc.height === e.height && p.enc.pixFmt === e.pixFmt)) return;
  while (encoderPool.length >= POOL_MAX) encoderPool.shift()!.enc.close();
  // ★次の配信の初めのビットレートで作る（閉じた配信が回線に合わせて下げた値で作ると、次の配信の初めの値と
  //   離れていて使われず、作り直しになった）
  const bitrate = new RateController().bitrate(maxBitrateFor(e.width, e.height, ENCODER_FPS));
  encoderPool.push({ enc: new H264Encoder(s.encoderInfo, e.width, e.height, bitrate, e.pixFmt, ENCODER_FPS, true), until: Date.now() + POOL_TTL_MS });
  try {
    fs.writeFileSync(POOL_SIZES_FILE(), JSON.stringify(encoderPool.map((p) => ({ width: p.enc.width, height: p.enc.height, pixFmt: p.enc.pixFmt, bitrate: p.enc.bitrate }))));
  } catch {
    // 覚えられなくても、この backend の間は効く
  }
}

/** backend を起動したら、前に取り置いていた大きさを温めておく（反映の直後に開いても待たない） */
export async function warmEncoderPoolAtStartup(): Promise<void> {
  let sizes: { width: number; height: number; pixFmt: "rgb24" | "rgba" | "nv12"; bitrate: number }[] = [];
  try {
    sizes = JSON.parse(fs.readFileSync(POOL_SIZES_FILE(), "utf-8"));
  } catch {
    return;
  }
  const info = await probeVideoEncoder();
  if (!info || !Array.isArray(sizes)) return;
  for (const z of sizes.slice(0, POOL_MAX)) {
    if (![z.width, z.height].every((v) => Number.isFinite(v) && v >= 64 && v <= 3840) || !["rgb24", "rgba", "nv12"].includes(z.pixFmt)) continue;
    const bitrate = new RateController().bitrate(maxBitrateFor(z.width, z.height, ENCODER_FPS));
    encoderPool.push({ enc: new H264Encoder(info, z.width, z.height, bitrate, z.pixFmt, ENCODER_FPS, true), until: Date.now() + POOL_TTL_MS });
  }
}

/** 線で描くときの画素の形（Scene と Preview は NV12、Game は RGB） */
const pushFormat = (s: StreamSession): "rgb24" | "nv12" => (s.game ? "rgb24" : "nv12");

/**
 * 枠の大きさが変わった。動画を流している間は、落ち着く（RESIZE_SETTLE_MS 変わらない）まで今の大きさのまま
 * 縦横比だけ新しい枠で描き（画面が引き伸ばす）、落ち着いたら温めたエンコーダが起き上がってから大きさを替える
 */
function scheduleResize(s: StreamSession) {
  if (s.resizeTimer) clearTimeout(s.resizeTimer);
  s.resizeTimer = setTimeout(() => {
    s.resizeTimer = null;
    const w = s.wantWidth;
    const h = s.wantHeight;
    if (w === s.width && h === s.height) return;
    const spare = warmSpare(s, w, h, pushFormat(s));
    const apply = () => {
      if (s.wantWidth !== w || s.wantHeight !== h) return; // その間にまた変わった（次の予定が替える）
      s.width = w;
      s.height = h;
      s.version += 1;
      s.changedAt = performance.now();
      s.onChange?.();
      s.wake?.();
    };
    if (!spare) return apply();
    void spare.ready.then(apply);
  }, RESIZE_SETTLE_MS);
}

/**
 * 流している配信を全部起こす（次のコマをすぐ描く）。視点の POST 以外でシーンが変わったとき
 * （スライダーを引いている間の値の送りなど）に呼ぶ。止まっている間は最大 0.4 秒眠っているため
 */
// 常駐が外で変わったファイル（描き直したテクスチャなど）を読み込んだら、Scene の配信を描き直す
onOutsideAssetRefresh(() => wakePreviewStreams());
// 画面・Claude の書き換え（Inspector の値・有効/無効・コンポーネントの増減・メニュー）が終わったら描き直す
onProjectWritten(() => wakePreviewStreams());

export function wakePreviewStreams(): void {
  for (const session of streamSessions.values()) {
    // 絵が変わる（刻みで頼む対象にする。preview の stream の ticking）
    session.version += 1;
    session.changedAt = performance.now();
    session.onChange?.();
    session.wake?.();
  }
}

/**
 * 受け取りが追いついていない枚数の上限。
 *
 * 毎秒の枚数は「この値 ÷ 往復時間」で頭打ちになる（2 では往復100msで約10fps、
 * 200msで約5fpsだった。遅延を足した中継で実測）。回線に乗っている途中の枚数は
 * どのみち往復時間ぶんあるので、帯域に余裕があるうちは広げても遅れは増えない。
 * 帯域が足りなければ ack が遅れるので、この値が溜まり過ぎの歯止めになる
 */
const ACK_WINDOW = 6;
/**
 * 送る間隔の下限（30fps）。
 * ★50ms（20fps）にしていて、手元の回線でも 20fps で頭打ちだった（本人の指摘）。tofu の実測で
 *   Unity の1枚は 960×544 で約17ms、1280×720 で約25ms（常駐への往復込み）なので 30fps に収まる。
 *   これより詰めると、Unity の手がほぼ配信だけで埋まり、Inspector などの頼みが待たされる
 */
const MIN_INTERVAL_MS = 33;
/**
 * つなぎっぱなしの線で描くときの間隔の下限（60fps）。
 * 1枚ごとの往復とファイルが無くなり、Unity は GPU を待たずに読むので、30fps の天井を越えられる
 */
const PUSH_INTERVAL_MS = 1000 / 60;
/**
 * Scene で、変わったらすぐ頼むときに重ねて頼む枚数の上限。★3 枚だと、新しい視点が前の2枚の後ろで
 *   待ち、視点を変えてから描き始めるまで 44ms 掛かった（Unity の1枚は 16〜26ms）。2 枚なら空いた所へ
 *   その時点の一番新しい視点で頼める
 */
const AHEAD_ON_DEMAND = 2;
/** Scene で、変わったらすぐ頼むときの頼みの間の下限（ms）。60Hz の更新を取りこぼさない程度に詰める */
const CHANGE_GAP_MS = 10;
/** Game で、動きが止まってから 60Hz の刻みで頼み続ける時間（ms） */
const TICK_LINGER_MS = 250;
/** つなぎっぱなしの線で、重ねて頼んでおく枚数の上限 */
const AHEAD_PUSH = 3;
/** 同じ絵が続いた時の間隔の上限 */
const IDLE_INTERVAL_MS = 400;
/**
 * 動画で、絵が止まった後にも同じ絵を符号化して送る枚数。
 *
 * 動かしている間は1枚あたりの量が少なくて粗い。止まった後に同じ絵を重ねて送ると、
 * 差分として細部が足されて綺麗になる。デコーダが最後の1枚を抱えたまま出さない
 * 環境（MSE）でも、これで最後の絵が出る
 */
const REFINE_FRAMES = 3;

const POSE_KEYS = ["targetX", "targetY", "targetZ", "yaw", "pitch", "distance"] as const;

function readPose(raw: unknown): Record<string, number> | null {
  if (!raw || typeof raw !== "object") return null;
  const out: Record<string, number> = {};
  for (const k of POSE_KEYS) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    out[k] = v;
  }
  // 平行投影（1 / 0）。無ければ透視
  out.ortho = (raw as Record<string, unknown>).ortho === true ? 1 : 0;
  return out;
}

/**
 * 動画で流す大きさ。★NVENC は小さすぎる枠（短い辺が百数十 px 未満）を「Frame Dimension less than the minimum
 * supported value」と断り、配信が作り直しを繰り返した（2026-11-19、tofu のログ。隠れかけた細いパネル）。
 * 縦横比を保ったまま短い辺を VIDEO_MIN_SIDE まで広げる（画面は枠に合わせて縮めて出す）
 */
const VIDEO_MIN_SIDE = 160;
function videoSize(w: number, h: number): { width: number; height: number } {
  const k = Math.max(1, VIDEO_MIN_SIDE / Math.max(1, Math.min(w, h)));
  if (k === 1) return { width: w, height: h };
  const even = (v: number, max: number) => Math.min(max, Math.ceil((v * k) / 2) * 2);
  return { width: even(w, 3840), height: even(h, 2160) };
}

function clampSize(v: unknown, fallback: number, max: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : fallback;
  return Math.max(64, Math.min(max, n));
}

/** 常駐の応答の行（`[UnityDaemon] X 完了 (Nms)`）。Unity の中で掛かった時間 */
const DONE_LINE = /^\[UnityDaemon\] \S+ 完了 \((\d+)ms\)$/;

type RenderedFrame = {
  buf: Buffer;
  pose: unknown;
  unityMs: number;
  jobMs: number;
  /** 画素の形（動画のときだけ意味がある） */
  format: "rgb24" | "rgba" | "nv12";
  /** つなぎっぱなしの線で描いたか */
  pushed: boolean;
  /** 線のとき、Unity が描き始めてから GPU から読めるまで */
  readbackMs?: number;
  /** 線のとき、Unity が頼みを受け取ってから描き始めるまで */
  queueMs?: number;
};

/** 線を使えるなら返す（張っていなければ張る）。使えなければ null */
function frameStreamFor(s: StreamSession): UnityFrameStream | null {
  if (!config.unityDaemon.enabled) return null;
  if (s.frames && !s.frames.closed) return s.frames;
  if (s.frames) {
    // 切れた（常駐の起動し直し・古い常駐で断られた）。少し置いてから張り直す
    s.frames = null;
    s.framesRetryAt = Date.now() + 5000;
  }
  if (Date.now() < s.framesRetryAt) return null;
  let projectPath: string;
  try {
    projectPath = requireCurrentProjectPath();
  } catch {
    return null;
  }
  const port = liveDaemonPort(projectPath);
  if (port === null) return null;
  s.frames = new UnityFrameStream(port);
  return s.frames;
}

/**
 * 1枚描く。動画で、視点が決まっている（か Game ビュー）なら、つなぎっぱなしの線で頼む。
 * 視点の無い1枚（自動で寄せる）と、線が使えないときは今までどおり `/run` で頼む
 */
function objectArgs(s: StreamSession): string[] {
  const o = s.object!;
  const args = ["-width", String(s.width), "-height", String(s.height), "-nv12", "1", "-objectPreview", "1", "-rev", o.rev];
  if (o.assetPath) args.push("-assetPath", o.assetPath);
  else if (o.targetId) args.push("-targetId", o.targetId);
  for (const k of ["yaw", "pitch", "distance"] as const) args.push(`-${k}`, String(s.pose?.[k] ?? (k === "distance" ? 1 : 0)));
  if (s.scenePath) args.push("-scenePath", s.scenePath);
  return args;
}

async function renderFrame(s: StreamSession): Promise<RenderedFrame> {
  if (s.object) {
    // ★Preview は線（h264）でしか描かない。描けなければ（古い常駐・動画にできない）画面は1枚ずつの頼みに戻る
    if (s.codec !== "h264") throw new Error("object-preview-needs-stream");
    let stream = frameStreamFor(s);
    if (!stream) {
      // ★backend を起動し直した直後は、仕事を1つ頼むまで常駐の口を知らない（Scene は最初の1枚を `/run` で
      //   描くので気づかなかった）。小さい1枚を `/run` で頼んで常駐を起こし・口を知ってから線で描く。
      //   描けない物（見つからない等）の理由もここで返る
      const wakeOut = path.join(config.screenshotDir, `object-preview-wake-${objectSeq++}.img`);
      await runUnityJob({
        executeMethod: "UnibridgeTools.RenderObjectPreview",
        idempotent: true,
        failIfBusy: true,
        extraArgs: [
          "-out", wakeOut,
          "-width", "32", "-height", "32",
          ...(s.object.assetPath ? ["-assetPath", s.object.assetPath] : ["-targetId", s.object.targetId ?? ""]),
          ...(s.scenePath ? ["-scenePath", s.scenePath] : []),
        ],
      }).finally(() => fs.rmSync(wakeOut, { force: true }));
      s.framesRetryAt = 0;
      stream = frameStreamFor(s);
      if (!stream) throw new Error("object-preview-needs-stream");
    }
    const t0 = Date.now();
    const f = await stream.request(objectArgs(s));
    return {
      buf: f.buf,
      pose: null,
      unityMs: Math.round(f.renderMs),
      jobMs: Date.now() - t0,
      format: f.format,
      pushed: true,
      readbackMs: Math.round(f.readbackMs),
      queueMs: Math.round(f.queueMs),
    };
  }
  if (s.codec === "h264" && (s.game || s.pose)) {
    const stream = frameStreamFor(s);
    if (stream) {
      const args = ["-width", String(s.width), "-height", String(s.height)];
      // ★Unity の GPU で上下を返した NV12 にして読む（読む量が RGBA の 3/8、ffmpeg の vflip と色の変換が要らない。
      //   1920×1080 で読み出し 33ms・符号化 12ms かかっていた。2026-11-19 の実測。docs/decisions.md）
      if (!s.game) args.push("-nv12", "1");
      if (s.game) args.push("-gameView", "1");
      else if (s.pose) for (const k of POSE_KEYS) args.push(`-${k}`, String(s.pose[k]));
      if (!s.game && s.pose?.ortho) args.push("-ortho", "1");
      if (s.scenePath) args.push("-scenePath", s.scenePath);
      if (!s.game && s.selectedId) args.push("-selectedId", s.selectedId);
      if (!s.game && s.view) args.push("-sceneView", s.view);
      const aspect = s.wantWidth / s.wantHeight;
      if (!s.game && Math.abs(aspect - s.width / s.height) > 0.002) args.push("-aspect", aspect.toFixed(5));
      const t0 = Date.now();
      try {
        const f = await stream.request(args);
        return {
          buf: f.buf,
          pose: null,
          unityMs: Math.round(f.renderMs),
          jobMs: Date.now() - t0,
          format: f.format,
          pushed: true,
          readbackMs: Math.round(f.readbackMs),
          queueMs: Math.round(f.queueMs),
        };
      } catch {
        // 線が切れた・Unity が描けなかった（Game のカメラが無いなど）。この1枚は `/run` で頼み、
        // 理由のある失敗はそちらで画面に返す
      }
    }
  }
  return renderOnce(s);
}

async function renderOnce(s: StreamSession): Promise<RenderedFrame> {
  const outPath = path.join(config.screenshotDir, `preview-frame-${frameSeq++}.jpg`);
  const args = [
    "-out", outPath,
    "-width", String(s.width),
    "-height", String(s.height),
    "-quality", String(s.quality),
  ];
  // 動画にするときは符号化せずに画素で受け取る（JPEG を解き直すと時間と画質を失う）
  if (s.codec === "h264") args.push("-format", "raw");
  if (s.game) args.push("-gameView", "1");
  else if (s.pose) for (const k of POSE_KEYS) args.push(`-${k}`, String(s.pose[k]));
  if (!s.game && s.pose?.ortho) args.push("-ortho", "1");
  if (s.scenePath) args.push("-scenePath", s.scenePath);
  if (!s.game && s.selectedId) args.push("-selectedId", s.selectedId);
  if (!s.game && s.view) args.push("-sceneView", s.view);

  let poseJson: string | null = null;
  let unityMs = 0;
  const t0 = Date.now();
  try {
    await runUnityJob(
      { executeMethod: "UnibridgeTools.RenderPreviewFrame", idempotent: true, failIfBusy: true, extraArgs: args },
      (line) => {
        const m = POSE_LINE.exec(line);
        if (m) poseJson = m[1];
        const d = DONE_LINE.exec(line);
        if (d) unityMs = Number(d[1]);
      }
    );
    const jobMs = Date.now() - t0;
    const buf = fs.readFileSync(outPath);
    return { buf, pose: poseJson ? JSON.parse(poseJson) : null, unityMs, jobMs, format: "rgb24", pushed: false };
  } finally {
    try {
      fs.unlinkSync(outPath);
    } catch {
      // 描けなかった場合は存在しない
    }
  }
}

previewRouter.get("/stream", async (c) => {
  const sid = crypto.randomUUID();
  const encoderInfo = c.req.query("codec") === "h264" ? await probeVideoEncoder() : null;
  const session: StreamSession = {
    pose: null,
    game: c.req.query("game") === "1",
    // 上限は 4K（画面はこれより小さく頼む。上限を決めるのは画面の streamSize。2026-11-19、NV12 で速くなったので測るために広げた）
    width: clampSize(Number(c.req.query("width")), 960, 3840),
    height: clampSize(Number(c.req.query("height")), 540, 2160),
    quality: clampSize(Number(c.req.query("quality") ?? 75), 75, 95),
    scenePath: c.req.query("scenePath") || undefined,
    view: sceneViewFlags(c.req.query("view")),
    wantWidth: 0,
    wantHeight: 0,
    spare: null,
    resizeTimer: null,
    codec: encoderInfo ? "h264" : "jpeg",
    encoderInfo,
    encoder: null,
    rate: new RateController(),
    frames: null,
    framesRetryAt: 0,
    ack: 0,
    lastUpdate: 0,
    poseN: 0,
    clientFps: 0,
    version: 0,
    changedAt: 0,
    wake: null,
    onChange: null,
  };
  if (c.req.query("object") === "1") {
    const assetPath = c.req.query("assetPath") || undefined;
    const targetId = c.req.query("targetId") || undefined;
    if (!assetPath && !targetId) return c.json({ error: "assetPath or targetId is required" }, 400);
    session.object = { assetPath, targetId, rev: (c.req.query("rev") ?? "0").slice(0, 32) };
    const num = (k: string, d: number) => {
      const v = Number(c.req.query(k));
      return Number.isFinite(v) ? v : d;
    };
    session.pose = { targetX: 0, targetY: 0, targetZ: 0, yaw: num("yaw", 210), pitch: num("pitch", 10), distance: num("distance", 1), ortho: 0 };
  }
  if (session.codec === "h264") Object.assign(session, videoSize(session.width, session.height));
  session.wantWidth = session.width;
  session.wantHeight = session.height;
  // ★画面が覚えている視点を、開く頼みに載せられる。載っていれば1枚目から線（NV12）で描く。載っていないと
  //   1枚目は自動で寄せる `/run`（RGB）になり、2枚目で線に移るときにエンコーダを作り直して約 240ms 止まった
  if (!session.object && c.req.query("distance") !== undefined) {
    const num = (k: string) => Number(c.req.query(k));
    session.pose = readPose({
      targetX: num("targetX"), targetY: num("targetY"), targetZ: num("targetZ"),
      yaw: num("yaw"), pitch: num("pitch"), distance: num("distance"),
      ortho: c.req.query("ortho") === "1",
    });
  }
  // 1枚目を描いている間にエンコーダを温めておく（ffmpeg の起動とハードウェアのエンコーダの初期化を隠す）
  warmSpare(session, session.width, session.height, pushFormat(session));
  streamSessions.set(sid, session);
  /** 閉じる片付けを1回だけ（cancel と abort の両方が来る） */
  let closedOnce = false;
  // どの端末がどの映し方で受けているか（WebCodecs・MSE）。スマホだけちらつく、などを追うため
  if (encoderInfo) {
    const sink = c.req.query("sink") === "mse" ? "MSE" : "WebCodecs";
    reportLog("unity", `[Preview] 動画を ${sink} で映します（${c.req.header("user-agent") ?? "?"}）`);
  }

  const signal = c.req.raw.signal;
  let seq = 0;
  /** 前に送った絵（同じ絵かを比べる。hash を取ると 1280×720 の画素で数ms掛かった） */
  let lastBuf: Buffer | null = null;
  let lastVersion = -1;
  let idle = MIN_INTERVAL_MS;
  let refine = 0;
  /**
   * 自動で寄せて決まった視点を、次に送る1枚に載せる。★h264 では寄せた1枚を送らずに描き直すので、
   *   画面に視点が届かず、「フレームに合わせる」のあと視点が無いままドラッグが効かなかった（2026-12-06）
   */
  let carryPose: unknown = null;

  type RenderJob = {
    started: number;
    version: number;
    /** 頼んだ時点の視点の更新番号 */
    poseN: number;
    askedPose: Record<string, number> | null;
    codec: StreamSession["codec"];
    /** 頼んだ時点の枠の大きさ（この縦横比で描いた。描いた大きさは width・height） */
    want: string;
    promise: Promise<RenderedFrame>;
  };
  /** 先に頼んである次の1枚（つなぎっぱなしの線では数枚） */
  const ahead: RenderJob[] = [];
  /** 直前の1枚が前と違う絵だったか（動いている間だけ重ねて頼む） */
  let moving = false;
  /** 最後に頼んだ1枚の version */
  let askedVersion = -1;
  const startRender = (): RenderJob => {
    askedVersion = session.version;
    const job: RenderJob = {
      started: Date.now(),
      version: session.version,
      poseN: session.poseN,
      askedPose: session.pose,
      codec: session.codec,
      want: `${session.wantWidth}x${session.wantHeight}`,
      // 頼む中身（視点・大きさ）はこの時点の session で決まる（renderOnce は await の前に引数を組む）
      promise: renderFrame(session),
    };
    // 配信を閉じて受け取られなかった分の失敗を、拾われない reject にしない
    job.promise.catch(() => undefined);
    return job;
  };

  /** つなぎっぱなしの線で動画を流せるか（重ねて頼み、決まった間隔で描かせられる） */
  const pushing = () =>
    session.frames !== null && !session.frames.closed && session.codec === "h264" && (session.game || session.pose !== null);

  /**
   * ★動いている間は、決まった間隔（60Hz の 16.67ms、画面が追いつかなければその fps）の刻みで1枚ずつ頼む。
   *   以前は「1枚を待つ間に 16ms ごと」「送った後に間隔が過ぎていれば」と、送る流れの合間に頼んでいて、
   *   描き始めの間隔が 16〜33ms にばらついた。画面は描き始めた時刻（capturedAt）に合わせて描くので
   *   （lib/video-sink.ts）、刻みが揃っていれば描く間隔も揃う（2026-11-13、cramgent からの実測）。
   *   重ねられる数（AHEAD_PUSH）や受け取りの遅れ（ACK_WINDOW）で頼めない刻みは飛ばす（刻みはずらさない）
   */
  let tickTimer: ReturnType<typeof setTimeout> | null = null;
  let gridAt = 0;
  /** 刻みで頼んだ1枚を待っている pull を起こす */
  let onTicked: (() => void) | null = null;
  /**
   * 刻みで頼むのは Game だけ（視点と関わりなく動く）。★「直前の1枚が前と同じ絵だった」だけで刻みを
   *   止めていたら、刻みの外で頼み直していたので、変わってから 250ms は刻み続ける
   */
  const ticking = () =>
    pushing() &&
    session.game &&
    !signal.aborted &&
    (moving || performance.now() - session.changedAt < TICK_LINGER_MS);

  /**
   * Scene は視点などが変わったらすぐ頼む（POST の onChange と、1枚送るたび）。
   * ★60Hz の刻みで頼んでいた間は、刻みと視点の更新（どちらも 60Hz で、時計が別）がずれて、刻みの直前に
   *   届いた視点は次の刻みまで待ち、刻みの間に2つ届くと1つを飛ばした（描けたのは 45fps 前後、操作から
   *   表示まで 130〜150ms。2026-11-13、cramgent の実測）。画面は視点を変えた時刻に合わせて描くので
   *   （lib/video-sink.ts）、頼む時機が揃っている必要はない。重ねて頼めるのは AHEAD_PUSH 枚と
   *   ACK_WINDOW まで、間は CHANGE_GAP_MS 以上空ける
   */
  const onDemand = () => pushing() && !session.game && !signal.aborted;
  let lastAskAt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  const requestNow = () => {
    if (!onDemand() || session.version === askedVersion) return;
    if (ahead.length >= AHEAD_ON_DEMAND || seq + 1 + ahead.length - session.ack >= ACK_WINDOW) return; // 1枚送ったらまた呼ぶ
    const gap = Math.max(CHANGE_GAP_MS, clientInterval(session)) - (performance.now() - lastAskAt);
    if (gap > 0) {
      retryTimer ??= setTimeout(() => {
        retryTimer = null;
        requestNow();
      }, gap);
      return;
    }
    lastAskAt = performance.now();
    ahead.push(startRender());
    session.wake?.();
  };
  // POST の中から呼ばれる。描かせるのはこの配信のプロジェクトの Unity（下の inScope）
  session.onChange = () => inScope(requestNow);

  const tick = () => {
    tickTimer = null;
    if (!ticking()) {
      gridAt = 0;
      return;
    }
    // 視点などが変わっていない刻みは飛ばす（同じ絵を描かない。同じ視点の1枚を重ねると、画面はそれを
    // 捨てるので「描けていない」と数えて送る速さを下げていた）。値の送りは version を進める
    // （wakePreviewStreams）。Game は視点と関わりなく動くので、動いている間は毎回描く
    const fresh = session.version !== askedVersion || (session.game && moving);
    if (fresh && ahead.length < AHEAD_PUSH && seq + 1 + ahead.length - session.ack < ACK_WINDOW) {
      ahead.push(startRender());
      onTicked?.();
    }
    const T = Math.max(PUSH_INTERVAL_MS, clientInterval(session));
    const now = performance.now();
    // 刻みから1つ以上遅れた（イベントループが詰まった）ら、今から刻み直す
    gridAt = gridAt && now - gridAt < T ? gridAt + T : now + T;
    tickTimer = setTimeout(tick, Math.max(0, gridAt - performance.now()));
  };
  const startTicking = () => {
    if (tickTimer || !ticking()) return;
    gridAt = performance.now() + Math.max(PUSH_INTERVAL_MS, clientInterval(session));
    tickTimer = setTimeout(tick, Math.max(0, gridAt - performance.now()));
  };
  signal.addEventListener("abort", () => {
    if (tickTimer) clearTimeout(tickTimer);
    if (retryTimer) clearTimeout(retryTimer);
    session.onChange = null;
    onTicked?.();
  });
  /** 刻みで次の1枚が頼まれるまで待つ（最大 interval の2倍） */
  const waitTicked = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(done, ms);
      function done() {
        clearTimeout(t);
        onTicked = null;
        resolve();
      }
      onTicked = done;
    });

  /**
   * 1枚の符号化を待つ上限。ふだんは数 ms。以前は 5 秒で、詰まると作り直しまで 5 秒止まっていた
   */
  const ENCODE_TIMEOUT_MS = 1000;
  /** 続けて動画にできなかった回数（3 回続いたら JPEG に切り替える） */
  let encodeFailures = 0;
  /**
   * 動画にする。大きさの違う絵（パネルの大きさを変えた直後に、前の大きさで描かれた絵）は捨てて "skip" を返す。
   * 失敗はエンコーダを作り直して次の絵でやり直し、3 回続いたらこの配信は以後 JPEG に切り替える（null を返す）。
   * ★以前は1回の失敗で JPEG（画質 75）に切り替え、その配信の間ずっと荒いままだった（2026-11-12、tofu の
   *   ログに「Raw frame size mismatch: 2764800 bytes for 1096x840」「did not return a frame in time」）
   */
  /** 測るため: この1枚の符号化でエンコーダを作ったか（作った時刻） */
  let newEncoderAt = 0;
  const encode = async (frame: RenderedFrame) => {
    const info = session.encoderInfo;
    if (!info) return null;
    const expected =
      frame.format === "nv12" ? (session.width * session.height * 3) / 2 : session.width * session.height * (frame.format === "rgba" ? 4 : 3);
    if (frame.buf.length !== expected) return "skip" as const;
    // 閉じた配信のためにエンコーダを作らない（閉じる片付けはもう済んでいて、作ると ffmpeg が残る）
    if (signal.aborted) return null;
    try {
      // ★エンコーダは 60fps の設定で作り、動かし始め・止めたときに作り直さない。ビットレートも、
      //   今のエンコーダから 3 割以上離れたときだけ作り直す。作り直しのたびに ffmpeg の起動とキーフレームで
      //   止まり、操作に付いてこなくなっていた（2026-11-12）
      const bitrate = session.rate.bitrate(maxBitrateFor(session.width, session.height, ENCODER_FPS));
      let enc = session.encoder;
      const far = enc ? Math.max(enc.bitrate, bitrate) / Math.max(1, Math.min(enc.bitrate, bitrate)) >= 1.3 : true;
      if (
        !enc ||
        enc.width !== session.width ||
        enc.height !== session.height ||
        far ||
        enc.pixFmt !== frame.format
      ) {
        enc?.close();
        const sp = session.spare;
        const spareFits =
          sp && sp.width === session.width && sp.height === session.height && sp.pixFmt === frame.format &&
          Math.max(sp.bitrate, bitrate) / Math.max(1, Math.min(sp.bitrate, bitrate)) < 1.3;
        if (sp && spareFits) {
          // 温めておいたものを使う（作る待ちが要らない）
          session.spare = null;
          enc = session.encoder = sp;
        } else {
          enc = session.encoder = new H264Encoder(info, session.width, session.height, bitrate, frame.format, ENCODER_FPS);
          newEncoderAt = Date.now();
        }
      }
      const out = await enc.encode(frame.buf, ENCODE_TIMEOUT_MS);
      if (signal.aborted) {
        enc.close();
        return null;
      }
      encodeFailures = 0;
      return out;
    } catch (e) {
      // 配信を閉じたのでエンコーダも閉じた。切り替える相手がいない
      if (signal.aborted) return null;
      session.encoder?.close();
      session.encoder = null;
      if (++encodeFailures < 3) {
        reportLog("unity", `[Preview] 動画にできなかったので、エンコーダを作り直します: ${e instanceof Error ? e.message : String(e)}`, "warn");
        return "skip" as const;
      }
      reportLog(
        "unity",
        `[Preview] 動画にできなかったので、この配信は JPEG に切り替えます: ${e instanceof Error ? e.message : String(e)}`,
        "warn"
      );
      session.encoderInfo = null;
      session.codec = "jpeg";
      return null;
    }
  };
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(done, ms);
      function done() {
        clearTimeout(t);
        session.wake = null;
        signal.removeEventListener("abort", done);
        resolve();
      }
      session.wake = done;
      signal.addEventListener("abort", done);
    });

  // ★pull は読む側（応答を書き出す所）から呼ばれ、この要求のプロジェクトが引き継がれない。
  //   作った時のプロジェクトで動かす（でないと、名乗らない要求として別のプロジェクトの Unity に描かせる）
  const scope = activeProjectId();
  const inScope = <T,>(fn: () => T): T => (scope ? runInProject(scope, fn) : fn());
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(packMessage({ type: "hello", sid, codec: session.codec }));
    },
    pull(controller) {
      return inScope(() => pullFrame(controller));
    },
    cancel() {
      release(true);
      session.wake?.();
    },
  });
  /**
   * この配信が持っている物を片付ける。相手が閉じた（cancel・abort）ときも、こちらが線を閉じるときも通る。
   * ★描くのに失敗して自分で閉じる道が通っておらず、開き直されるたびに温めた ffmpeg が残った
   *   （tofu で 321 個になり、メモリを使い切った）
   * keepWarm は、次の配信のために同じ大きさのエンコーダを取り置く
   */
  function release(keepWarm: boolean) {
    streamSessions.delete(sid);
    if (!closedOnce && keepWarm) poolEncoderLike(session);
    closedOnce = true;
    session.encoder?.close();
    session.spare?.close();
    if (session.resizeTimer) clearTimeout(session.resizeTimer);
    session.frames?.close();
  }
  async function pullFrame(controller: ReadableStreamDefaultController<Uint8Array>) {
    {
      while (!signal.aborted) {
        // 受け取りが追いつくまで描かない（POST の ack で起こされる）
        if (seq - session.ack >= ACK_WINDOW) {
          await sleep(1000);
          continue;
        }
        // 刻みで頼んでいる間は、次の刻みの1枚を待つ（ここで頼むと刻みから外れる）
        // Scene で変わったものが無ければ、POST（視点の更新）が起こすまで待つ。止まった後に細部を足す
        // 数枚（refine）は同じ視点で描き直す
        if (ahead.length === 0 && onDemand() && session.version === askedVersion && refine <= 0) {
          await sleep(IDLE_INTERVAL_MS);
          continue;
        }
        if (ahead.length === 0 && ticking() && tickTimer) {
          await waitTicked(Math.max(PUSH_INTERVAL_MS, clientInterval(session)) * 2);
          if (ahead.length === 0 && ticking()) continue;
        }
        // 先に頼んであった1枚があればそれを使う（下の「次の1枚を先に頼む」）
        const job = ahead.shift() ?? startRender();
        const { started, version, askedPose, codec, poseN, want } = job;
        let frame: RenderedFrame;
        try {
          frame = await job.promise;
        } catch (e) {
          // 理由の分かる失敗は、画面が訳せるようにコードも載せる（Unity が別の作業中なら、
          // 画面は「Unity は○○中」と出し、終わったら自分で開き直す）
          controller.enqueue(
            packMessage({
              type: "error",
              error: e instanceof Error ? e.message : String(e),
              ...(e instanceof CodedError ? { code: e.code, params: e.params } : {}),
            })
          );
          release(false);
          controller.close();
          return;
        }
        // 視点なしで頼んだ1枚は、Unityが決めた視点を以後の起点にする（/frame と同じ）
        if (!askedPose && frame.pose && session.version === version) {
          session.pose = readPose(frame.pose);
          carryPose = frame.pose;
          // ★自動で寄せた1枚（`/run`、RGB）は送らずに、決まった視点で線（NV12）から描き直す。送ると、その1枚の
          //   ためにエンコーダを作り、次の1枚で作り直して約 240ms 止まった。描き直しは数十 ms
          if (codec === "h264" && !frame.pushed && session.pose && !session.game && !session.object && frameStreamFor(session)) {
            session.version += 1;
            continue;
          }
        }
        const same = lastBuf !== null && version === lastVersion && lastBuf.equals(frame.buf);
        lastVersion = version;
        if (!same) refine = REFINE_FRAMES;
        moving = !same;
        if (ticking()) startTicking();
        // 動画は、止まった後も数枚は同じ絵を送って細部を足す
        if (same && !(codec === "h264" && refine > 0)) {
          // 同じ絵。送らずに間隔を空ける（POST が来たらすぐ起きる）。刻みで頼んでいる間は刻みが間隔を決める
          if (!ticking()) {
            idle = Math.min(IDLE_INTERVAL_MS, idle * 2);
            await sleep(idle);
          }
          continue;
        }
        if (same) refine -= 1;
        lastBuf = frame.buf;
        const interval = Math.max(frame.pushed ? PUSH_INTERVAL_MS : MIN_INTERVAL_MS, clientInterval(session));
        idle = interval;
        // ★次の1枚を先に頼む。受け取った絵の比べ・符号化・送り（約10ms）を、次の1枚を Unity が
        //   描いている間に済ませる。順に待っていた間は、30fps の間隔に対して 25fps 前後で止まった。
        //   間隔の下限を過ぎていて、受け取りも追いついているときだけ（動いている間だけ効く）
        if (ticking()) {
          startTicking();
        } else if (
          ahead.length === 0 &&
          codec === session.codec &&
          Date.now() - started >= interval &&
          seq + 1 - session.ack < ACK_WINDOW
        ) {
          ahead.push(startRender());
        }

        let body = frame.buf;
        let encodeMs = 0;
        let newEncoder = false;
        let video: { key: boolean; bitrate?: number } | null = null;
        if (codec === "h264") {
          session.rate.update(Date.now(), maxBitrateFor(session.width, session.height, ENCODER_FPS), seq + 1);
          const encStarted = Date.now();
          newEncoderAt = 0;
          const encoded = await encode(frame);
          encodeMs = Date.now() - encStarted;
          newEncoder = newEncoderAt !== 0;
          // 符号化に失敗した。次の1枚から JPEG で描き直す（"skip" は動画のまま次の1枚を待つ）
          if (!encoded || encoded === "skip") {
            lastBuf = null;
            continue;
          }
          // MSE は箱（fMP4）に絵の大きさを書くので、設定と一緒に渡す
          if (encoded.config) {
            controller.enqueue(
              packMessage({ type: "config", width: session.width, height: session.height }, encoded.config)
            );
          }
          body = encoded.data;
          video = { key: encoded.key, bitrate: session.encoder?.bitrate };
        }
        seq += 1;
        if (codec === "h264") session.rate.onSent(seq, Date.now());
        controller.enqueue(
          packMessage(
            {
              type: "frame",
              seq,
              codec,
              ...(video ?? {}),
              pose: askedPose ? (carryPose ?? null) : frame.pose,
              width: session.width,
              height: session.height,
              renderMs: Date.now() - started,
              // 内訳（Unity の中・頼んでから返るまで・符号化）。遅いときにどこで掛かっているかを見る
              unityMs: frame.unityMs,
              jobMs: frame.jobMs,
              encodeMs,
              readbackMs: frame.readbackMs,
              queueMs: frame.queueMs,
              // 測るため: 線で描いたか・この1枚でエンコーダを作ったか（作ると ffmpeg の起動とキーフレームで止まる）
              pushed: frame.pushed,
              // この1枚を描いた枠の大きさ（描いた大きさと違えば、画面は枠に引き伸ばして出す）
              want,
              ...(newEncoder ? { newEncoder: true } : {}),
              // 届くまでの時間を受け手に測らせる（ack と一緒に返ってくる。rate-control.ts）
              sentAt: Date.now(),
              // 描き始めた時刻（MSE はこの間隔で時刻を振る）と、どの視点の更新で描いたか（画面が操作から
              // 表示までを測る）
              capturedAt: started,
              poseN,
              // 送る速さを決めている状態（遅いときにどれで抑えられているかを見る）
              ticking: ticking() ? 1 : onDemand() ? 2 : 0,
              clientFps: session.clientFps,
              unacked: seq - session.ack,
            },
            body
          )
        );
        carryPose = null;
        // 刻み・変わったらすぐ頼む間は、間隔はそちらが決める（待たずに次の1枚を送る）
        requestNow();
        const wait = ticking() || onDemand() ? 0 : interval - (Date.now() - started);
        if (wait > 0) await sleep(wait);
        return; // 1回の pull で1枚。次は受け手が読み進めたら呼ばれる（背圧）
      }
      controller.close();
    }
  }
  // 準備の間（エンコーダを調べる間）に相手が閉じていたら、abort はもう来ない
  if (signal.aborted) release(false);
  else signal.addEventListener("abort", () => release(true));

  return new Response(body, {
    headers: {
      "Content-Type": "application/octet-stream",
      // 中継（Next.js）に圧縮・バッファさせない（routes/sse.ts と同じ理由）
      "Content-Encoding": "identity",
      "X-Accel-Buffering": "no",
      "Cache-Control": "no-cache, no-transform",
    },
  });
});

/** 受け取った番号・視点・枠の大きさ。視点や大きさが変わったら次の1枚からそれで描く */
previewRouter.post("/stream/:sid", async (c) => {
  const session = streamSessions.get(c.req.param("sid"));
  if (!session) return c.json({ error: "No such preview stream" }, 404);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

  if (typeof body.fps === "number" && Number.isFinite(body.fps)) session.clientFps = Math.max(0, body.fps);
  if (typeof body.ack === "number") {
    session.ack = Math.max(session.ack, body.ack);
    session.rate.onAck(body.ack, Date.now(), typeof body.delay === "number" ? body.delay : null);
  }
  // 追い越された古い更新。ack は最大を取るので使えるが、視点と大きさは捨てる
  if (typeof body.n === "number") {
    if (body.n <= session.lastUpdate) {
      session.onChange?.();
      session.wake?.();
      return c.json({ ok: true, stale: true });
    }
    session.lastUpdate = body.n;
  }
  let changed = false;
  if ("pose" in body) {
    const next = body.pose === null ? null : readPose(body.pose);
    if (JSON.stringify(next) !== JSON.stringify(session.pose)) {
      session.pose = next;
      if (typeof body.n === "number") session.poseN = body.n;
      changed = true;
    }
  }
  if (body.width !== undefined || body.height !== undefined) {
    let w = clampSize(body.width, session.wantWidth, 3840);
    let h = clampSize(body.height, session.wantHeight, 2160);
    if (session.codec === "h264") ({ width: w, height: h } = videoSize(w, h));
    if (w !== session.wantWidth || h !== session.wantHeight) {
      session.wantWidth = w;
      session.wantHeight = h;
      changed = true;
      // まだ動画を流していない（JPEG・1枚目の前）なら、そのまま替える
      if (!session.encoder || session.codec !== "h264") {
        session.width = w;
        session.height = h;
      } else {
        scheduleResize(session);
      }
    }
  }
  if (typeof body.scenePath === "string" && body.scenePath !== (session.scenePath ?? "")) {
    session.scenePath = body.scenePath || undefined;
    changed = true;
  }
  if ("view" in body) {
    const next = sceneViewFlags(body.view);
    if (next !== session.view) {
      session.view = next;
      changed = true;
    }
  }
  if (session.object && typeof body.rev === "string" && body.rev !== session.object.rev) {
    session.object.rev = body.rev;
    changed = true;
  }
  if ("selected" in body) {
    const next = typeof body.selected === "string" && body.selected ? body.selected : undefined;
    if (next !== session.selectedId) {
      session.selectedId = next;
      changed = true;
    }
  }
  if (changed) {
    session.version += 1;
    session.changedAt = performance.now();
  }
  // 変わった・ack で重ねて頼めるようになった。すぐ次の1枚を頼む（Scene）
  session.onChange?.();
  session.wake?.();
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// POST /api/preview/pick  { x, y, width, height, pose, currentId?, scenePath?, rectWidth?, rectHeight? }
//
// Scene で押した点に写っている物を返す。rectWidth・rectHeight があれば (x, y) からの枠で囲んで選ぶ:
// 枠に写っている物をすべて ids で返す（Prefab の根に寄せない）。隠した物・押せなくした物は引かない。x・y は width×height の絵の中の点。
// Unity の Scene ビューと同じく、Prefab の中の物ならまず Prefab の根、根を選んでいれば押した物
// （UnibridgeTools.PickPreviewObject）。何も写っていなければ id は空
// ---------------------------------------------------------------------------
const PICK_LINE = /^\[UnibridgePreview\] pick (\{.*\})$/;
const PICK_RECT_LINE = /^\[UnibridgePreview\] pickrect (\{.*\})$/;

// POST /api/preview/client-diagnostics — 画面が ?ubdebug=1 のときに送る配信の内側の数を、ログに残す
//   ★端末の開発ツールが使えない iPhone で、fps の表示が 0 のままの理由を見るため（2026-11-13）
previewRouter.post("/client-diagnostics", async (c) => {
  const body = await c.req.json().catch(() => null);
  const text = JSON.stringify(body ?? {});
  reportLog("system", `[ClientDiag] ${text.slice(0, 4000)}`);
  return c.json({ ok: true });
});

previewRouter.post("/pick", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const pose = readPose(body.pose);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
  const x = num(body.x);
  const y = num(body.y);
  if (!pose || x === null || y === null) return c.json({ error: "pose, x and y are required" }, 400);
  const args = [
    "-x", String(x),
    "-y", String(y),
    "-width", String(clampSize(body.width, 960, 1920)),
    "-height", String(clampSize(body.height, 540, 1080)),
  ];
  for (const k of POSE_KEYS) args.push(`-${k}`, String(pose[k]));
  if (pose.ortho) args.push("-ortho", "1");
  if (typeof body.currentId === "string" && body.currentId) args.push("-currentId", body.currentId);
  if (typeof body.scenePath === "string" && body.scenePath) args.push("-scenePath", body.scenePath);
  const rw = num(body.rectWidth);
  const rh = num(body.rectHeight);
  const rect = rw !== null && rh !== null && rw > 0 && rh > 0;
  if (rect) args.push("-rectWidth", String(rw), "-rectHeight", String(rh));

  let picked: { id?: string; name?: string } | null = null;
  let rectIds: string[] | null = null;
  const lines: string[] = [];
  try {
    await runUnityJob({ executeMethod: "UnibridgeTools.PickPreviewObject", idempotent: true, failInModal: true, extraArgs: args }, (line) => {
      lines.push(line);
      const m = PICK_LINE.exec(line);
      if (m) picked = JSON.parse(m[1]);
      const r = PICK_RECT_LINE.exec(line);
      if (r) rectIds = (JSON.parse(r[1]) as { ids?: string[] }).ids ?? [];
    });
  } catch (e) {
    if (e instanceof CodedError) return c.json(e.body(), 409);
    return c.json({ error: e instanceof Error ? e.message : String(e), logs: lines.slice(-10) }, 500);
  }
  if (rect) return c.json({ ids: (rectIds as string[] | null) ?? [] });
  const got = picked as { id?: string; name?: string } | null;
  return c.json({ id: got?.id ?? "", name: got?.name ?? "" });
});

// ---------------------------------------------------------------------------
// POST /api/preview/vertex  { x, y, width, height, pose, onlyId?, excludeId?, scenePath? }
//   → { found, world: [x,y,z] }
//
// 頂点に吸着（Unity の V キー）。画面の点にいちばん近い頂点（40px 以内）の世界の位置。onlyId はその物の
// 頂点だけ（つかむ側）、excludeId はその物を除く（吸い付く先）。読むだけ（UnibridgeTools.NearestVertex）
// ---------------------------------------------------------------------------
const VERTEX_LINE = /^\[UnibridgeVertex\] (\{.*\})$/;

previewRouter.post("/vertex", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const pose = readPose(body.pose);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
  const x = num(body.x);
  const y = num(body.y);
  if (!pose || x === null || y === null) return c.json({ error: "pose, x and y are required" }, 400);
  const args = [
    "-x", String(x),
    "-y", String(y),
    "-width", String(clampSize(body.width, 960, 4096)),
    "-height", String(clampSize(body.height, 540, 4096)),
  ];
  for (const k of POSE_KEYS) args.push(`-${k}`, String(pose[k]));
  if (pose.ortho) args.push("-ortho", "1");
  if (typeof body.onlyId === "string" && body.onlyId) args.push("-onlyId", body.onlyId);
  if (typeof body.excludeId === "string" && body.excludeId) args.push("-excludeId", body.excludeId);
  if (typeof body.scenePath === "string" && body.scenePath) args.push("-scenePath", body.scenePath);
  let got: { found?: boolean; world?: number[] } | null = null;
  const lines: string[] = [];
  try {
    await runUnityJob({ executeMethod: "UnibridgeTools.NearestVertex", idempotent: true, failInModal: true, extraArgs: args }, (line) => {
      lines.push(line);
      const m = VERTEX_LINE.exec(line);
      if (m) got = JSON.parse(m[1]);
    });
  } catch (e) {
    if (e instanceof CodedError) return c.json(e.body(), 409);
    return c.json({ error: e instanceof Error ? e.message : String(e), logs: lines.slice(-10) }, 500);
  }
  const g = got as { found?: boolean; world?: number[] } | null;
  return c.json({ found: g?.found === true, world: g?.world ?? [0, 0, 0] });
});


// ---------------------------------------------------------------------------
// POST /api/preview/game-input { keys: string[], dx, dy, x, y, left, right, middle, scroll }
//   → { ok, reason?, pressed }
//
// Play 中のゲームへのキー・マウスの入力（Game パネルから）。Unity の Input System に入れる
// （UnibridgeTools.GameInput）。keys は今押しているキーの全部（Input System の Key の名前）。
// Input System を使っていないプロジェクト・Play 中でないときは ok: false と理由を返す
// ---------------------------------------------------------------------------
const GAME_INPUT_LINE = /^\[UnibridgeGameInput\] (\{.*\})$/;
let gameInputSeq = 0;

previewRouter.post("/game-input", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const state = {
    keys: Array.isArray(body.keys) ? body.keys.filter((k): k is string => typeof k === "string" && /^[A-Za-z0-9]{1,24}$/.test(k)).slice(0, 32) : [],
    dx: num(body.dx),
    dy: num(body.dy),
    x: num(body.x),
    y: num(body.y),
    // 押した位置を測ったパネルの大きさ。Unity 側で画面（Screen）の大きさに直す
    vw: num(body.vw),
    vh: num(body.vh),
    left: body.left === true,
    right: body.right === true,
    middle: body.middle === true,
    scroll: num(body.scroll),
  };
  fs.mkdirSync(config.screenshotDir, { recursive: true });
  const file = path.join(config.screenshotDir, `game-input-${gameInputSeq++ % 4}.json`);
  fs.writeFileSync(file, JSON.stringify(state));
  let got: unknown = null;
  const lines: string[] = [];
  try {
    await runUnityJob({ executeMethod: "UnibridgeTools.GameInput", extraArgs: ["-stateFile", file] }, (line) => {
      lines.push(line);
      const m = GAME_INPUT_LINE.exec(line);
      if (m) got = JSON.parse(m[1]);
    });
  } catch (e) {
    if (e instanceof CodedError) return c.json(e.body(), 409);
    return c.json({ error: e instanceof Error ? e.message : String(e), logs: lines.slice(-10) }, 500);
  }
  return c.json(got ?? { ok: false, reason: "no_answer" });
});
