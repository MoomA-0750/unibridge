// ブラウザへのプッシュ通知の登録（push/web-push.ts）。設定パネルの「通知」から使う
import { Hono } from "hono";
import {
  DEFAULT_PUSH_EVENTS,
  PUSH_EVENTS,
  findSubscription,
  noteViewing,
  listSubscriptions,
  removeSubscription,
  sendTo,
  upsertSubscription,
  vapidPublicKey,
  type PushEvent,
} from "../push/web-push.js";

export const pushRouter = new Hono();

/** 公開鍵・出来事の種類・既定・登録してある端末（送り先の鍵は返さない） */
pushRouter.get("/", (c) =>
  c.json({ publicKey: vapidPublicKey(), events: PUSH_EVENTS, defaults: DEFAULT_PUSH_EVENTS, subscriptions: listSubscriptions() }),
);

/** この端末の登録（選んだ出来事）。無ければ null */
pushRouter.post("/lookup", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { endpoint?: unknown };
  const rec = typeof body.endpoint === "string" ? findSubscription(body.endpoint) : null;
  return c.json({ subscription: rec ? { events: rec.events, label: rec.label, skipWhenViewing: rec.skipWhenViewing !== false } : null });
});

/** 画面を見ている（前に出ていて、直近に操作があった）。画面が数十秒おきに送る */
pushRouter.post("/presence", (c) => {
  noteViewing();
  return c.json({ ok: true });
});

pushRouter.post("/subscribe", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    subscription?: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
    events?: unknown;
    label?: unknown;
    lang?: unknown;
    skipWhenViewing?: unknown;
  };
  const sub = body.subscription;
  if (!sub || typeof sub.endpoint !== "string" || typeof sub.keys?.p256dh !== "string" || typeof sub.keys?.auth !== "string") {
    return c.json({ error: "subscription {endpoint, keys:{p256dh, auth}} is required" }, 400);
  }
  const events = Array.isArray(body.events) ? (body.events.filter((e) => typeof e === "string") as PushEvent[]) : DEFAULT_PUSH_EVENTS;
  try {
    const rec = upsertSubscription(
      { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } },
      events,
      typeof body.label === "string" ? body.label : undefined,
      typeof body.lang === "string" ? body.lang : undefined,
      typeof body.skipWhenViewing === "boolean" ? body.skipWhenViewing : undefined,
    );
    return c.json({ ok: true, events: rec.events, skipWhenViewing: rec.skipWhenViewing !== false });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
  }
});

pushRouter.post("/unsubscribe", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { endpoint?: unknown };
  if (typeof body.endpoint !== "string") return c.json({ error: "endpoint is required" }, 400);
  return c.json({ ok: removeSubscription(body.endpoint) });
});

/** 試しに1件送る（この端末だけ） */
pushRouter.post("/test", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { endpoint?: unknown; title?: unknown; body?: unknown };
  const rec = typeof body.endpoint === "string" ? findSubscription(body.endpoint) : null;
  if (!rec) return c.json({ error: "This device is not registered" }, 404);
  try {
    const r = await sendTo(rec, {
      title: typeof body.title === "string" ? body.title.slice(0, 120) : "unibridge",
      body: typeof body.body === "string" ? body.body.slice(0, 300) : "Test notification",
      tag: "test",
      url: "/",
    });
    return c.json(r, r.ok ? 200 : 502);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 502);
  }
});
