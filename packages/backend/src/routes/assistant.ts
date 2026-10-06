import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { apiError } from "../api-errors";
import { getCurrentProject } from "../projects/manager.js";
import {
  ASSISTANT_MODES,
  askAssistant,
  decidePermission,
  pollPermission,
  requestPermission,
  cancelAssistant,
  isAssistantRunning,
  loadTranscript,
  resetTranscript,
} from "../assistant/claude.js";
import { streamSSEUnbuffered } from "./sse.js";

/**
 * 「Claude」パネル。開いている Unity プロジェクトについて Claude Code に聞く・頼む
 * （中身は `assistant/claude.ts`）。会話はプロジェクトごと
 */
export const assistantRouter = new Hono();

assistantRouter.get("/", (c) => {
  const project = getCurrentProject();
  if (!project) return c.json(apiError("project_not_selected"), 400);
  const t = loadTranscript(project.id);
  return c.json({ running: isAssistantRunning(), messages: t.messages });
});

// 1回の発言。返答は SSE で流す（text / tool / tool_result / done）
assistantRouter.post(
  "/messages",
  zValidator(
    "json",
    z.object({
      message: z.string().min(1).max(20000),
      // 既定は Claude Code の Auto と同じ
      mode: z.enum(ASSISTANT_MODES).default("auto"),
    }),
  ),
  (c) => {
    const project = getCurrentProject();
    if (!project) return c.json(apiError("project_not_selected"), 400);
    if (isAssistantRunning()) return c.json(apiError("assistant_busy"), 409);
    const { message, mode } = c.req.valid("json");
    return streamSSEUnbuffered(c, async (stream) => {
      const queue: Promise<unknown>[] = [];
      await askAssistant(project, message, mode, (e) => {
        if (stream.closed) return;
        queue.push(stream.writeSSE({ event: e.type, data: JSON.stringify(e) }));
      });
      await Promise.all(queue);
    });
  },
);

assistantRouter.post("/cancel", (c) => c.json({ cancelled: cancelAssistant() }));

assistantRouter.post("/reset", (c) => {
  const project = getCurrentProject();
  if (!project) return c.json(apiError("project_not_selected"), 400);
  if (isAssistantRunning()) return c.json(apiError("assistant_busy"), 409);
  resetTranscript(project.id);
  return c.json({ ok: true });
});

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
