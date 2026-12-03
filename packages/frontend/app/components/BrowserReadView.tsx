"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isReopenableUrl } from "@/lib/reopen-url";
import { browserNavigate, browserReadableClick, startBrowser, fetchBrowserReadable, fetchBrowserState, sendReadableEvents, type ReadableEvent } from "@/lib/api";
import { morphDocument, parseSnapshot } from "@/lib/dom-morph";
import { cachedPage, lastPage, rememberPage, savedPos, savePos, takeHistoryNav } from "@/lib/read-cache";
import { toast } from "@/lib/toast";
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

/**
 * 読み込みが進んでから（DOMContentLoaded・load・ページ内の移動）取り直すまでの待ち。
 * ★前は load のあと 700ms 待っていた。今は DOMContentLoaded で取り、load で差分を足す（2026-12-02）
 */
const SETTLE_MS = 150;
/**
 * ページの中の変化（DOM の更新）を取り直すまでの待ちと、取り直しの最短の間隔。間隔は、前回の取り直しにかかった
 * 時間の 3 倍（DOM_MIN_INTERVAL_MS〜DOM_MAX_INTERVAL_MS）。軽いページは早く、重いページはサーバーを詰まらせない
 */
const DOM_SETTLE_MS = 400;
const DOM_MIN_INTERVAL_MS = 1200;
const DOM_MAX_INTERVAL_MS = 4000;
/** 操作なしの自動の取り直しが DOM_STREAK_FREE 回を超えて続いたら、間を倍々に広げる（最長 DOM_IDLE_MAX_INTERVAL_MS） */
const DOM_STREAK_FREE = 5;
const DOM_IDLE_MAX_INTERVAL_MS = 15_000;
/** 長いポーリングが失敗したとき・取り直しが失敗したときの待ち */
const POLL_MS = 1500;
/** 端末全体で同時に張る長いポーリングの上限と、今の本数（パネルをまたいで数える） */
const LONG_POLL_MAX = 2;
let longPolls = 0;
/** 押した結果（メニューの開閉など）を早く見せるため、押してからこれだけ待って取り直す（2 回） */
const AFTER_CLICK_MS = [600, 1800];
/** 操作をまとめて送るまでの待ち・操作のあと結果を取り直すまでの待ち（続く間は延ばし、最長 EVENT_MAX_MS） */
const EVENT_FLUSH_MS = 60;
const EVENT_SETTLE_MS = 700;
const EVENT_MAX_MS = 2200;
/** パネルの幅が変わってから取り直すまでの待ち */
const RESIZE_SETTLE_MS = 900;
type Doc = { html: string; url: string; title: string };

/**
 * UI の字体（Murecho・等幅は Source Code Pro。Next が配る @font-face）を、読むモードのページへ `UBMurecho`・`UBCode` の
 * 名前で渡す。backend が font-family の一覧の、ページのウェブフォントの直後・端末の字体の前に挟む（browser/readable.ts）。
 * iframe は同じ生まれ（allow-same-origin）なので、画面と同じ場所の字体ファイルをそのまま読める
 */
let uiFontCss: string | null = null;
function uiFontStyle(): string {
  if (uiFontCss === null) {
    const out: string[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      for (const r of Array.from(rules)) {
        if (!(r instanceof CSSFontFaceRule) || !/url\(/.test(r.style.getPropertyValue("src"))) continue;
        const fam = r.style.getPropertyValue("font-family");
        // ★url は CSS ファイルからの相対（`../media/…`）。ページの場所で解くと /media/… になって読めず、
        //   Murecho は一度も使われていなかった（2026-12-02）。CSS ファイルの場所で解く
        const base = sheet.href ?? document.baseURI;
        const as = /murecho/i.test(fam) ? "UBMurecho" : /source code pro/i.test(fam) ? "UBCode" : null;
        if (as) {
          out.push(
            r.cssText
              .replace(/font-family:\s*[^;]+;/i, `font-family: "${as}";`)
              .replace(/url\(\s*["']?([^"')]+)["']?\s*\)/g, (_m, u: string) => `url("${new URL(u, base).href}")`),
          );
        }
      }
    }
    // まだ読み込まれていなければ、次の機会に取り直す
    uiFontCss = out.length ? `<style>${out.join("\n")}</style>` : null;
    return uiFontCss ?? "";
  }
  return uiFontCss;
}

/** ページの中のスクロール欄（MDN の左の目次など）の位置を、サーバーのページと同じにする（印 data-ub-scroll="x,y"）。
 *  印の値が前に合わせたときから変わった欄だけ動かす。読む側で本人が動かした欄は、以後は合わせない（中のスクロールは
 *  サーバーへ送らないので、押したときのサーバー側の scrollIntoView で印が変わっても、本人の位置を跳ばさない） */
type ScrollBox = HTMLElement & { __ubScroll?: string | null; __ubSet?: { x: number; y: number }; __ubUser?: boolean };
function applyInnerScroll(root: Document | ShadowRoot) {
  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-ub-scroll], [data-ub-sr]"))) {
    const v = el.getAttribute("data-ub-scroll");
    const box = el as ScrollBox;
    if (v !== null && box.__ubScroll !== v && !box.__ubUser) {
      const [x, y] = v.split(",").map(Number);
      el.scrollLeft = x || 0;
      el.scrollTop = y || 0;
      box.__ubScroll = v;
      box.__ubSet = { x: el.scrollLeft, y: el.scrollTop };
    }
    if (el.shadowRoot) applyInnerScroll(el.shadowRoot);
  }
}

