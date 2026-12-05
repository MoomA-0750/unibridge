"use client";

import { formatBytes } from "@/lib/format";
import { isReopenableUrl } from "@/lib/reopen-url";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLeaveWarning } from "@/lib/use-leave-warning";
import { createVideoSink, type VideoSink } from "@/lib/video-sink";
import {
  ApiError,
  ackBrowserStream,
  browserInput,
  browserNavigate,
  browserResize,
  deleteDownload,
  downloadDisplayName,
  fetchBrowserState,
  openBrowserStream,
  placeDownload,
  startBrowser,
  type BrowserDownload,
  type BrowserInputEvent,
} from "@/lib/api";
import { notifyAssetsChanged } from "@/lib/assets-changed";
import { awaitJobDone } from "@/lib/jobs";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";
import { Icon } from "./Icon";
import { streamStats } from "@/lib/stream-stats";
import { PackageImportDialog } from "./PackageImportDialog";
import { markHistoryNav } from "@/lib/read-cache";
import { BrowserReadView } from "./BrowserReadView";
import { PopupMenu } from "./PopupMenu";

/**
 * ブラウザのページがまだ付いていない（起こし直し・ページの入れ替えの合間）。★これを赤いバナーにして消さずに
 * 残していた。ブラウザが動いて絵が届いていても「HTTP 409 The browser is not running」が出たまま消せなかった
 * （本人の指摘、2026-11-19）。backend が起こし直すので、画面は出さずに起こし直しを頼むだけにする
 */
function isNotRunning(e: unknown): boolean {
  return e instanceof ApiError && e.code === "browser_not_running";
}

// ---------------------------------------------------------------------------
// 画面の中のブラウザ（サーバーで動く Chromium を映して操作する）
//
// アセットは BOOTH などから落とすことが多い。ここでログインして落とすと、ファイルは
// 最初からサーバーにあるので、そのままプロジェクトに置く・取り込むができる。
//
// - 絵は押し出しで流れてくる（Chromium は絵が変わったときだけ出す）。受け取ったら ack を返す
// - 押した位置は、絵の大きさとブラウザの大きさの比で直してから送る
// - 文字は見えない入力欄で受ける。日本語の変換は端末の IME で確定し、確定した文字を送る
//   （スマホ・iPad でもその欄にフォーカスするとキーボードが出る）
// - 指は、1本でなぞるとページを送る（Unity の窓と同じ）。軽く触れたらクリック
// ---------------------------------------------------------------------------

