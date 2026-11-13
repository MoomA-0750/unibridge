import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { config } from "../config.js";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { apiError } from "../api-errors";
import { getCurrentProject } from "../projects/manager.js";
import {
  ASSISTANT_MODES,
  askAssistant,
  createSession,
  decidePermission,
  deleteSession,
  listSessions,
  pollPermission,
  requestPermission,
  cancelAssistant,
  runningSessionId,
  sessionView,
} from "../assistant/claude.js";

/**
 * 「Claude」パネル（中身は `assistant/claude.ts`）。会話はセッションとして複数持ち、
 * 返答は backend の中で進む。画面はセッションを読みに来る（パネルを閉じても返答は止まらない）
 */
export const assistantRouter = new Hono();

// 一覧（新しい順）。返答中のものが分かる
assistantRouter.get("/sessions", (c) => c.json({ sessions: listSessions(), running: runningSessionId() }));

// 新しく始める。いま開いているプロジェクトがあれば結び付ける
assistantRouter.post("/sessions", (c) => {
  const project = getCurrentProject();
  return c.json(createSession(project?.id ?? null), 201);
});

assistantRouter.get("/sessions/:id", (c) => {
  const v = sessionView(c.req.param("id"));
  if (!v) return c.json({ error: "No such session" }, 404);
  // ★前に受け取ったものと同じなら中身を返さない（画面は数秒おきに会話の全文を取り直していた）
  if (c.req.query("etag") === v.etag) return c.json({ unchanged: true, etag: v.etag });
  return c.json(v);
});

assistantRouter.delete("/sessions/:id", (c) => {
  if (runningSessionId() === c.req.param("id")) return c.json(apiError("assistant_busy"), 409);
  return c.json({ ok: deleteSession(c.req.param("id")) });
});

// 発言。**返答を待たずに返る**（返答は backend の中で進む）。返答中の同じ会話には流し込む
assistantRouter.post(
  "/sessions/:id/messages",
  zValidator(
    "json",
    z.object({
      message: z.string().max(20000),
      /** 添付した画像（POST /images で控えた id）。文の末尾に印で付けて Claude に渡す */
      images: z.array(z.string().regex(/^[a-z0-9]+$/)).max(8).optional(),
      // 既定は Claude Code の Auto と同じ
      mode: z.enum(ASSISTANT_MODES).default("auto"),
    }),
  ),
  (c) => {
    // ★同じ会話が返答中なら、その返答に流し込む（Claude Code のキューと同じ）。別の会話が返答中なら断る
    const busy = runningSessionId();
    if (busy && busy !== c.req.param("id")) return c.json(apiError("assistant_busy"), 409);
    const { message: text, mode, images } = c.req.valid("json");
    const message = [text.trim(), ...(images ?? []).map((id) => `[[unibridge-image:${id}]]`)].filter(Boolean).join("\n\n");
    if (!message) return c.json({ error: "empty message" }, 400);
    const project = getCurrentProject();
    try {
      askAssistant(c.req.param("id"), message, mode, project ? { id: project.id, name: project.name, path: project.path } : null);
    } catch (e) {
      if (e instanceof Error && e.message === "assistant_busy") return c.json(apiError("assistant_busy"), 409);
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 404);
    }
    return c.json({ ok: true }, 202);
  },
);

// 止める（割り込み）。今の返答だけを止め、待っている発言があれば続けて取り込まれる
assistantRouter.post("/cancel", (c) => c.json({ cancelled: cancelAssistant() }));

// --- 許可（MCP の approve が聞きに来て、画面が答える） --------------------------

// MCP から: 許可を聞きたい。画面に出して id を返す
assistantRouter.post(
  "/permission",
  zValidator("json", z.object({ tool_name: z.string(), input: z.unknown() })),
  (c) => {
    const { tool_name, input } = c.req.valid("json");
    return c.json({ id: requestPermission(tool_name, input) });
  },
);

// MCP から: 答えが出たか
assistantRouter.get("/permission/:id", (c) => c.json(pollPermission(c.req.param("id"))));

// 画面から: 許可 / 拒否
assistantRouter.post(
  "/permission/:id/decide",
  zValidator("json", z.object({ allow: z.boolean() })),
  (c) => c.json({ ok: decidePermission(c.req.param("id"), c.req.valid("json").allow) }),
);

// --- 返答に埋め込む画像（Claude の道具が撮った絵を控え、返答の `unibridge-image:<id>` で出す） ----

function imagesDir(): string {
  return path.join(config.configDir, "assistant", "images");
}

/** 控えておく枚数。古いものから消す（会話を読み返すときに出ればよいので、多くは要らない） */
const MAX_IMAGES = 1000;

function pruneImages(): void {
  try {
    const files = fs
      .readdirSync(imagesDir())
      .map((n) => ({ n, t: fs.statSync(path.join(imagesDir(), n)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const f of files.slice(MAX_IMAGES)) fs.rmSync(path.join(imagesDir(), f.n), { force: true });
  } catch {
    // 消せなくても困らない
  }
}

// 道具から: 絵を控える（本文は JPEG / PNG のまま）
assistantRouter.post("/images", async (c) => {
  const type = c.req.header("Content-Type") ?? "";
  const ext = type.includes("png") ? "png" : type.includes("jpeg") || type.includes("jpg") ? "jpg" : null;
  if (!ext) return c.json({ error: "image/jpeg or image/png only" }, 415);
  const buf = Buffer.from(await c.req.arrayBuffer());
  if (!buf.length || buf.length > 10 * 1024 * 1024) return c.json({ error: "empty or too large" }, 413);
  fs.mkdirSync(imagesDir(), { recursive: true });
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(path.join(imagesDir(), `${id}.${ext}`), buf);
  pruneImages();
  return c.json({ id }, 201);
});

// 画面から: 返答に埋め込まれた絵
assistantRouter.get("/images/:id", (c) => {
  const id = c.req.param("id");
  if (!/^[a-z0-9]+$/.test(id)) return c.json({ error: "bad id" }, 400);
  for (const ext of ["jpg", "png"] as const) {
    const p = path.join(imagesDir(), `${id}.${ext}`);
    if (fs.existsSync(p)) {
      const buf = fs.readFileSync(p);
      c.header("Content-Type", ext === "png" ? "image/png" : "image/jpeg");
      // 中身は変わらない（同じ id に書き直さない）
      c.header("Cache-Control", "private, max-age=31536000, immutable");
      return c.body(buf);
    }
  }
  return c.json({ error: "No such image" }, 404);
});
