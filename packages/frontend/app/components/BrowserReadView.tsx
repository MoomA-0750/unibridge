"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { browserNavigate, fetchBrowserReadable, fetchBrowserState, type BrowserReadable } from "@/lib/api";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// ブラウザパネルの「読むモード」。サーバーの Chromium が読み込み後のページを 1 枚の自己完結の HTML にして
// 返す（backend の browser/readable.ts）ので、ここは sandbox の iframe で描くだけ。
//   - sandbox は allow-same-origin だけ（**スクリプトは動かない**。同じ生まれにするのは、こちらから中の
//     リンク・フォームの押下を受けるため）。中身は CSP で外へ何も取りに行かない
//   - 押されたリンクは、サーバーのブラウザでその先を開く（読み込みが終われば取り直す）。ページ内リンク（#）は
//     そのまま。GET のフォームは先を組み立てて開く。それ以外の送信（POST）は映像に戻す
//   - ログインの Cookie はサーバーの中だけにあり、ここへは来ない
// ---------------------------------------------------------------------------

/** 読み込みが終わってから取り直すまでの待ち（読み込み直後は遅れて描かれる部分がある） */
const SETTLE_MS = 700;
const POLL_MS = 1500;

export function BrowserReadView({
  tab,
  active,
  onPage,
  onNeedStream,
}: {
  tab: string;
  active: boolean;
  onPage: (p: { url: string; title: string }) => void;
  /** 読むモードでは扱えない操作（POST の送信など）。映像に戻す */
  onNeedStream: () => void;
}) {
  const t = useT();
  const [doc, setDoc] = useState<BrowserReadable | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const seq = useRef(-1);
  /** 同じページを取り直したとき、読んでいた位置に戻す */
  const keep = useRef<{ url: string; y: number } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await fetchBrowserReadable(tab);
      if (!alive.current) return;
      const win = frameRef.current?.contentWindow;
      keep.current = win ? { url: d.url, y: win.scrollY } : null;
      seq.current = d.loadSeq;
      setDoc(d);
      setError(null);
      onPage({ url: d.url, title: d.title });
    } catch (e) {
      if (alive.current) setError(e);
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [tab, onPage]);

  // 読み込みが終わった（loadSeq が進んだ）ら、少し待って取り直す。タブが見えている間だけ
  useEffect(() => {
    if (!active) return;
    let timer: number | undefined;
    let settle: number | undefined;
    let stop = false;
    const tick = async () => {
      if (document.visibilityState === "visible") {
        try {
          const s = await fetchBrowserState(tab);
          if (!stop) {
            if (s.loadSeq !== seq.current) {
              window.clearTimeout(settle);
              settle = window.setTimeout(() => void load(), seq.current < 0 ? 0 : SETTLE_MS);
              seq.current = s.loadSeq; // 同じ回で何度も予約しない（取れたら load が同じ値を入れる）
            } else onPage({ url: s.url, title: s.title });
          }
        } catch {
          /* 次で戻る */
        }
      }
      if (!stop) timer = window.setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
      window.clearTimeout(settle);
    };
  }, [active, tab, load, onPage]);

  /** 描き終わった iframe に、押されたリンク・送信を受ける線を付ける（中のスクリプトは動かない） */
  const attach = useCallback(() => {
    const d = frameRef.current?.contentDocument;
    if (!d) return;
    const k = keep.current;
    if (k && doc && k.url === doc.url) frameRef.current?.contentWindow?.scrollTo(0, k.y);
    d.addEventListener(
      "click",
      (e) => {
        const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
        if (!a) return;
        const href = a.getAttribute("href") ?? "";
        if (href.startsWith("#")) return; // ページ内の移動はそのまま
        e.preventDefault();
        if (/^https?:\/\//i.test(href)) void browserNavigate({ url: href }, tab).catch((er) => setError(er));
      },
      true,
    );
    d.addEventListener(
      "submit",
      (e) => {
        const form = e.target as HTMLFormElement;
        e.preventDefault();
        if ((form.method || "get").toLowerCase() !== "get") {
          onNeedStream();
          return;
        }
        try {
          const u = new URL(form.getAttribute("action") || doc?.url || "", doc?.url);
          const params = new URLSearchParams();
          for (const [name, v] of new FormData(form)) if (typeof v === "string") params.append(name, v);
          u.search = params.toString();
          void browserNavigate({ url: u.href }, tab).catch((er) => setError(er));
        } catch {
          onNeedStream();
        }
      },
      true,
    );
  }, [doc, tab, onNeedStream]);

  return (
    <div className={styles.browserRead}>
      <div className={styles.browserReadBar}>
        <span>{loading && !doc ? t("browser.read_loading") : t("browser.read_note")}</span>
        <button type="button" className={`${styles.button} ${styles.buttonSm}`} disabled={loading} onClick={() => void load()}>
          {loading ? t("browser.read_loading") : t("browser.read_refresh")}
        </button>
      </div>
      {error !== null && <ErrorNotice error={error} onDismiss={() => setError(null)} />}
      {doc && doc.html && (
        <iframe
          ref={frameRef}
          className={styles.browserReadFrame}
          title={doc.title || doc.url}
          // scripts は許さない。allow-same-origin は、こちらがリンク・送信を受けるため
          sandbox="allow-same-origin"
          referrerPolicy="no-referrer"
          srcDoc={doc.html}
          onLoad={attach}
        />
      )}
    </div>
  );
}
