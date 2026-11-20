"use client";

import { useCallback, useEffect, useState } from "react";
import {
  deletePushSubscription,
  fetchPushInfo,
  lookupPushSubscription,
  savePushSubscription,
  testPush,
  type PushEventName,
} from "@/lib/api";
import { deviceLabel } from "../context/UploadContext";
import { useLocale } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// ブラウザへのプッシュ通知（設定の「通知」）。端末（ブラウザ）ごとに登録し、知らせる出来事も端末ごと。
//
// ★Web Push は安全な接続（https）のページでしか使えない。tofu では tailscale serve の
//   https://<名前>.<tailnet>.ts.net で開いたときに使える（Tailscale の IP に http でつないだ画面では使えない）。
//   iPhone・iPad はホーム画面に追加して開いたときだけ使える（iOS 16.4 から）。どちらも、ここでそう出す
// ---------------------------------------------------------------------------

const EVENTS: PushEventName[] = ["permission", "upload_confirm", "upload_result", "assistant_done", "assistant_error"];

type Support = "ok" | "insecure" | "ios_install" | "unsupported";

function detectSupport(): Support {
  if (typeof window === "undefined") return "unsupported";
  if (!window.isSecureContext) return "insecure";
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return ios && !standalone ? "ios_install" : "unsupported";
  }
  return "ok";
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  return await navigator.serviceWorker.ready;
}

export function PushSettingsSection() {
  const { t, locale } = useLocale();
  const [support, setSupport] = useState<Support | null>(null);
  const [permission, setPermission] = useState<NotificationPermission | null>(null);
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [events, setEvents] = useState<PushEventName[] | null>(null);
  /** どこかの端末で画面を見ているあいだは送らない（既定はオン） */
  const [skipWhenViewing, setSkipWhenViewing] = useState(true);
  const [defaults, setDefaults] = useState<PushEventName[]>(["permission", "upload_confirm", "upload_result", "assistant_error"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const s = detectSupport();
    setSupport(s);
    if (s !== "ok") return;
    setPermission(Notification.permission);
    try {
      const info = await fetchPushInfo();
      setDefaults(info.defaults);
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (!sub) {
        setEndpoint(null);
        setEvents(null);
        return;
      }
      setEndpoint(sub.endpoint);
      const found = await lookupPushSubscription(sub.endpoint);
      setEvents(found.subscription?.events ?? null);
      setSkipWhenViewing(found.subscription?.skipWhenViewing !== false);
    } catch (e) {
      setError(e);
    }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const enable = () =>
    run(async () => {
      const p = await Notification.requestPermission();
      setPermission(p);
      if (p !== "granted") return;
      const info = await fetchPushInfo();
      const reg = await registration();
      let sub = await reg.pushManager.getSubscription();
      // 前の backend の鍵で登録したものは使えない（鍵が違うと送り先に断られる）。作り直す
      if (sub && sub.options.applicationServerKey) {
        const have = new Uint8Array(sub.options.applicationServerKey);
        const want = keyBytes(info.publicKey);
        if (have.length !== want.length || have.some((b, i) => b !== want[i])) {
          await sub.unsubscribe();
          sub = null;
        }
      }
      sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(info.publicKey) });
      const chosen = events ?? info.defaults;
      const saved = await savePushSubscription(sub.toJSON(), chosen, deviceLabel(), locale);
      setEndpoint(sub.endpoint);
      setEvents(saved.events);
    });

  const disable = () =>
    run(async () => {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await deletePushSubscription(sub.endpoint).catch(() => undefined);
        await sub.unsubscribe();
      }
      setEndpoint(null);
      setEvents(null);
    });

  const toggle = (ev: PushEventName, on: boolean) =>
    run(async () => {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (!sub) return;
      const next = EVENTS.filter((e) => (e === ev ? on : (events ?? defaults).includes(e)));
      const saved = await savePushSubscription(sub.toJSON(), next, deviceLabel(), locale);
      setEvents(saved.events);
    });

  const toggleSkipWhenViewing = (on: boolean) =>
    run(async () => {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (!sub) return;
      const saved = await savePushSubscription(sub.toJSON(), events ?? defaults, deviceLabel(), locale, on);
      setSkipWhenViewing(saved.skipWhenViewing !== false);
    });

  const test = () =>
    run(async () => {
      if (!endpoint) return;
      await testPush(endpoint, t("settings.push.test_title"), t("settings.push.test_body"));
      setNote(t("settings.push.test_sent"));
    });

  const subscribed = endpoint !== null && events !== null;

  return (
    <section className={styles.settingsSection}>
      <h2 className={styles.settingsHeading}>{t("settings.push.heading")}</h2>
      {support === "insecure" ? (
        <p className={styles.settingsNote}>{t("settings.push.insecure")}</p>
      ) : support === "ios_install" ? (
        <p className={styles.settingsNote}>{t("settings.push.ios_install")}</p>
      ) : support === "unsupported" ? (
        <p className={styles.settingsNote}>{t("settings.push.unsupported")}</p>
      ) : support === "ok" ? (
        <>
          {permission === "denied" ? (
            <p className={styles.settingsNote}>{t("settings.push.denied")}</p>
          ) : (
            <div className={styles.settingsChoices}>
              <button type="button" className={styles.uploadButton} disabled={busy} onClick={() => void (subscribed ? disable() : enable())}>
                {subscribed ? t("settings.push.disable") : t("settings.push.enable")}
              </button>
              {subscribed && (
                <button type="button" className={styles.uploadButton} disabled={busy} onClick={() => void test()}>
                  {t("settings.push.test")}
                </button>
              )}
            </div>
          )}
          {subscribed && (
            <div className={styles.settingsChoices}>
              {EVENTS.map((ev) => (
                <label key={ev} className={styles.settingsChoice}>
                  <input type="checkbox" checked={events.includes(ev)} disabled={busy} onChange={(e) => void toggle(ev, e.target.checked)} />
                  {t(`settings.push.event.${ev}`)}
                </label>
              ))}
              <label className={styles.settingsChoice}>
                <input type="checkbox" checked={skipWhenViewing} disabled={busy} onChange={(e) => void toggleSkipWhenViewing(e.target.checked)} />
                {t("settings.push.skip_when_viewing")}
              </label>
            </div>
          )}
          {note && <p className={styles.settingsNote}>{note}</p>}
          <p className={styles.settingsNote}>{t("settings.push.note")}</p>
        </>
      ) : null}
      {error !== null && <ErrorNotice error={error} onDismiss={() => setError(null)} />}
    </section>
  );
}
