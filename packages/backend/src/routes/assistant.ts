import { Hono } from "hono";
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
      message: z.string().min(1).max(20000),
      // 既定は Claude Code の Auto と同じ
      mode: z.enum(ASSISTANT_MODES).default("auto"),
    }),
  ),
  (c) => {
    // ★同じ会話が返答中なら、その返答に流し込む（Claude Code のキューと同じ）。別の会話が返答中なら断る
    const busy = runningSessionId();
    if (busy && busy !== c.req.param("id")) return c.json(apiError("assistant_busy"), 409);
    const { message, mode } = c.req.valid("json");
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
