"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { browserNavigate, browserReadableClick, fetchBrowserReadable, fetchBrowserState } from "@/lib/api";
import { morphDocument, parseSnapshot } from "@/lib/dom-morph";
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
/** ページの中の変化（DOM の更新）を取り直すまでの待ちと、取り直しの最短の間隔 */
const DOM_SETTLE_MS = 1200;
const DOM_MIN_INTERVAL_MS = 4000;
const POLL_MS = 1500;
/** 押した結果（メニューの開閉など）を早く見せるため、押してからこれだけ待って取り直す（2 回） */
const AFTER_CLICK_MS = [600, 1800];
/** パネルの幅が変わってから取り直すまでの待ち */
const RESIZE_SETTLE_MS = 900;
type Doc = { html: string; url: string; title: string };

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
  const [doc, setDoc] = useState<Doc | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const loadingRef = useRef(false);
  const sizeRef = useRef({ width: 0, height: 0 });
  /** 取った時点の loadSeq・domSeq と、最後に取った時刻 */
  const seen = useRef({ load: -1, dom: -1, at: 0 });
  /** 同じページを取り直したとき、読んでいた位置に戻す */
  const keep = useRef<{ url: string; y: number } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const current = useRef<Doc | null>(null);
  /** いま iframe に出しているコピーの、ページの URL と読み込み回数（同じなら差分で直し、違えば出し直す） */
  const applied = useRef({ url: "", load: -1 });
  const load = useCallback(async (prep = true) => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    try {
      const w = wrapRef.current;
      const size = w && w.clientWidth > 0 ? { width: w.clientWidth, height: w.clientHeight } : undefined;
      if (size) sizeRef.current = size;
      const d = await fetchBrowserReadable(tab, prep, size);
      if (!alive.current) return;
      // 画像・フォントは、サーバーが内容の印で配る（/api/browser/res/<印>）。iframe の中は about:srcdoc で
      // 相対 URL が使えないので、画面と同じ生まれの絶対 URL にする（近づいた画像だけブラウザが読む）
      const origin = window.location.origin;
      const html = d.html.replace(/ub-res:\/\//g, `${origin}/api/browser/res/`).replace(/__UB_ORIGIN__/g, origin);
      // 読んでいた位置は、同じページを取り直したときだけ戻す（別のページは一番上から）
      // 同じページ（URL も読み込み回数も同じ）の取り直しは、iframe を作り直さず**差分で直す**
      // （打っている文字・フォーカス・スクロール・開いたメニューが飛ばない）。別のページ・読み込み直しは出し直す
      const win = frameRef.current?.contentWindow;
      const idoc = frameRef.current?.contentDocument;
      const same = !!idoc && applied.current.url === d.url && applied.current.load === d.loadSeq && !!current.current;
      keep.current = win && current.current && current.current.url === d.url ? { url: d.url, y: win.scrollY } : null;
      applied.current = { url: d.url, load: d.loadSeq };
      current.current = { html, url: d.url, title: d.title };
      if (same && idoc) {
        morphDocument(idoc, parseSnapshot(html));
        seen.current = { load: d.loadSeq, dom: d.domSeq, at: Date.now() };
        setError(null);
        onPage({ url: d.url, title: d.title });
        return;
      }
      seen.current = { load: d.loadSeq, dom: d.domSeq, at: Date.now() };
      setDoc({ html, url: d.url, title: d.title });
      setError(null);
      onPage({ url: d.url, title: d.title });
    } catch (e) {
      if (alive.current) setError(e);
    } finally {
      loadingRef.current = false;
      if (alive.current) setLoading(false);
    }
  }, [tab, onPage]);

  // パネルの幅が変わったら、その幅でサーバーのページを描き直して取り直す（幅で切り替わるページ用）
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || !active) return;
    let timer: number | undefined;
    const ro = new ResizeObserver(() => {
      const last = sizeRef.current;
      if (Math.abs(el.clientWidth - last.width) < 8 && Math.abs(el.clientHeight - last.height) < 8) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void load(false), RESIZE_SETTLE_MS);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      window.clearTimeout(timer);
    };
  }, [active, load]);

  // 読み込みが終わった（loadSeq が進んだ）か、ページの中が変わった（domSeq が進んだ）ら取り直す。
  // 中の変化は、少し待ち・前の取り直しから間を空けて取る。タブが見えている間だけ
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
            const cur = seen.current;
            if (s.loadSeq !== cur.load) {
              window.clearTimeout(settle);
              settle = window.setTimeout(() => void load(), cur.load < 0 ? 0 : SETTLE_MS);
              seen.current = { ...cur, load: s.loadSeq }; // 同じ回で何度も予約しない（取れたら load が入れ直す）
            } else if (s.domSeq !== cur.dom && cur.dom >= 0 && Date.now() - cur.at >= DOM_MIN_INTERVAL_MS) {
              window.clearTimeout(settle);
              settle = window.setTimeout(() => void load(false), DOM_SETTLE_MS);
              seen.current = { ...cur, dom: s.domSeq };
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
        // iframe の中の要素は、こちらの Element とは別の実体なので instanceof では判定できない（nodeType で見る）
        const path = e.composedPath().filter((x): x is Element => (x as Node).nodeType === 1);
        const target = path[0];
        if (!target) return;
        const a = path.find((x) => x.matches?.("a[href]")) as HTMLAnchorElement | undefined;
        const href = a?.getAttribute("href") ?? "";
        if (a && /^https?:\/\//i.test(href)) {
          e.preventDefault();
          void browserNavigate({ url: href }, tab).catch((er) => setError(er));
          return;
        }
        if (a && href.startsWith("#") && href.length > 1) return; // ページ内の移動はそのまま
        // 文字を打つ欄・選ぶ欄・送信ボタンは、そのまま（送信は下の submit で取り次ぐ）
        if (target.closest("input:not([type=checkbox]):not([type=radio]):not([type=button]), textarea, select, option")) return;
        const submit = target.closest("button, input[type=submit], input[type=image]") as HTMLButtonElement | HTMLInputElement | null;
        if (submit && submit.form && (submit.getAttribute("type") ?? "submit").toLowerCase() === "submit") return;
        // それ以外（メニューの開閉・タブ・もっと見る など）は、サーバーのページで同じ要素を押して、変わった結果を取り直す
        const id = path.map((x) => x.getAttribute("data-ubn")).find((v) => v != null);
        if (id == null) return;
        e.preventDefault();
        void browserReadableClick(Number(id), tab)
          .then(() => {
            for (const ms of AFTER_CLICK_MS) window.setTimeout(() => void load(false), ms);
          })
          .catch((er) => setError(er));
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
  }, [doc, tab, onNeedStream, load]);

  return (
    <div className={styles.browserRead} ref={wrapRef}>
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
