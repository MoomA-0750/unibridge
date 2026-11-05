import { Hono } from "hono";
import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { apiError, CodedError } from "../api-errors.js";
import { runUnityJob } from "../unity/process.js";

// ---------------------------------------------------------------------------
// /api/animation — Animator・Animation・Timeline のパネルが読む中身（UnibridgeAnimation.cs）。
//
// Unity の Animator の窓を映すと、ステートの図は画面なしの Unity では描かれず、VRChat の
// アバターでは Avatar Descriptor のコントローラーも出ない（docs/decisions.md 2026-11-03）。
// 中身を JSON で読み、画面側で描く。どれも読むだけ（シーンもアセットも書かない）
//
//   GET /controller?targetId=<GameObject>[&controller=<path>] | ?assetPath=<.controller>
//   GET /clip?assetPath=<.anim>
//   GET /timeline?targetId=<GameObject> | ?assetPath=<.playable>
// ---------------------------------------------------------------------------

export const animationRouter = new Hono();

let seq = 0;

async function dump(method: string, args: string[]): Promise<{ status: 200 | 400 | 500; body: unknown }> {
  const outPath = path.join(config.screenshotDir, `animation-${process.pid}-${seq++}.json`);
  const lines: string[] = [];
  try {
    await runUnityJob(
      { executeMethod: `UnibridgeTools.${method}`, idempotent: true, extraArgs: [...args, "-out", outPath] },
      (l) => lines.push(l)
    ).catch((e) => {
      // 失敗でも JSON に理由が書いてあれば、そちらを返す
      if (!fs.existsSync(outPath)) throw e;
    });
    const body = JSON.parse(fs.readFileSync(outPath, "utf-8")) as { ok?: boolean; error?: string };
    if (body.ok === false) {
      return { status: 500, body: apiError("animation_failed", { detail: body.error ?? "unknown" }) };
    }
    return { status: 200, body };
  } catch (e) {
    if (e instanceof CodedError) return { status: 400, body: e.body() };
    return {
      status: 500,
      body: {
        ...apiError("animation_failed", { detail: e instanceof Error ? e.message : String(e) }),
        logs: lines.slice(-10),
      },
    };
  } finally {
    try {
      fs.unlinkSync(outPath);
    } catch {
      // 書かれなかった
    }
  }
}

function targetArgs(q: (k: string) => string | undefined): string[] {
  const args: string[] = [];
  const assetPath = q("assetPath");
  const targetId = q("targetId");
  if (assetPath) args.push("-assetPath", assetPath);
  else if (targetId) args.push("-targetId", targetId);
  const scenePath = q("scenePath");
  if (scenePath) args.push("-scenePath", scenePath);
  return args;
}

animationRouter.get("/controller", async (c) => {
  const args = targetArgs((k) => c.req.query(k));
  const controller = c.req.query("controller");
  if (controller) args.push("-controller", controller);
  const r = await dump("DumpAnimatorController", args);
  return c.json(r.body as object, r.status);
});

animationRouter.get("/clip", async (c) => {
  const assetPath = c.req.query("assetPath");
  if (!assetPath) return c.json(apiError("animation_failed", { detail: "assetPath is required" }), 400);
  const r = await dump("DumpAnimationClip", ["-assetPath", assetPath]);
  return c.json(r.body as object, r.status);
});

animationRouter.get("/timeline", async (c) => {
  const r = await dump("DumpTimeline", targetArgs((k) => c.req.query(k)));
  return c.json(r.body as object, r.status);
});

// ---------------------------------------------------------------------------
// POST /api/animation/scrub { clipPath, rootId, time } | { clear: true }
//
// Animation パネルで時間をなぞっている間、Scene の絵にその時刻の値を当てる（Unity の Preview と同じ）。
// 値は描く間だけ当てて戻すので、シーンは変わらない（未保存にもならない）
// ---------------------------------------------------------------------------
animationRouter.post("/scrub", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const args: string[] = [];
  if (body.clear === true) args.push("-clear", "1");
  else {
    const clipPath = typeof body.clipPath === "string" ? body.clipPath : "";
    const rootId = typeof body.rootId === "string" ? body.rootId : "";
    const time = typeof body.time === "number" && Number.isFinite(body.time) ? Math.max(0, body.time) : null;
    if (!/^Assets\/.+\.anim$/.test(clipPath) || clipPath.split("/").includes("..") || !rootId || time === null) {
      return c.json({ error: "clipPath (Assets/....anim), rootId and time are required" }, 400);
    }
    args.push("-clipPath", clipPath, "-rootId", rootId, "-time", String(time));
  }
  const lines: string[] = [];
  try {
    await runUnityJob({ executeMethod: "UnibridgeTools.SetClipScrub", extraArgs: args }, (l) => lines.push(l));
  } catch (e) {
    if (e instanceof CodedError) return c.json(e.body(), 409);
    return c.json({ error: e instanceof Error ? e.message : String(e), logs: lines.slice(-10) }, 500);
  }
  return c.json({ ok: true });
});