/** 文字にならないキー（backend の KEYS と同じ並び） */
const SPECIAL_KEYS = new Set([
  "Enter",
  "Backspace",
  "Tab",
  "Escape",
  "Delete",
  "ArrowLeft",
  "ArrowUp",
  "ArrowRight",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

/** 取り込める（Unity のパッケージか、それを入れた zip） */
function importable(name: string): boolean {
  return /\.(unitypackage|zip)$/i.test(name);
}

/** active: タブが見えているか。隠れている間は絵を受け取らない（接続を塞がない） */
export function BrowserPanel({
  active = true,
  tab = "main",
  initialUrl,
  onInitialUrlUsed,
  onOpenNew,
}: {
  active?: boolean;
  tab?: string;
  /** 起きたときに開く URL（別のパネルの読むモードで Ctrl＋クリックしたリンク） */
  initialUrl?: string;
  onInitialUrlUsed?: () => void;
  /** リンクを新しいブラウザのパネルで開く */
  onOpenNew?: (url: string) => void;
}) {
  const t = useT();
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [address, setAddress] = useState("");
  const [editingAddress, setEditingAddress] = useState(false);
  const [page, setPage] = useState({ url: "", title: "" });
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  /**
   * 読むモード（読み込み後のページを静的なコピーで読む。映像は受けない）。**既定は読むモード**（2026-12-02 本人の指示）。
   * パネルごとに覚え、「映像に戻す」で映像にしたパネルは映像のまま（`0` を覚える）
   */
  const [readMode, setReadModeState] = useState(() => {
    try {
      return typeof window === "undefined" || window.localStorage.getItem(`ub.browser.read.${tab}`) !== "0";
    } catch {
      return true;
    }
  });
  const setReadMode = (on: boolean) => {
    setReadModeState(on);
    try {
      window.localStorage.setItem(`ub.browser.read.${tab}`, on ? "1" : "0");
    } catch {
      /* 覚えられなくてもよい */
    }
  };
  /**
   * 読むモードの文字の大きさ（ページ全体の拡大。0.7〜2）。パネルごとに覚える。変えるのは上の帯の「⋮」から
   */
  const [readZoom, setReadZoomState] = useState(() => {
    try {
      const v = Number(window.localStorage.getItem(`ub.browser.readZoom.${tab}`));
      return v >= 0.7 && v <= 2 ? v : 1;
    } catch {
      return 1;
    }
  });
  const setReadZoom = (z: number) => {
    const v = Math.round(Math.min(2, Math.max(0.7, z)) * 10) / 10;
    setReadZoomState(v);
    try {
      window.localStorage.setItem(`ub.browser.readZoom.${tab}`, String(v));
    } catch {
      /* 覚えられなくてもよい */
    }
  };
  /** 増やすと読むモードの写しを取り直す（「⋮」の「写しを取り直す」） */
  const [readRefresh, setReadRefresh] = useState(0);
  /** 上の帯の「⋮」のメニューを出す位置 */
  const [moreMenu, setMoreMenu] = useState<{ x: number; y: number } | null>(null);
  /** 動画で受けているときの映す部品（Scene と同じ。lib/video-sink.ts） */
  const [videoSink, setVideoSink] = useState<VideoSink | null>(null);
  const frameSize = useRef({ width: 1280, height: 800 });
  const [downloads, setDownloads] = useState<BrowserDownload[]>([]);
  const [busyName, setBusyName] = useState<string | null>(null);
  // 展開・配置の途中で更新すると、終わったかが分からなくなり押し直してしまう。離れる前に確かめる
  useLeaveWarning(busyName !== null);
  const [notice, setNotice] = useState<string | null>(null);
  /** ダウンロードの一覧（ボタンの下に浮かせて出す。Chrome と同じ形） */
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  /** 取り込む画面を出している、落としたものの名前 */
  const [importName, setImportName] = useState<string | null>(null);
  /** 一覧を開いてから増えた（終わった）もの。ボタンに印を付ける */
  const [unseen, setUnseen] = useState(false);
  const knownDownloads = useRef<Set<string> | null>(null);
  const downloadsRef = useRef<HTMLDivElement>(null);

  const viewRef = useRef<HTMLDivElement>(null);
  /** 絵を映している要素（JPEG なら img、動画なら canvas か video）。押した位置の割り戻しに使う */
  const imgRef = useRef<HTMLElement | null>(null);
  const keyRef = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  /** 文字欄にフォーカスがあるか（スマホではキーボードが出ている） */
  const [typing, setTyping] = useState(false);
  const toggleKeyboard = () => {
    const el = keyRef.current;
    if (!el) return;
    if (document.activeElement === el) el.blur();
    else el.focus({ preventScroll: true });
  };

  // --- 起動 -------------------------------------------------------------------
  // ★パネルが初めて見えたときに起こす。隠れたタブにあるだけで Chromium を起こしていて、ホームを
  //   開いただけで起動の数秒（Windows では残った Chromium を探す PowerShell を含む）を払っていた
  const [wanted, setWanted] = useState(active);
  /** 起こすのに失敗したときのエラー（あとで絵が届けば消す） */
  const startFailed = useRef<unknown>(null);
  if (active && !wanted) setWanted(true);
  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    void (async () => {
      try {
        await startBrowser(tab);
        // backend を起動し直すと、サーバーのページは空（about:blank）に戻る。このパネルで最後に見ていたページを開き直す
        try {
          if (initialUrl && /^https?:\/\//i.test(initialUrl)) {
            await browserNavigate({ url: initialUrl }, tab);
            onInitialUrlUsed?.();
          } else {
            const st = await fetchBrowserState(tab);
            const saved = window.localStorage.getItem(`ub.browser.url.${tab}`);
            if ((!st.url || st.url === "about:blank") && saved && isReopenableUrl(saved)) await browserNavigate({ url: saved }, tab);
          }
        } catch {
          /* 開き直せなくても使える */
        }
        if (alive) setReady(true);
      } catch (e) {
        startFailed.current = e;
        if (alive) setError(e);
      }
    })();
    return () => {
      alive = false;
    };
  }, [wanted]);

  const lastTouched = useRef(0);
  const fitTimer = useRef<number | undefined>(undefined);
  const fit = useCallback((delay = 200) => {
    const el = viewRef.current;
    if (!el) return;
    window.clearTimeout(fitTimer.current);
    fitTimer.current = window.setTimeout(() => {
      void browserResize(el.clientWidth, el.clientHeight, tab).catch(() => {});
    }, delay);
  }, []);
  /** 絵の大きさがパネルと違うか */
  const mismatched = useCallback(() => {
    const el = viewRef.current;
    if (!el) return false;
    return Math.abs(frameSize.current.width - el.clientWidth) > 2 || Math.abs(frameSize.current.height - el.clientHeight) > 2;
  }, []);
  const touched = useCallback(() => {
    lastTouched.current = Date.now();
    if (mismatched()) fit(0);
  }, [fit, mismatched]);
  // --- 絵を受け取る -------------------------------------------------------------
  // ★パネルが前に出ていても、タブ・窓が見えていない間は止める（Game と同じ）。止めないと
  //   裏に回したタブでも絵を受け取り続けていた（2026-11-15）
  const [pageVisible, setPageVisible] = useState(true);
  useEffect(() => {
    const onVis = () => setPageVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);
  useEffect(() => {
    if (!ready || !active || !pageVisible || readMode) return;
    const ctrl = new AbortController();
    let last: string | null = null;
    void (async () => {
      while (!ctrl.signal.aborted) {
        // 動画で映せるなら動画で頼む（backend が動画にできなければ JPEG が来る）
        const sink = createVideoSink();
        // 実測（描いた枚数・間隔。lib/stream-stats.ts）
        if (sink) sink.stats = streamStats(`browser-${tab}`);
        try {
          const stream = await openBrowserStream(ctrl.signal, sink, tab);
          for (;;) {
            const f = await stream.next();
            if (!f) break;
            void ackBrowserStream(stream.sid, f.seq, f.delay).catch(() => {});
            // 絵が届いた＝動いている。起動の失敗などで出していた「動いていない」は消す
            setError((cur: unknown) => (cur !== null && (isNotRunning(cur) || startFailed.current === cur) ? null : cur));
            frameSize.current = { width: f.width, height: f.height };
            // 触っている間に、ほかの画面に大きさを変えられたら取り返す
            if (Date.now() - lastTouched.current < 15000 && mismatched()) fit(500);
            if (f.image) {
              const url = URL.createObjectURL(f.image);
              setFrameUrl(url);
              setVideoSink(null);
              if (last) URL.revokeObjectURL(last);
              last = url;
            } else if (sink) {
              setVideoSink((cur) => (cur === sink ? cur : sink));
            }
            setPage({ url: f.url, title: f.title });
          }
        } catch (e) {
          if (ctrl.signal.aborted) {
            sink?.dispose();
            break;
          }
          // 動画を映せなかったときは、次は JPEG で開き直す（エラーは出さない）
          if (!sink?.error) setError(e);
        }
        sink?.dispose();
        // 切れたらつなぎ直す（backend の読み直しなど）
        await new Promise((r) => setTimeout(r, 1000));
      }
    })();
    return () => {
      ctrl.abort();
      if (last) URL.revokeObjectURL(last);
    };
  }, [ready, active, pageVisible, readMode, fit, mismatched]);

  // このパネルで見ているページを覚える（backend を起動し直したとき、開き直す）
  useEffect(() => {
    if (!/^https?:\/\//i.test(page.url)) return;
    try {
      // 副作用のある URL・鍵を含む URL は覚えない（開き直さない。lib/reopen-url.ts）
      if (isReopenableUrl(page.url)) window.localStorage.setItem(`ub.browser.url.${tab}`, page.url);
      else window.localStorage.removeItem(`ub.browser.url.${tab}`);
    } catch {
      /* 覚えられなくてもよい */
    }
  }, [page.url, tab]);

  // アドレス欄は、打っている間は打っている文字、それ以外は今のページ
  const shownAddress = editingAddress ? address : page.url === "about:blank" ? "" : page.url;

  // --- 大きさをパネルに合わせる ---------------------------------------------------
  // ★サーバーのブラウザは1つで、開いている画面ぜんぶで共有している。ほかの画面（スマホと PC の
  //   両方で開いている等）が自分のパネルに合わせると、こちらの絵もその大きさになり、こちらの
  //   パネルの大きさが変わらない限り合わせ直さなかった（ずれたまま操作しにくい）。
  //   **触っている画面が大きさを取る**: 触った時と、触ってから少しの間に届いた絵の大きさが
  //   パネルと違えば合わせ直す。触っていない画面からは取り返さない（取り合いにならない）
  useEffect(() => {
    const el = viewRef.current;
    if (!ready || !el) return;
    // 開いた時とパネルの大きさが変わった時は、この画面が取る
    lastTouched.current = Date.now();
    fit();
    const ro = new ResizeObserver(() => {
      lastTouched.current = Date.now();
      fit();
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      window.clearTimeout(fitTimer.current);
    };
  }, [ready, fit, readMode]);

  // --- 落としたもの（数秒おきに見る） ---------------------------------------------
  const refreshDownloads = useCallback(async () => {
    try {
      const s = await fetchBrowserState(tab);
      setDownloads(s.downloads);
      // 新しく落とし始めたものがあれば一覧を開く（Chrome が落とし始めに一覧を出すのと同じ）
      const names = new Set(s.downloads.map((d) => d.name));
      const known = knownDownloads.current;
      if (known && s.downloads.some((d) => !known.has(d.name))) {
        setDownloadsOpen(true);
        setUnseen(true);
      }
      knownDownloads.current = names;
    } catch {
      // 一時的に読めないだけなら次で戻る
    }
  }, []);
  // ★タブが見えている間だけ。落としている最中は2秒、それ以外は6秒おき（裏でも2秒おきに読んでいた）
  const downloadingRef = useRef(false);
  const externalRef = useRef(false);
  /** 読むモードで押下・送信などをしてから少しの間は、ダウンロードの開始を早く拾う */
  const fastUntil = useRef(0);
  useEffect(() => {
    downloadingRef.current = downloads.some((d) => d.state === "inProgress");
    externalRef.current = downloads.some((d) => d.state === "inProgress" && d.external);
  }, [downloads]);
  useEffect(() => {
    if (!ready) return;
    let timer: number | undefined;
    let alive = true;
    const tick = async () => {
      if (document.visibilityState === "visible") await refreshDownloads();
      if (alive) timer = window.setTimeout(() => void tick(), Date.now() < fastUntil.current || externalRef.current ? 1000 : downloadingRef.current ? 2000 : 6000);
    };
    timer = window.setTimeout(() => void tick(), 0);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [ready, refreshDownloads]);

  // --- 操作を送る -----------------------------------------------------------------
  // ★入力は1件ずつ別々に送らない。指でなぞると 16ms ごとに送り、前の分が返る前に次が積まれて
  //   （手元で測って同時に27件）、最後になぞってから絵が追いつくまで 0.6 秒かかっていた。
  //   送るのは同時に1回だけにし、返るまでの間に来た入力は待たせて、続くなぞり（wheel）と
  //   マウスの移動は1件にまとめる（押す・離す・文字は順番どおり全部送る）
  const inputQueue = useRef<BrowserInputEvent[]>([]);
  const inputBusy = useRef(false);
  const pump = useCallback(() => {
    if (inputBusy.current || inputQueue.current.length === 0) return;
    const batch = inputQueue.current;
    inputQueue.current = [];
    inputBusy.current = true;
    void browserInput(batch, tab)
      .catch((e) => {
        if (isNotRunning(e)) void startBrowser(tab).catch((e2) => setError(e2));
        else setError(e);
      })
      .finally(() => {
        inputBusy.current = false;
        pump();
      });
  }, []);
  const send = useCallback(
    (events: BrowserInputEvent[]) => {
      const q = inputQueue.current;
      for (const ev of events) {
        const last = q[q.length - 1];
        if (ev.type === "wheel" && last?.type === "wheel") {
          q[q.length - 1] = { ...ev, deltaX: last.deltaX + ev.deltaX, deltaY: last.deltaY + ev.deltaY };
        } else if (ev.type === "mouseMove" && last?.type === "mouseMove") {
          q[q.length - 1] = ev;
        } else {
          q.push(ev);
        }
      }
      pump();
    },
    [pump],
  );

  /**
   * 絵が実際に出ている倍率。絵はパネルに収まるよう縮めて左上に寄せている（object-fit: contain）ので、
   * 大きさがパネルと違う間は余白が出る。押した位置はこの倍率で割り戻す
   */
  const frameScale = useCallback(() => {
    const r = imgRef.current?.getBoundingClientRect();
    if (!r || !frameSize.current.width || !frameSize.current.height) return 1;
    return Math.min(r.width / frameSize.current.width, r.height / frameSize.current.height) || 1;
  }, []);

  /** 画面上の点 → ブラウザの中の点 */
  const toPage = useCallback(
    (clientX: number, clientY: number) => {
      const img = imgRef.current;
      if (!img) return { x: 0, y: 0 };
      const r = img.getBoundingClientRect();
      const k = frameScale();
      return {
        x: Math.round(Math.min(frameSize.current.width, Math.max(0, (clientX - r.left) / k))),
        y: Math.round(Math.min(frameSize.current.height, Math.max(0, (clientY - r.top) / k))),
      };
    },
    [frameScale],
  );

  // マウスの移動は1コマに1回だけ送る
  const moveQueued = useRef<{ x: number; y: number } | null>(null);
  const flushMove = useCallback(() => {
    const p = moveQueued.current;
    moveQueued.current = null;
    if (p) send([{ type: "mouseMove", ...p }]);
  }, [send]);

  // 指でなぞった量（ページ送りに変える）
  const touch = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);

  const onPointerDown = (e: React.PointerEvent) => {
    touched();
    // ★指で触れたときは文字欄に移さない。移すとキーボードが出て、続くクリックで閉じ、
    //   タップのたびに一瞬出ては消えた。指で打つときは ⌨ で出す（出したら閉じるまで出たまま）
    if (e.pointerType !== "touch") keyRef.current?.focus({ preventScroll: true });
    const p = toPage(e.clientX, e.clientY);
    if (e.pointerType === "touch") {
      touch.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    const button = e.button === 2 ? "right" : e.button === 1 ? "middle" : "left";
    send([{ type: "mouseDown", ...p, button, clickCount: Math.max(1, e.detail) }]);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const tc = touch.current;
    if (e.pointerType === "touch" && tc && tc.id === e.pointerId) {
      const dx = e.clientX - tc.x;
      const dy = e.clientY - tc.y;
      if (!tc.moved && Math.hypot(dx, dy) < 6) return;
      tc.moved = true;
      tc.x = e.clientX;
      tc.y = e.clientY;
      const p = toPage(e.clientX, e.clientY);
      const scale = 1 / frameScale();
      send([{ type: "wheel", ...p, deltaX: -dx * scale, deltaY: -dy * scale }]);
      return;
    }
    if (e.pointerType === "touch") return;
    const first = moveQueued.current === null;
    moveQueued.current = toPage(e.clientX, e.clientY);
    if (first) requestAnimationFrame(flushMove);
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const p = toPage(e.clientX, e.clientY);
    if (e.pointerType === "touch") {
      const tc = touch.current;
      touch.current = null;
      // 軽く触れただけならクリック
      if (tc && !tc.moved) {
        send([
          { type: "mouseDown", ...p, clickCount: 1 },
          { type: "mouseUp", ...p, clickCount: 1 },
        ]);
      }
      return;
    }
    const button = e.button === 2 ? "right" : e.button === 1 ? "middle" : "left";
    send([{ type: "mouseUp", ...p, button, clickCount: Math.max(1, e.detail) }]);
  };

  // ホイールはパネルを送らず、ページに渡す（passive では止められないので自分で付ける）
  useEffect(() => {
    const el = viewRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      touched();
      const p = toPage(e.clientX, e.clientY);
      const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? el.clientHeight : 1;
      send([{ type: "wheel", ...p, deltaX: e.deltaX * unit, deltaY: e.deltaY * unit }]);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [send, ready, touched, toPage, readMode]);

  // --- 文字 ---------------------------------------------------------------------
  const sendTyped = (el: HTMLTextAreaElement) => {
    const text = el.value;
    el.value = "";
    if (text) send([{ type: "text", text }]);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    touched();
    if (composing.current || e.nativeEvent.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (SPECIAL_KEYS.has(e.key) || (mod && e.key.length === 1 && e.key.toLowerCase() !== "v")) {
      e.preventDefault();
      // 打ちかけの文字があれば先に送る（順番が入れ替わらないように）
      sendTyped(e.currentTarget);
      send([{ type: "key", key: e.key, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey }]);
    }
  };

  // 一覧の外を押す・Escape で閉じる
  useEffect(() => {
    if (!downloadsOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!downloadsRef.current?.contains(e.target as Node)) setDownloadsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDownloadsOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [downloadsOpen]);

  // --- アドレス欄 -----------------------------------------------------------------
  const go = () => {
    setEditingAddress(false);
    if (!address.trim()) return;
    void browserNavigate({ url: address }, tab)
      .then(() => setError(null))
      .catch((e) => setError(e));
  };

  // --- 落としたもの -----------------------------------------------------------------
  const place = async (d: BrowserDownload, thenImport: boolean) => {
    if (thenImport) {
      // 取り込みは、先に中身を選ぶ画面から（Unity と同じ）
      setNotice(null);
      setImportName(d.name);
      setDownloadsOpen(false);
      return;
    }
    setBusyName(d.name);
    setError(null);
    setNotice(null);
    try {
      const placed = await placeDownload(d.name);
      if (placed.refreshJob) {
        setNotice(t("files.refreshing", { name: d.name }));
        await awaitJobDone(placed.refreshJob, "files.refresh_failed");
      }
      setNotice(t("browser.placed", { name: d.name, path: placed.path }));
      notifyAssetsChanged();
    } catch (e) {
      setNotice(null);
      setError(e);
    } finally {
      setBusyName(null);
    }
  };

  const remove = async (d: BrowserDownload) => {
    setBusyName(d.name);
    try {
      await deleteDownload(d.name);
      await refreshDownloads();
    } catch (e) {
      setError(e);
    } finally {
      setBusyName(null);
    }
  };

  const inProgress = downloads.filter((d) => d.state === "inProgress");
  const downloadingNow = inProgress.length > 0;
  const total = inProgress.reduce((n, d) => n + d.totalBytes, 0);
  const downloadingPercent = total > 0 ? Math.floor((inProgress.reduce((n, d) => n + d.receivedBytes, 0) / total) * 100) : 25;

  return (
    <div className={styles.browserPanel}>
      {importName && (
        <PackageImportDialog source="download" path={importName} name={importName} onClose={() => setImportName(null)} />
      )}
      <div className={styles.browserToolbar}>
        <button type="button" className={`${styles.button} ${styles.buttonSm}`} disabled={!ready} title={t("browser.back")} onClick={() => {
          markHistoryNav(tab);
          void browserNavigate({ action: "back" }, tab);
        }}>
          <Icon name="arrowLeft" />
        </button>
        <button type="button" className={`${styles.button} ${styles.buttonSm}`} disabled={!ready} title={t("browser.forward")} onClick={() => {
          markHistoryNav(tab);
          void browserNavigate({ action: "forward" }, tab);
        }}>
          <Icon name="arrowRight" />
        </button>
        <button type="button" className={`${styles.button} ${styles.buttonSm}`} disabled={!ready} title={t("browser.reload")} onClick={() => void browserNavigate({ action: "reload" }, tab)}>
          <Icon name="reload" />
        </button>
        {/* キーボードは映像のときだけ（読むモードでは、ページの入力欄へ直に打つ） */}
        {!readMode && (
        <button
          type="button"
          className={`${styles.button} ${styles.buttonSm}`}
          disabled={!ready}
          aria-pressed={typing}
          title={t("browser.keyboard_toggle")}
          // 押してもフォーカスを移さない（移すと文字欄から外れてキーボードが閉じる）
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggleKeyboard}
          aria-label={t("browser.keyboard_toggle")}
        >
          <Icon name="keyboard" />
        </button>
        )}
        <input
          className={`${styles.field} ${styles.fieldSm} ${styles.browserAddress}`}
          value={shownAddress}
          placeholder={t("browser.address_placeholder")}
          disabled={!ready}
          inputMode="url"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onFocus={(e) => {
            setAddress(shownAddress);
            setEditingAddress(true);
            e.currentTarget.select();
          }}
          onBlur={() => setEditingAddress(false)}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              go();
              e.currentTarget.blur();
            }
          }}
        />
        <div className={styles.browserDownloadsAnchor} ref={downloadsRef}>
          <button
            type="button"
            className={`${styles.button} ${styles.buttonSm} ${styles.browserDownloadsButton}`}
            aria-expanded={downloadsOpen}
            aria-label={t("browser.downloads_button")}
            title={t("browser.downloads_button")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setDownloadsOpen((v) => !v);
              setUnseen(false);
            }}
          >
            <Icon name="download" />
            {downloadingNow ? (
              <span className={styles.browserDownloadsRing} style={{ ["--p" as string]: `${downloadingPercent}%` }} />
            ) : (
              unseen && !downloadsOpen && <span className={styles.browserDownloadsDot} />
            )}
          </button>
          {downloadsOpen && (
            <div className={styles.browserDownloadsPopover} role="dialog" aria-label={t("browser.downloads")}>
              <div className={styles.browserDownloadsHead}>{t("browser.downloads")}</div>
              {notice && <p className={styles.muted}>{notice}</p>}
              {downloads.length === 0 && <p className={styles.muted}>{t("browser.downloads_empty")}</p>}
              {downloads.map((d) => (
                <div key={d.id ?? d.name} className={styles.browserDownloadRow}>
                  <div className={styles.browserDownloadMain}>
                    <span className={styles.browserDownloadName} title={downloadDisplayName(d, t)}>
                      {downloadDisplayName(d, t)}
                    </span>
                    {d.state === "inProgress" ? (
                      <span className={styles.browserDownloadProgress}>
                        <span
                          style={{ width: d.totalBytes > 0 ? `${Math.floor((d.receivedBytes / d.totalBytes) * 100)}%` : "100%" }}
                          className={d.totalBytes > 0 ? undefined : styles.browserDownloadProgressUnknown}
                        />
                      </span>
                    ) : null}
                    <span className={styles.browserDownloadMeta}>
                      {d.state === "inProgress"
                        ? d.totalBytes > 0
                          ? `${formatBytes(d.receivedBytes)} / ${formatBytes(d.totalBytes)}`
                          : formatBytes(d.receivedBytes)
                        : d.state === "canceled"
                          ? t("browser.download_failed")
                          : formatBytes(d.totalBytes)}
                    </span>
                  </div>
                  {d.state === "completed" && !d.external && (
                    <div className={styles.browserDownloadActions}>
                      {importable(d.name) && (
                        <button type="button" className={`${styles.button} ${styles.buttonSm} ${styles.buttonPrimary}`} disabled={busyName !== null} onClick={() => void place(d, true)}>
                          {t("browser.import")}
                        </button>
                      )}
                      <button type="button" className={`${styles.button} ${styles.buttonSm}`} disabled={busyName !== null} onClick={() => void place(d, false)}>
                        {t("browser.place")}
                      </button>
                      <button type="button" className={`${styles.button} ${styles.buttonSm}`} disabled={busyName !== null} onClick={() => void remove(d)}>
                        {t("browser.delete")}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
        {/* 設定とたまに使う操作（文字の大きさ・映像との切り替え・この端末で開く）。帯を一列に収めるため、ここへまとめる */}
        <button
          type="button"
          className={`${styles.button} ${styles.buttonSm}`}
          aria-haspopup="menu"
          aria-expanded={moreMenu !== null}
          aria-label={t("browser.more")}
          title={t("browser.more")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            if (moreMenu) {
              setMoreMenu(null);
              return;
            }
            const r = e.currentTarget.getBoundingClientRect();
            setMoreMenu({ x: r.right, y: r.bottom + 2 });
          }}
        >
          <Icon name="more" />
        </button>
        {moreMenu && (
          <PopupMenu
            x={moreMenu.x}
            y={moreMenu.y}
            alignRight
            onClose={() => setMoreMenu(null)}
            items={[
              ...(readMode
                ? [
                    {
                      // ★1 行に「−」「今 n%」「＋」。今の値を押すと 100% に戻す（100% のときは押せないが薄くしない）
                      key: "zoom",
                      label: t("browser.read_zoom"),
                      icon: <Icon name="textSize" />,
                      inline: [
                        {
                          key: "zoom-out",
                          label: t("browser.read_zoom_out"),
                          content: <Icon name="dash" />,
                          disabled: readZoom <= 0.7,
                          onSelect: () => setReadZoom(readZoom - 0.1),
                        },
                        {
                          key: "zoom-reset",
                          label: t("browser.read_zoom_reset", { n: Math.round(readZoom * 100) }),
                          content: `${Math.round(readZoom * 100)}%`,
                          value: true,
                          disabled: readZoom === 1,
                          onSelect: () => setReadZoom(1),
                        },
                        {
                          key: "zoom-in",
                          label: t("browser.read_zoom_in"),
                          content: <Icon name="plus" />,
                          disabled: readZoom >= 2,
                          onSelect: () => setReadZoom(readZoom + 0.1),
                        },
                      ],
                    },
                    { key: "refresh", label: t("browser.read_refresh"), icon: <Icon name="recapture" />, separator: true, disabled: !ready, onSelect: () => setReadRefresh((n) => n + 1) },
                  ]
                : []),
              {
                key: "mode",
                label: readMode ? t("browser.read_to_stream") : t("browser.read_mode_back"),
                icon: <Icon name={readMode ? "video" : "book"} />,
                separator: readMode,
                disabled: !ready,
                onSelect: () => setReadMode(!readMode),
              },
              {
                key: "open-client",
                label: t("browser.open_in_client"),
                icon: <Icon name="external" />,
                separator: true,
                disabled: !/^https?:\/\//i.test(page.url),
                onSelect: () => window.open(page.url, "_blank", "noopener,noreferrer"),
              },
            ]}
          />
        )}
      </div>
      {error !== null && <ErrorNotice error={error} onDismiss={() => setError(null)} />}
      {readMode ? (
        <BrowserReadView
          tab={tab}
          active={active && ready}
          onPage={setPage}
          onOpenNew={onOpenNew}
          zoom={readZoom}
          refreshSeq={readRefresh}
          onInteract={() => {
            fastUntil.current = Date.now() + 20000;
          }}
          onNeedStream={() => {
            setReadMode(false);
            setNotice(t("browser.read_form"));
          }}
        />
      ) : (
      <div
        ref={viewRef}
        className={styles.browserView}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          touch.current = null;
        }}
        onContextMenu={(e) => e.preventDefault()}
        // 画面を押しても文字欄からフォーカスを外さない（外れるとキーボードが閉じる）
        onMouseDown={(e) => e.preventDefault()}
      >
        {videoSink ? (
          <div
            className={styles.browserFrame}
            ref={(host) => {
              if (!host) return;
              const el = videoSink.element;
              el.className = styles.browserFrame;
              el.setAttribute("aria-label", page.title);
              if (el.parentElement !== host) host.replaceChildren(el);
              imgRef.current = el;
            }}
          />
        ) : frameUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img ref={(el) => void (imgRef.current = el)} src={frameUrl} alt={page.title} draggable={false} className={styles.browserFrame} />
        ) : (
          <p className={styles.previewStartingNote}>{t("browser.starting")}</p>
        )}
        {/* 文字を受ける見えない欄（IME の変換もここで確定させる） */}
        <textarea
          ref={keyRef}
          className={styles.browserKeys}
          aria-label={t("browser.keyboard")}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onFocus={() => setTyping(true)}
          onBlur={() => setTyping(false)}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={(e) => {
            composing.current = false;
            sendTyped(e.currentTarget);
          }}
          onInput={(e) => {
            if (!composing.current) sendTyped(e.currentTarget);
          }}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            e.preventDefault();
            const text = e.clipboardData.getData("text");
            if (text) send([{ type: "text", text }]);
          }}
        />
      </div>
      )}
    </div>
  );
}
