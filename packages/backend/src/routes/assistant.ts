import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { apiError } from "../api-errors";
import { getCurrentProject } from "../projects/manager.js";
import {
  askAssistant,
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
  zValidator("json", z.object({ message: z.string().min(1).max(20000) })),
  (c) => {
    const project = getCurrentProject();
    if (!project) return c.json(apiError("project_not_selected"), 400);
    if (isAssistantRunning()) return c.json(apiError("assistant_busy"), 409);
    const { message } = c.req.valid("json");
    return streamSSEUnbuffered(c, async (stream) => {
      const queue: Promise<unknown>[] = [];
      await askAssistant(project, message, (e) => {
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