/** 中のスクロール欄が動いたとき: こちらが合わせた位置でなければ、本人が動かしたと覚える */
function noteInnerScroll(e: Event) {
  const el = e.target as ScrollBox;
  if (!el || el.nodeType !== 1) return;
  const set = el.__ubSet;
  if (set && Math.abs(el.scrollLeft - set.x) <= 1 && Math.abs(el.scrollTop - set.y) <= 1) return;
  el.__ubUser = true;
}

/** この端末のスクロールバーが幅を取るか（Windows・Linux の PC は取る、スマホ・Mac の既定は重ねて出すので取らない）。
 *  サーバーのページと読む側のページの、中身の幅をそろえるのに使う */
let scrollbarsCache: boolean | undefined;
function scrollbarsTakeSpace(): boolean {
  if (scrollbarsCache !== undefined) return scrollbarsCache;
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;top:-9999px;left:0;width:100px;height:100px;overflow:scroll;scrollbar-width:auto";
  document.body.appendChild(probe);
  scrollbarsCache = probe.offsetWidth - probe.clientWidth > 0;
  probe.remove();
  return scrollbarsCache;
}

export function BrowserReadView({
  tab,
  active,
  onPage,
  onNeedStream,
  onInteract,
  onOpenNew,
}: {
  tab: string;
  active: boolean;
  onPage: (p: { url: string; title: string }) => void;
  /** 読むモードでは扱えない操作（POST の送信など）。映像に戻す */
  onNeedStream: () => void;
  /** 押下・送信など、サーバーのページを動かす操作をした（ダウンロードの開始などを早く拾うため） */
  onInteract?: () => void;
  /** リンクを新しいブラウザのパネルで開く（Ctrl・⌘＋クリック、中ボタン） */
  onOpenNew?: (url: string) => void;
}) {
  const t = useT();
  /** 最後に開いた（または基準にした）BLM の deeplink の番号。入る前の分は開かない */
  const openSeq = useRef<number | undefined>(undefined);
  // 作り直されたとき（映像との切り替え・パネルの付け直し）は、このタブで最後に出したページを先に出す（裏で取り直す）
  const [doc, setDoc] = useState<Doc | null>(() => {
    const c = lastPage(tab);
    return c ? { html: c.html, url: c.url, title: c.title } : null;
  });
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  /**
   * 自動で更新（ページの中の変化＝domSeq で取り直す）。パネルごとに覚える。既定は入。切っているときは「ページが変わりました」と
   * 出すだけで、押すと取り直す。別のページへの移動（loadSeq）と自分の操作のあとは、切っていても取り直す
   */
  const [autoRefresh, setAutoRefreshState] = useState(() => {
    try {
      return window.localStorage.getItem(`ub.browser.readAuto.${tab}`) !== "0";
    } catch {
      return true;
    }
  });
  const autoRef = useRef(autoRefresh);
  const setAutoRefresh = (on: boolean) => {
    autoRef.current = on;
    setAutoRefreshState(on);
    try {
      window.localStorage.setItem(`ub.browser.readAuto.${tab}`, on ? "1" : "0");
    } catch {
      /* 覚えられなくてもよい */
    }
  };
  /**
   * 文字の大きさ（ページ全体の拡大。0.7〜2）。パネルごとに覚える。サーバーのページは「パネルの幅÷倍率」で描かせるので、
   * 大きくしても横にはみ出さず、幅で切り替わるページ（スマホ向けの並び）になる
   */
  const [zoom, setZoomState] = useState(() => {
    try {
      const v = Number(window.localStorage.getItem(`ub.browser.readZoom.${tab}`));
      return v >= 0.7 && v <= 2 ? v : 1;
    } catch {
      return 1;
    }
  });
  const zoomRef = useRef(zoom);
  /** 自動の更新を切っている間に、ページの中が変わった */
  const [changed, setChanged] = useState(false);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  // ページを描く場所の大きさ（パネルから上の帯を除く）。サーバーのページの表示の大きさをこれに合わせる
  // （帯の分を引かないと、サーバーのページが 28px 高く描かれ、下に付く固定の要素や vh の大きさがずれた。12-03）
  const stageSize = useCallback(() => {
    // ページを出している間は描く場所そのものを測る（知らせの帯が出ている間も合う）。まだ無いときはパネルから上の帯を引く
    const st = stageRef.current;
    if (st && st.clientWidth > 0) return { width: st.clientWidth, height: st.clientHeight };
    const w = wrapRef.current;
    if (!w || w.clientWidth <= 0) return undefined;
    return { width: w.clientWidth, height: Math.max(0, w.clientHeight - (barRef.current?.offsetHeight ?? 0)) };
  }, []);
  const loadingRef = useRef(false);
  const sizeRef = useRef({ width: 0, height: 0 });
  /** 操作なしで続いた自動の取り直しの回数（操作・ページの移動で 0 に戻す） */
  const domStreak = useRef(0);
  /** 取った時点の loadSeq・domSeq と、最後に取った時刻 */
  const seen = useRef({ load: -1, dom: -1, at: 0 });
  /** 出し直したとき、その位置に戻す（同じページの取り直し・「戻る・進む」・覚えていたページ） */
  const keep = useRef<{ url: string; y: number } | null>(lastPage(tab) ? { url: lastPage(tab)!.url, y: lastPage(tab)!.y } : null);
  /** いま出しているのが、キャッシュから先に出したコピーなら、その URL（取れたら差分で直す） */
  const fromCache = useRef<string | null>(lastPage(tab)?.url ?? null);
  /** iframe が今のコピーを描き終えた（attach 済み）か。描いている途中に差分で直すと、描き終えたときに上書きされて消える */
  const frameReady = useRef(false);
  /** いま出しているコピーの中身の印（同じなら、サーバーは本文を送らない） */
  const shownHash = useRef<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const current = useRef<Doc | null>(lastPage(tab) ? { html: lastPage(tab)!.html, url: lastPage(tab)!.url, title: lastPage(tab)!.title } : null);
  /** いま iframe に出しているコピーの、ページの URL と文書の回数（docSeq。同じ文書なら差分で直し、違えば出し直す） */
  const applied = useRef({ url: "", doc: -1 });
  /** 最後の取り直しにかかった時間（変化での取り直しの間隔を決める）と、失敗した時刻 */
  const lastCost = useRef(0);
  const failedAt = useRef(0);
  /** 取り直し中に来た依頼。黙って捨てると「見た」印だけ進んで更新が止まるので、終わってからやり直す */
  const again = useRef<{ prep: boolean; auto: boolean } | null>(null);
  const loadRef = useRef<((prep?: boolean, auto?: boolean) => Promise<void>) | null>(null);
  const setZoom = (z: number) => {
    const v = Math.round(Math.min(2, Math.max(0.7, z)) * 10) / 10;
    zoomRef.current = v;
    setZoomState(v);
    try {
      window.localStorage.setItem(`ub.browser.readZoom.${tab}`, String(v));
    } catch {
      /* 覚えられなくてもよい */
    }
    // その倍率の幅でサーバーのページを描き直させる
    void loadRef.current?.();
  };
  /** iframe に出す（同じ HTML なら iframe は読み直さないので、描き終えた印はそのまま） */
  const renderedHtml = useRef<string | null>(lastPage(tab)?.html ?? null);
  const showDoc = useCallback((x: Doc) => {
    if (renderedHtml.current !== x.html) frameReady.current = false;
    renderedHtml.current = x.html;
    setDoc(x);
  }, []);
  /** 差分で足された埋め込みの枠にも、字体とリンクの線を付ける（attach が入れる） */
  const rewireFrames = useRef<(() => void) | null>(null);
  // auto: ページの中の変化での自動の取り直し。幅は送らない（幅の違う 2 台が同じタブを見ると、取り直しのたびに
  // サーバーの幅を取り合い、幅で描き直すページでは変化 → 取り直しが続く）。幅を送るのは、開いた・操作した・パネルの大きさや倍率が変わったとき
  const load = useCallback(async (prep = false, auto = false) => {
    if (loadingRef.current) {
      again.current = { prep: (again.current?.prep ?? false) || prep, auto: (again.current?.auto ?? true) && auto };
      return;
    }
    loadingRef.current = true;
    setLoading(true);
    const started = performance.now();
    try {
      const raw = stageSize();
      if (raw) sizeRef.current = raw;
      const z = zoomRef.current;
      const size = raw && !auto ? { width: Math.round(raw.width / z), height: Math.round(raw.height / z), scrollbars: scrollbarsTakeSpace() } : undefined;
      // サーバーが重いとき（ダウンロード中など）に応答が来ないままだと、以後の取り直しがすべて止まるので時間切れにする
      const d = await Promise.race([
        fetchBrowserReadable(tab, prep, size, fromCache.current ? null : shownHash.current),
        new Promise<never>((_, rej) => window.setTimeout(() => rej(new Error("read timeout")), 30_000)),
      ]);
      if (!alive.current) return;
      lastCost.current = performance.now() - started;
      if (d.same) {
        // 見た目が同じ（本文は来ない）。印だけ進める
        seen.current = { load: d.loadSeq, dom: d.domSeq, at: Date.now() };
        setChanged(false);
        applied.current = { url: d.url, doc: d.docSeq ?? d.loadSeq };
        setError(null);
        onPage({ url: d.url, title: d.title });
        return;
      }
      // 画像・フォントは、サーバーが内容の印で配る（/api/browser/res/<印>）。iframe の中は about:srcdoc で
      // 相対 URL が使えないので、画面と同じ生まれの絶対 URL にする（近づいた画像だけブラウザが読む）
      const origin = window.location.origin;
      const html = d.html
        .replace(/ub-res:\/\//g, `${origin}/api/browser/res/`)
        .replace(/__UB_ORIGIN__/g, origin)
        .replace(/<head\b[^>]*>/i, (m) => `${m}${uiFontStyle()}`);
      // 読んでいた位置は、同じページを取り直したときだけ戻す（別のページは一番上から）
      // 同じページ（URL も読み込み回数も同じ）の取り直しは、iframe を作り直さず**差分で直す**
      // （打っている文字・フォーカス・スクロール・開いたメニューが飛ばない）。別のページ・読み込み直しは出し直す
      const win = frameRef.current?.contentWindow;
      const idoc = frameRef.current?.contentDocument;
      // 同じ文書か: docSeq（DOMContentLoaded の回数）で見る。古い backend（docSeq なし）は URL と loadSeq で
      const docKey = d.docSeq ?? d.loadSeq;
      // キャッシュから先に出したコピーと同じ URL なら、それを差分で直す（出し直さない＝位置が飛ばない）
      const cached = fromCache.current === d.url;
      const same = frameReady.current && !!idoc && !!current.current && ((applied.current.doc === docKey && (d.docSeq != null || applied.current.url === d.url)) || cached);
      fromCache.current = null;
      // 出し直すときの位置: 同じページなら今の位置。「戻る・進む」なら前に読んでいた位置。別のページは一番上
      keep.current =
        win && current.current && current.current.url === d.url
          ? { url: d.url, y: win.scrollY }
          : takeHistoryNav(tab)
            ? { url: d.url, y: savedPos(tab, d.url) }
            : null;
      applied.current = { url: d.url, doc: docKey };
      shownHash.current = d.hash ?? null;
      rememberPage(tab, { url: d.url, title: d.title, html, hash: d.hash });
      current.current = { html, url: d.url, title: d.title };
      if (same && idoc) {
        morphDocument(idoc, parseSnapshot(html));
        applyInnerScroll(idoc);
        rewireFrames.current?.();
        seen.current = { load: d.loadSeq, dom: d.domSeq, at: Date.now() };
        setChanged(false);
        setError(null);
        onPage({ url: d.url, title: d.title });
        return;
      }
      seen.current = { load: d.loadSeq, dom: d.domSeq, at: Date.now() };
      setChanged(false);
      showDoc({ html, url: d.url, title: d.title });
      setError(null);
      onPage({ url: d.url, title: d.title });
    } catch (e) {
      if (alive.current) setError(e);
      // 取れなかった回は「見た」印を戻し、次の確認でもう一度取りに行く（印が進んだままだと更新が黙って止まる）
      seen.current = { load: -2, dom: -1, at: 0 };
      failedAt.current = Date.now();
    } finally {
      loadingRef.current = false;
      if (alive.current) setLoading(false);
      const next = again.current;
      again.current = null;
      if (next && alive.current) window.setTimeout(() => void loadRef.current?.(next.prep, next.auto), 300);
    }
  }, [tab, onPage, showDoc, stageSize]);
  loadRef.current = load;

  const hasStage = !!doc?.html;
  // パネルの幅が変わったら、その幅でサーバーのページを描き直して取り直す（幅で切り替わるページ用）
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || !active) return;
    let timer: number | undefined;
    const ro = new ResizeObserver(() => {
      const last = sizeRef.current;
      const now = stageSize();
      if (!now || (Math.abs(now.width - last.width) < 8 && Math.abs(now.height - last.height) < 8)) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void load(false), RESIZE_SETTLE_MS);
    });
    ro.observe(el);
    // 描く場所も見る（上に知らせの帯が出た・消えたときは、パネルの大きさは変わらず描く場所だけが変わる）
    if (stageRef.current) ro.observe(stageRef.current);
    return () => {
      ro.disconnect();
      window.clearTimeout(timer);
    };
  }, [active, load, stageSize, hasStage]);

  // 読み込みが進んだ（loadSeq）か、ページの中が変わった（domSeq）ら取り直す。サーバーへの長いポーリング（変わるまで
  // サーバーが待つ）で、変化にすぐ気づく。中の変化は、少し待ち・前の取り直しから間を空けて取る。タブが見えている間だけ
  useEffect(() => {
    if (!active) return;
    const ctrl = new AbortController();
    let settle: number | undefined;
    let domTimer: number | undefined;
    /** 最後にポーリングで見た値 */
    let polled = { load: -1, dom: -1 };
    let restoredAt = 0;
    const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));
    const handleOpenLink = (ol: { seq: number; url: string } | null) => {
      // サーバーのブラウザが開けなかった BLM の deeplink は、この端末で開く（本人が押した結果。この端末の BLM が受ける）
      if (openSeq.current === undefined) openSeq.current = ol?.seq ?? 0;
      else if (ol && ol.seq !== openSeq.current) {
        openSeq.current = ol.seq;
        if (/^booth-library-manager:\/\//i.test(ol.url)) {
          toast(t("browser.blm_open"));
          // 隠した iframe で開く（アプリのページ自体は動かさない）。この端末の BLM が受ける
          const f = document.createElement("iframe");
          f.style.display = "none";
          f.setAttribute("aria-hidden", "true");
          f.src = ol.url;
          document.body.appendChild(f);
          window.setTimeout(() => f.remove(), 3000);
        }
      }
    };
    void (async () => {
      while (!ctrl.signal.aborted) {
        if (document.visibilityState !== "visible") {
          await sleep(1000);
          continue;
        }
        if (Date.now() - failedAt.current < POLL_MS) await sleep(POLL_MS);
        // 待つ基準: 取り直しを予約中・取り直し中は「ポーリングで見た値」（同じ変化で何度も返らない）。それ以外は
        // 「取った値」（取っている間に起きた変化も拾う）
        // 自動の更新を切っていて、変化を見送っている間も「ポーリングで見た値」で待つ
        const held = !autoRef.current && polled.dom >= 0 && polled.dom !== seen.current.dom;
        const busy = loadingRef.current || settle !== undefined || domTimer !== undefined || held;
        const base = busy || seen.current.load < 0 ? polled : { load: seen.current.load, dom: seen.current.dom };
        // 取り直しに失敗した直後（load が -2）は、変化を待たずに今の状態を聞いて取り直す（上の failedAt の間隔はあける）
        const failed = seen.current.load === -2 && !busy;
        // 長いポーリングは端末全体で LONG_POLL_MAX 本まで（HTTP/1.1 は同じ相手に 6 本しかつなげず、パネルが多いと
        // ほかの API が詰まる）。枠が無いパネルは POLL_MS ごとに今の状態を聞く
        const wantWait = base.load >= 0 && !failed;
        const long = wantWait && longPolls < LONG_POLL_MAX;
        if (wantWait && !long) {
          await sleep(POLL_MS);
          if (ctrl.signal.aborted) break;
        }
        let s;
        if (long) longPolls++;
        try {
          s = await fetchBrowserState(tab, long ? { load: base.load, dom: base.dom, signal: ctrl.signal } : undefined);
        } catch {
          if (long) longPolls--;
          if (ctrl.signal.aborted) break;
          await sleep(POLL_MS);
          continue;
        }
        if (long) longPolls--;
        if (ctrl.signal.aborted) break;
        // サーバーのブラウザが止まった・ページが空に戻った（backend の起動し直し）: 出していたページを開き直す（10 秒に 1 回まで）
        if (!s.running || !s.url || s.url === "about:blank") {
          const u = current.current?.url ?? "";
          if (isReopenableUrl(u) && Date.now() - restoredAt > 10_000) {
            restoredAt = Date.now();
            await startBrowser(tab).catch(() => undefined);
            await browserNavigate({ url: u }, tab).catch(() => undefined);
          } else await sleep(POLL_MS);
          continue;
        }
        handleOpenLink(s.openLink);
        polled = { load: s.loadSeq, dom: s.domSeq };
        // サーバーのページが、前に読んだページへ移った（戻る・進む・同じリンク）: 覚えていたコピーを先に出す（取れたら差分で直す）
        if (s.loadSeq !== seen.current.load && s.url && current.current && s.url !== current.current.url && !loadingRef.current) {
          const c = cachedPage(tab, s.url);
          if (c) {
            const back = takeHistoryNav(tab);
            keep.current = { url: c.url, y: back ? c.y : 0 };
            fromCache.current = c.url;
            current.current = { html: c.html, url: c.url, title: c.title };
            showDoc({ html: c.html, url: c.url, title: c.title });
            onPage({ url: c.url, title: c.title });
          }
        }
        const cur = seen.current;
        if (s.loadSeq !== cur.load) {
          domStreak.current = 0;
          if (settle === undefined) {
            settle = window.setTimeout(() => {
              settle = undefined;
              void load();
            }, cur.load < 0 ? 0 : SETTLE_MS);
          }
        } else if (s.domSeq !== cur.dom && cur.dom >= 0 && !autoRef.current) {
          setChanged(true);
        } else if (s.domSeq !== cur.dom && cur.dom >= 0) {
          if (domTimer === undefined) {
            // 操作なしに変わり続けるページ（時計・自動で回る画像など）は、続くほど間を広げる（サーバーの仕事を減らす）
            const backoff = 2 ** Math.max(0, Math.min(4, domStreak.current - DOM_STREAK_FREE));
            const gap = Math.min(DOM_IDLE_MAX_INTERVAL_MS, Math.min(DOM_MAX_INTERVAL_MS, Math.max(DOM_MIN_INTERVAL_MS, lastCost.current * 3)) * backoff);
            domTimer = window.setTimeout(() => {
              domTimer = undefined;
              domStreak.current++;
              void load(false, true);
            }, Math.max(DOM_SETTLE_MS, cur.at + gap - Date.now()));
          }
        } else onPage({ url: s.url, title: s.title });
        // 予約中・取り直し中は、すぐに聞き直すと同じ値で返り続けるので、少し待つ
        if (loadingRef.current || settle !== undefined || domTimer !== undefined) await sleep(200);
      }
    })();
    return () => {
      ctrl.abort();
      window.clearTimeout(settle);
      window.clearTimeout(domTimer);
    };
  }, [active, tab, load, onPage, t, showDoc]);

  // --- 画面の操作をサーバーのページへ送る（まとめて。同じ種類は最新だけ） --------------------------------
  const queue = useRef<{ key: string | null; ev: ReadableEvent }[]>([]);
  const flushTimer = useRef<number | undefined>(undefined);
  const settleTimer = useRef<number | undefined>(undefined);
  const settleSince = useRef(0);
  const lastHover = useRef<number | null | undefined>(undefined);

  /** 操作のあと、続く間は待って、結果（メニューが開いた・文字に反応した…）を取り直す */
  const scheduleRefresh = useCallback(() => {
    const now = Date.now();
    if (!settleSince.current) settleSince.current = now;
    domStreak.current = 0;
    window.clearTimeout(settleTimer.current);
    const wait = now - settleSince.current >= EVENT_MAX_MS ? 0 : EVENT_SETTLE_MS;
    settleTimer.current = window.setTimeout(() => {
      settleSince.current = 0;
      void load(false);
    }, wait);
  }, [load]);

  const flushRef = useRef<(() => void) | null>(null);
  const flush = useCallback(() => {
    window.clearTimeout(flushTimer.current);
    flushTimer.current = undefined;
    const batch = queue.current.splice(0, 60).map((x) => x.ev);
    if (batch.length === 0) return;
    void sendReadableEvents(batch, tab).then(scheduleRefresh, (er) => setError(er));
    if (queue.current.length > 0) flushTimer.current = window.setTimeout(() => flushRef.current?.(), EVENT_FLUSH_MS);
  }, [tab, scheduleRefresh]);
  useEffect(() => {
    flushRef.current = flush;
  }, [flush]);


  /** key があれば、同じ key の操作は最新に置き換える（hover・入力・スクロール・フォーカスはこれ） */
  const push = useCallback(
    (ev: ReadableEvent, key: string | null = null, now = false) => {
      const q = queue.current;
      const i = key ? q.findIndex((x) => x.key === key) : -1;
      if (i >= 0) q[i] = { key, ev };
      else q.push({ key, ev });
      if (now) flush();
      else if (flushTimer.current === undefined) flushTimer.current = window.setTimeout(() => flushRef.current?.(), EVENT_FLUSH_MS);
    },
    [flush],
  );

  useEffect(
    () => () => {
      window.clearTimeout(flushTimer.current);
      window.clearTimeout(settleTimer.current);
    },
    [],
  );

  /** 描き終わった iframe（新しい文書）に、押下・hover・入力・キー・送信などを受ける線を付ける（中のスクリプトは動かない） */
  const attach = useCallback(() => {
    const win = frameRef.current?.contentWindow;
    const d = frameRef.current?.contentDocument;
    if (!d || !win) return;
    frameReady.current = true;
    lastHover.current = undefined;
    const k = keep.current;
    if (k && current.current && k.url === current.current.url) win.scrollTo(0, k.y);
    applyInnerScroll(d);
    d.addEventListener("scroll", noteInnerScroll, { capture: true, passive: true });
    // 埋め込みの枠（backend が入れ子の静的なコピーにしたもの。スクリプトなし）: UI の字体を渡し、中のリンクはサーバーのブラウザで開く
    const wireFrames = (root: Document) => {
      for (const f of Array.from(root.querySelectorAll<HTMLIFrameElement>("iframe[data-ub-frame]"))) {
        const wire = () => {
          const fd = f.contentDocument;
          if (!fd || (fd as Document & { __ubWired?: boolean }).__ubWired) return;
          (fd as Document & { __ubWired?: boolean }).__ubWired = true;
          fd.head?.insertAdjacentHTML("afterbegin", uiFontStyle());
          fd.addEventListener(
            "click",
            (e) => {
              const a = e.composedPath().find((x) => (x as Element).nodeType === 1 && (x as Element).matches?.("a[href]")) as HTMLAnchorElement | undefined;
              const href = a?.getAttribute("href") ?? "";
              if (!a || !/^https?:\/\//i.test(href)) return;
              e.preventDefault();
              onInteract?.();
              void browserNavigate({ url: href }, tab).catch((er) => setError(er));
            },
            true,
          );
          wireFrames(fd);
        };
        if (f.contentDocument?.readyState === "complete") wire();
        // 差分で直すたびに呼ばれるので、同じ枠に load の受け手を重ねない（中身が替わった時の配線は wire が文書ごとに見る）
        const hooked = f as HTMLIFrameElement & { __ubLoadHooked?: boolean };
        if (!hooked.__ubLoadHooked) {
          hooked.__ubLoadHooked = true;
          f.addEventListener("load", wire);
        }
      }
    };
    wireFrames(d);
    rewireFrames.current = () => wireFrames(d);
    // iframe の中の要素は、こちらの Element とは別の実体なので instanceof では判定できない（nodeType で見る）
    const pathOf = (e: Event) => e.composedPath().filter((x): x is Element => (x as Node).nodeType === 1);
    const idOf = (path: Element[]): number | null => {
      for (const x of path) {
        const v = x.getAttribute("data-ubn");
        if (v != null) return Number(v);
      }
      return null;
    };
    const EDITABLE = "input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=image]):not([type=reset]), textarea, [contenteditable=''], [contenteditable='true']";

    d.addEventListener(
      "click",
      (e) => {
        const path = pathOf(e);
        const target = path[0];
        if (!target) return;
        const a = path.find((x) => x.matches?.("a[href]")) as HTMLAnchorElement | undefined;
        const href = a?.getAttribute("href") ?? "";
        if (a && /^https?:\/\//i.test(href)) {
          e.preventDefault();
          const me = e as MouseEvent;
          if (onOpenNew && (me.ctrlKey || me.metaKey || me.shiftKey)) {
            onOpenNew(href);
            return;
          }
          onInteract?.();
          void browserNavigate({ url: href }, tab).catch((er) => setError(er));
          return;
        }
        if (a && href.startsWith("#") && href.length > 1) return; // ページ内の移動はそのまま
        // 文字を打つ欄・選ぶ欄・チェック・ラベル・送信ボタンは、そのまま（値や送信は下の input／change／submit で送る）
        if (target.closest(`${EDITABLE}, select, option, label, input[type=checkbox], input[type=radio]`)) return;
        const submit = target.closest("button, input[type=submit], input[type=image]") as HTMLButtonElement | HTMLInputElement | null;
        if (submit && submit.form && (submit.getAttribute("type") ?? "submit").toLowerCase() === "submit") return;
        // それ以外（メニューの開閉・タブ・もっと見る など）は、サーバーのページで同じ要素を押して、変わった結果を取り直す
        const id = idOf(path);
        if (id == null) return;
        e.preventDefault();
        onInteract?.();
        void browserReadableClick(id, tab)
          .then(() => {
            for (const ms of AFTER_CLICK_MS) window.setTimeout(() => void load(false), ms);
          })
          .catch((er) => setError(er));
      },
      true,
    );

    // 中ボタンのリンク: 新しいブラウザのパネルで開く
    d.addEventListener(
      "auxclick",
      (e) => {
        if ((e as MouseEvent).button !== 1 || !onOpenNew) return;
        const a = pathOf(e).find((x) => x.matches?.("a[href]")) as HTMLAnchorElement | undefined;
        const href = a?.getAttribute("href") ?? "";
        if (!/^https?:\/\//i.test(href)) return;
        e.preventDefault();
        onOpenNew(href);
      },
      true,
    );

    // hover: 乗った要素をサーバーのページでも本物のマウス移動で乗せる（JS の mouseenter などが動く）。外へ出たら外す
    d.addEventListener(
      "mouseover",
      (e) => {
        const id = idOf(pathOf(e));
        if (id == null || id === lastHover.current) return;
        lastHover.current = id;
        push({ t: "hover", id }, "hover");
      },
      true,
    );
    d.documentElement.addEventListener("mouseleave", () => {
      lastHover.current = null;
      push({ t: "hover", id: null }, "hover");
    });

    // 文字入力: 打った値をサーバーの同じ欄へ（変換中は待つ。入力そのものは、ここで動くのでつっかえない）
    const sendInput = (el: Element) => {
      const id = idOf([el]);
      if (id == null) return;
      const value = (el as HTMLInputElement).value ?? el.textContent ?? "";
      push({ t: "input", id, value }, `input:${id}`);
    };
    d.addEventListener(
      "input",
      (e) => {
        if ((e as InputEvent).isComposing) return;
        const el = pathOf(e)[0];
        if (el?.matches?.(EDITABLE)) sendInput(el);
      },
      true,
    );
    d.addEventListener(
      "compositionend",
      (e) => {
        const el = pathOf(e)[0];
        if (el?.matches?.(EDITABLE)) sendInput(el);
      },
      true,
    );
    // チェック・ラジオ・選ぶ欄・欄を離れたとき
    d.addEventListener(
      "change",
      (e) => {
        const el = pathOf(e)[0] as HTMLInputElement | HTMLSelectElement | undefined;
        const id = el ? idOf([el]) : null;
        if (!el || id == null) return;
        const type = (el as HTMLInputElement).type;
        if (type === "checkbox" || type === "radio") push({ t: "change", id, checked: (el as HTMLInputElement).checked });
        else push({ t: "change", id, value: el.value });
      },
      true,
    );
    // キー: 文字でないキー（Enter・Esc・矢印・Tab など）と、欄の外での文字キー。欄の中の文字は input で送る
    const sendKey = (e: Event) => {
      const ke = e as KeyboardEvent;
      if (ke.isComposing) return;
      const path = pathOf(e);
      const target = path[0];
      if (!target) return;
      if (!(ke.key.length > 1 || !target.matches?.(EDITABLE))) return;
      const id = idOf(path);
      if (id == null) return;
      push({ t: "key", id, type: e.type as "keydown" | "keyup", key: ke.key.slice(0, 32), code: (ke.code ?? "").slice(0, 32), shift: ke.shiftKey, ctrl: ke.ctrlKey, alt: ke.altKey, meta: ke.metaKey });
    };
    d.addEventListener("keydown", sendKey, true);
    d.addEventListener("keyup", sendKey, true);
    d.addEventListener(
      "focusin",
      (e) => {
        const id = idOf(pathOf(e));
        if (id != null) push({ t: "focus", id }, "focus");
      },
      true,
    );
    // スクロール: サーバーのページも同じ位置へ（スクロールで動くページ＝無限スクロール・遅延読み込みなど）
    let scrollTimer: number | undefined;
    win.addEventListener("scroll", () => {
      window.clearTimeout(scrollTimer);
      scrollTimer = window.setTimeout(() => {
        push({ t: "scroll", x: win.scrollX, y: win.scrollY }, "scroll");
        if (current.current) savePos(tab, current.current.url, win.scrollY);
      }, 150);
    });

    // フォームの送信: 値をサーバーのページの欄へ入れて、サーバーで本物の送信をする（POST・ログイン・CSRF・リダイレクトもサーバー側）
    d.addEventListener(
      "submit",
      (e) => {
        const form = e.target as HTMLFormElement;
        e.preventDefault();
        const formId = idOf([form]);
        if (formId == null) {
          onNeedStream();
          return;
        }
        const fields: { id: number; value?: string; checked?: boolean }[] = [];
        for (const el of Array.from(form.elements) as HTMLInputElement[]) {
          const id = idOf([el]);
          if (id == null) continue;
          const type = el.type;
          if (type === "file" || type === "submit" || type === "button" || type === "image" || type === "reset") continue;
          if (type === "checkbox") fields.push({ id, checked: el.checked });
          else if (type === "radio") {
            if (el.checked) fields.push({ id, checked: true });
          } else if ("value" in el) fields.push({ id, value: el.value });
        }
        const sub = (e as SubmitEvent).submitter;
        const submitterId = sub ? idOf([sub as Element]) : null;
        onInteract?.();
        push({ t: "submit", formId, ...(submitterId != null ? { submitterId } : {}), fields }, null, true);
        // 送信のあとは移動する（loadSeq が進めば取り直される）。ここでも少し待って取り直す
        for (const ms of [1200, 3000]) window.setTimeout(() => void load(false), ms);
      },
      true,
    );
  }, [tab, onNeedStream, onInteract, onOpenNew, load, push]);

  return (
    <div className={styles.browserRead} ref={wrapRef}>
      <div className={styles.browserReadBar} ref={barRef}>
        <span className={styles.browserReadStatus} aria-live="polite">
          {loading && !doc ? t("browser.read_loading") : changed ? t("browser.read_changed") : ""}
        </span>
        <span className={styles.browserReadZoom}>
          <button type="button" className={`${styles.button} ${styles.buttonSm}`} aria-label={t("browser.read_zoom_out")} title={t("browser.read_zoom_out")} disabled={zoom <= 0.7} onClick={() => setZoom(zoom - 0.1)}>
            A−
          </button>
          <button type="button" className={`${styles.button} ${styles.buttonSm}`} title={t("browser.read_zoom_reset")} onClick={() => setZoom(1)}>
            {Math.round(zoom * 100)}%
          </button>
          <button type="button" className={`${styles.button} ${styles.buttonSm}`} aria-label={t("browser.read_zoom_in")} title={t("browser.read_zoom_in")} disabled={zoom >= 2} onClick={() => setZoom(zoom + 0.1)}>
            A＋
          </button>
        </span>
        <label className={styles.browserReadAuto} title={t("browser.read_auto_title")}>
          <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />
          {t("browser.read_auto")}
        </label>
        <button
          type="button"
          className={`${styles.button} ${styles.buttonSm}${changed ? ` ${styles.buttonPrimary}` : ""}`}
          disabled={loading}
          onClick={() => void load()}
        >
          {loading ? t("browser.read_loading") : changed ? t("browser.read_update") : t("browser.read_refresh")}
        </button>
      </div>
      {error !== null && <ErrorNotice error={error} onDismiss={() => setError(null)} />}
      {doc && doc.html && (
        <div className={styles.browserReadStage} ref={stageRef}>
        <iframe
          ref={frameRef}
          className={styles.browserReadFrame}
          // 文字の大きさ: iframe を「幅÷倍率」の大きさで作り、iframe ごと拡大する。中のページは、サーバーのページと同じ幅
          // （メディアクエリ・スクロールの位置も同じ）で描かれる。html に zoom を当てると、幅の条件がパネルの幅のままになり
          // （BOOTH が 130% でパソコン向けの並びのまま右へはみ出した）、スクロールの位置も倍率ぶんずれる
          style={zoom === 1 ? undefined : { width: `${100 / zoom}%`, height: `${100 / zoom}%`, transform: `scale(${zoom})` }}
          title={doc.title || doc.url}
          // scripts は許さない。allow-same-origin は、こちらが操作・画像の配信を受けるため。allow-forms は、フォームの
          // 送信イベントを起こすため（送信は必ずこちらで止めてサーバーのページへ取り次ぎ、CSP の form-action 'none' もある）
          sandbox="allow-same-origin allow-forms"
          referrerPolicy="no-referrer"
          srcDoc={doc.html}
          onLoad={attach}
        />
        </div>
      )}
    </div>
  );
}
