import { Hono, type Context } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import { apiError } from "../api-errors.js";
import { closeUnityDaemons, isExiting, shutdown, stopBlockers } from "../lifecycle.js";

// ---------------------------------------------------------------------------
// アプリの止まる・更新する口（トレイ・インストーラー用）。この PC の中の直の呼び出しだけを受ける。
//   GET  /api/lifecycle/can-stop      今止めてよいか { canStop, blockers }
//   POST /api/lifecycle/prepare-stop  止めてよければ Unity の常駐を閉じる（終わらない）。{ force } で仕事中でも
//   POST /api/lifecycle/stop          止めてよければ Unity の常駐を閉じて終わる。{ force } で仕事中でも
//
// ★画面（Next.js）は /api/* をここへ中継するが、中継は同じ PC の 127.0.0.1 から来るので、
//   接続元だけでは Tailscale の向こうの人の呼び出しと区別できない。次をすべて満たすものだけ通す:
//   接続元が loopback・中継の印（x-forwarded-*）が無い・Host が loopback・Origin が無い・
//   X-Unibridge-Lifecycle ヘッダがある（ブラウザの別ページからは付けられない）
// ---------------------------------------------------------------------------

export const lifecycleRouter = new Hono();

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
export const LIFECYCLE_HEADER = "X-Unibridge-Lifecycle";

function direct(c: Context): boolean {
  let addr: string | undefined;
  try {
    addr = getConnInfo(c).remote.address;
  } catch {
    return false;
  }
  if (!addr || !LOOPBACK.has(addr)) return false;
  const h = c.req.raw.headers;
  if (h.get("x-forwarded-for") || h.get("x-forwarded-host") || h.get("forwarded") || h.get("origin")) return false;
  if (!HOST_RE.test(h.get("host") ?? "")) return false;
  return h.get(LIFECYCLE_HEADER) === "1";
}

lifecycleRouter.use("*", async (c, next) => {
  if (!direct(c)) return c.json(apiError("lifecycle_forbidden"), 403);
  return next();
});

lifecycleRouter.get("/can-stop", async (c) => {
  const blockers = await stopBlockers();
  return c.json({ canStop: blockers.length === 0, stopping: isExiting(), blockers });
});

async function guarded(c: Context): Promise<{ force: boolean } | Response> {
  const body = (await c.req.json().catch(() => ({}))) as { force?: unknown };
  const force = body.force === true;
  if (!force) {
    const blockers = await stopBlockers();
    if (blockers.length) return c.json({ ...apiError("stop_blocked"), blockers }, 409);
  }
  return { force };
}

lifecycleRouter.post("/prepare-stop", async (c) => {
  const g = await guarded(c);
  if (g instanceof Response) return g;
  await closeUnityDaemons("アプリの更新・終了の準備");
  return c.json({ ok: true });
});

lifecycleRouter.post("/stop", async (c) => {
  const g = await guarded(c);
  if (g instanceof Response) return g;
  // 返事を返してから閉じて終わる（呼んだ側は返事で「止まり始めた」と分かり、終わりはプロセスの消えるのを見る）
  setTimeout(() => void shutdown("アプリの終了を頼まれたため"), 50);
  return c.json({ ok: true, stopping: true });
});
