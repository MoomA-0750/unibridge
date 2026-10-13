// =============================================================================
// 画面の中のブラウザ（browser/session.ts）の口
//
// GET  /api/browser/state              動いているか・今のページ・落としたもの
// POST /api/browser/start | stop
// GET  /api/browser/stream             絵を押し出しで流す（形式は routes/preview.ts の /stream と同じ）
// POST /api/browser/stream/:sid        受け取った番号（ack）
// POST /api/browser/navigate { url }   back / forward / reload
// POST /api/browser/resize { width, height }
// POST /api/browser/input { events }
// POST /api/browser/downloads/place { name }   落としたものをプロジェクトに置く（取り込みは
//                                              /api/files/import-package に任せる）
// POST /api/browser/downloads/delete { name }
// =============================================================================

import { Hono } from "hono";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import {
  browserSession,
  downloadsDir,
  BrowserNotRunningError,
  BrowserUrlError,
  type BrowserInputEvent,
} from "../browser/session.js";
import { requireCurrentProjectPath, ProjectNotOpenError } from "../projects/manager.js";
import { packMessage } from "../stream-pack.js";

export const browserRouter = new Hono();

function fail(e: unknown) {
  if (e instanceof BrowserNotRunningError) return { status: 409 as const, body: { error: e.message, code: "browser_not_running" } };
  if (e instanceof BrowserUrlError) return { status: 400 as const, body: { error: e.message, code: "browser_bad_url", protocol: e.protocol } };
  return { status: 500 as const, body: { error: e instanceof Error ? e.message : String(e) } };
}

browserRouter.get("/state", (c) =>
  c.json({
    running: browserSession.running,
    url: browserSession.url,
    title: browserSession.title,
    downloads: browserSession.listDownloads(),
  }),
);

browserRouter.post("/start", async (c) => {
  try {
    await browserSession.start();
    return c.json({ ok: true });
  } catch (e) {
    const f = fail(e);
    return c.json(f.body, f.status);
  }
});

browserRouter.post("/stop", async (c) => {
  await browserSession.stop();
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 絵の押し出し。Chromium は絵が変わったときだけ次の絵を出すので、止まっている間は流れない。
// 受け取りが追いついていない枚数が ACK_WINDOW を超えたら待つ（古い絵が溜まって遅れるのを防ぐ）
// ---------------------------------------------------------------------------
const ACK_WINDOW = 4;
const streams = new Map<string, { ack: number; wake: (() => void) | null }>();

browserRouter.get("/stream", (c) => {
  const sid = crypto.randomUUID();
  const s = { ack: 0, wake: null as (() => void) | null };
  streams.set(sid, s);
  const signal = c.req.raw.signal;
  let sent = 0;
  let lastFrame = 0;

  const waitAck = () =>
    new Promise<void>((resolve) => {
      const t = setTimeout(done, 1000);
      function done() {
        clearTimeout(t);
        s.wake = null;
        resolve();
      }
      s.wake = done;
      signal.addEventListener("abort", done, { once: true });
    });

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(packMessage({ type: "hello", sid }));
    },
    async pull(controller) {
      while (!signal.aborted) {
        if (sent - s.ack >= ACK_WINDOW) {
          await waitAck();
          continue;
        }
        if (!browserSession.running) {
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        const frame = await browserSession.nextFrame(lastFrame, 2000);
        if (!frame || frame.seq <= lastFrame) continue;
        lastFrame = frame.seq;
        sent += 1;
        controller.enqueue(
          packMessage(
            { type: "frame", seq: sent, width: frame.width, height: frame.height, url: browserSession.url, title: browserSession.title },
            frame.jpeg,
          ),
        );
        return;
      }
      controller.close();
    },
    cancel() {
      streams.delete(sid);
    },
  });
  signal.addEventListener("abort", () => streams.delete(sid));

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

browserRouter.post("/stream/:sid", async (c) => {
  const s = streams.get(c.req.param("sid"));
  if (!s) return c.json({ error: "No such browser stream" }, 404);
  const body = (await c.req.json().catch(() => ({}))) as { ack?: unknown };
  if (typeof body.ack === "number") s.ack = Math.max(s.ack, body.ack);
  s.wake?.();
  return c.json({ ok: true });
});

browserRouter.post("/navigate", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { url?: unknown; action?: unknown };
  try {
    if (body.action === "back") await browserSession.history(-1);
    else if (body.action === "forward") await browserSession.history(1);
    else if (body.action === "reload") await browserSession.reload();
    else await browserSession.navigate(String(body.url ?? ""));
    return c.json({ ok: true });
  } catch (e) {
    const f = fail(e);
    return c.json(f.body, f.status);
  }
});

browserRouter.post("/resize", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { width?: unknown; height?: unknown };
  try {
    await browserSession.resize(Number(body.width), Number(body.height));
    return c.json({ ok: true });
  } catch (e) {
    const f = fail(e);
    return c.json(f.body, f.status);
  }
});

browserRouter.post("/input", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { events?: unknown };
  if (!Array.isArray(body.events)) return c.json({ error: "events must be an array" }, 400);
  try {
    await browserSession.input(body.events as BrowserInputEvent[]);
    return c.json({ ok: true });
  } catch (e) {
    const f = fail(e);
    return c.json(f.body, f.status);
  }
});

/** 落としたもの1件の実体（名前はフォルダの外を指させない） */
function downloadedFile(name: unknown): string | null {
  if (typeof name !== "string" || name === "" || name !== path.basename(name)) return null;
  const p = path.join(downloadsDir(), name);
  return fs.existsSync(p) && fs.statSync(p).isFile() ? p : null;
}

/** 落としたものをプロジェクト直下に写す（アップロードしたファイルと同じ置き場）。同名があれば番号を付ける */
browserRouter.post("/downloads/place", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { name?: unknown };
  const src = downloadedFile(body.name);
  if (!src) return c.json({ error: "No such download", code: "browser_download_not_found" }, 404);
  let root: string;
  try {
    root = requireCurrentProjectPath();
  } catch (e) {
    if (e instanceof ProjectNotOpenError) return c.json({ error: e.message }, 409);
    throw e;
  }
  const ext = path.extname(src);
  const stem = path.basename(src, ext);
  let dest = path.join(root, path.basename(src));
  for (let i = 1; fs.existsSync(dest); i++) dest = path.join(root, `${stem} (${i})${ext}`);
  await fs.promises.copyFile(src, dest);
  return c.json({ ok: true, path: path.relative(root, dest).replace(/\\/g, "/") });
});

browserRouter.post("/downloads/delete", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { name?: unknown };
  const src = downloadedFile(body.name);
  if (!src) return c.json({ error: "No such download", code: "browser_download_not_found" }, 404);
  await fs.promises.unlink(src);
  return c.json({ ok: true });
});
