"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { clearLogs, fetchHistory } from "@/lib/api";
import { requestAssistantDraft } from "@/lib/events";
import type { HistoryEntry, LogEntry, LogSource, LogStreamHello } from "@/lib/types";
import { ErrorNotice } from "./ErrorNotice";
import { useT } from "../context/LocaleContext";
import { usePanelHost } from "../context/PanelHostContext";
import { useSearchShortcut } from "./useSearchShortcut";
import { StackLine, isUnityError, useUnityConsole } from "./UnityConsoleView";
import type { MessageKey } from "@/lib/i18n";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Console パネル
//
// unibridge の各所のログ（Unity の仕事・パッケージ・Git・アップロード・プロジェクト・履歴・サーバー。backend の
// 1本のバス `logs/bus.ts`）と、Unity の Console（ツールの Debug.Log・警告・エラー。スタックトレースつき）を、
// 同じ形の行で時刻の順に並べる。上の「すべて・unibridge・Unity」で出すものを切り替え、unibridge の出どころはピルで
// 絞る（何も選ばなければ全部。選んだピルは色が付いて左端に寄る。ピルの列は横に送る）。
//
// ★行の並べ方は1つにした（以前は unibridge は2行、Unity は1行）。一度はピルだけにしたが、本人の頼みで
//   unibridge と Unity の切り替えは戻した（2026-11-19）。
//   - 「操作から」: 操作の履歴を1つ選ぶと、その操作から次の操作までのログだけを出す
//   - エラーの行には「AI で直す」。Claude パネルの入力欄に、エラーの中身を入れた頼みを下書きする（送るのは本人）
//
// **各パネルのその場のログ表示はこちらに寄せた**（2026-08-12にユーザーが決定）。
// ただし「実行中であること」「失敗したことと理由」は各パネルに残してある。
// ---------------------------------------------------------------------------

/** 一覧の出どころ。"editor" は Unity の Console */
type Source = LogSource | "editor";

const UNIBRIDGE_SOURCES: LogSource[] = ["unity", "vpm", "git", "upload", "project", "history", "system"];

function sourceLabel(source: Source, t: (key: MessageKey) => string): string {
  if (source === "editor") return t("log.source.editor");
  if (source === "unity") return t("log.source.unity");
  if (source === "git") return "Git";
  return t(`log.source.${source}` as MessageKey);
}

/** `14:03:22` */
function formatTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

type Row = {
  key: string;
  time: number;
  source: Source;
  level: "info" | "warn" | "error";
  text: string;
  stack?: string;
  count: number;
};

export function LogPanel() {
  const t = useT();
  const panelHost = usePanelHost();
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [connected, setConnected] = useState(false);
  const [hello, setHello] = useState<LogStreamHello | null>(null);
  /** since の続きが捨てられていた回数（画面に「途切れている」と出すため） */
  const [gaps, setGaps] = useState(0);
  const [error, setError] = useState<unknown>(null);

  /** 出すもの: 両方・unibridge のログだけ・Unity の Console だけ */
  const [view, setView] = useState<"all" | "unibridge" | "unity">("all");
  /** 絞り込む unibridge の出どころ（空なら全部） */
  const [picked, setPicked] = useState<Set<LogSource>>(() => new Set());
  const hidden = useMemo(() => {
    const h = new Set<Source>();
    // ピルを選んだら、選んだ出どころだけ（Unity の Console も出さない）
    if (view === "unibridge" || picked.size > 0) h.add("editor");
    for (const s of UNIBRIDGE_SOURCES) if (view === "unity" || (picked.size > 0 && !picked.has(s))) h.add(s);
    return h;
  }, [view, picked]);
  const [query, setQuery] = useState("");
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [collapse, setCollapse] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const unity = useUnityConsole(!hidden.has("editor"));

  const rootRef = useRef<HTMLDivElement>(null);
  useSearchShortcut(rootRef);
  const listRef = useRef<HTMLDivElement>(null);

  /**
   * いちばん下にいるか。
   * **上に遡っている最中に新しい行で飛ばされないようにする**ためのもので、
   * これが無いと過去のログを読んでいる間ずっと下へ引っ張られて読めない。
   */
  const followRef = useRef(true);

  // -------------------------------------------------------------------------
  // 受信。接続すると溜まっている分が先に流れてくるので、過去分は別途取らない
  // -------------------------------------------------------------------------
  useEffect(() => {
    const es = new EventSource("/api/logs/stream");
    es.addEventListener("open", () => {
      setConnected(true);
      setError(null);
    });
    es.addEventListener("hello", (ev) => {
      setHello(JSON.parse((ev as MessageEvent).data) as LogStreamHello);
    });
    es.addEventListener("log", (ev) => {
      const entry = JSON.parse((ev as MessageEvent).data) as LogEntry;
      setEntries((prev) => {
        // EventSourceは切断時に自動再接続し、Last-Event-ID で続きから受け取る。
        // それでも取りこぼしより二重表示の方が起きやすいので、seqで弾く
        if (prev.length > 0 && entry.seq <= prev[prev.length - 1].seq) return prev;
        return [...prev, entry];
      });
    });
    es.addEventListener("gap", () => setGaps((n) => n + 1));
    // EventSourceは自分で再接続するので、ここで閉じない。「今つながっていない」ことだけ画面に出す
    es.addEventListener("error", () => setConnected(false));
    return () => es.close();
  }, []);

  // -------------------------------------------------------------------------
  // 操作から（操作の履歴を1つ選ぶと、その操作から次の操作までのログだけ）
  // -------------------------------------------------------------------------
  const [ops, setOps] = useState<HistoryEntry[]>([]);
  const [opId, setOpId] = useState("");
  const loadOps = useCallback(() => {
    void fetchHistory(20)
      .then((h) => setOps(h.entries))
      .catch(() => {
        // 履歴を読めなくても、ほかの絞り込みは使える
      });
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(loadOps, 0);
    return () => window.clearTimeout(timer);
  }, [loadOps]);
  const range = useMemo(() => {
    const i = ops.findIndex((o) => o.id === opId);
    if (i < 0) return null;
    // 履歴は新しい順。次の操作は1つ前の要素
    const from = Date.parse(ops[i].at) - 1000;
    const to = i > 0 ? Date.parse(ops[i - 1].at) : Infinity;
    return { from, to };
  }, [ops, opId]);

  // -------------------------------------------------------------------------
  // 並べる
  // -------------------------------------------------------------------------
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all: Row[] = [];
    for (const e of entries) {
      all.push({ key: `u${e.seq}`, time: e.time, source: e.source, level: e.level, text: e.line, count: 1 });
    }
    if (!hidden.has("editor")) {
      for (const x of unity.items) {
        all.push({
          key: `e${x.seq}`,
          time: x.time,
          source: "editor",
          level: isUnityError(x.type) ? "error" : x.type === "Warning" ? "warn" : "info",
          text: x.message,
          stack: x.stack || undefined,
          count: 1,
        });
      }
    }
    const list = all
      .filter((r) => {
        if (hidden.has(r.source)) return false;
        if (errorsOnly && r.level === "info") return false;
        if (range && (r.time < range.from || r.time >= range.to)) return false;
        if (q && !r.text.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => a.time - b.time);
    if (!collapse) return list;
    // 同じ出どころ・強さ・文・トレースをまとめる（Unity の Collapse と同じ。最初に出た位置に、数を添える）
    const groups = new Map<string, Row>();
    for (const r of list) {
      const k = `${r.source}\u0000${r.level}\u0000${r.text}\u0000${r.stack ?? ""}`;
      const g = groups.get(k);
      if (g) g.count += 1;
      else groups.set(k, { ...r });
    }
    return [...groups.values()];
  }, [entries, unity.items, hidden, errorsOnly, range, query, collapse]);

  /** 出どころごとの件数（絞り込みの前の数）。0件の種類も出す */
  const counts = useMemo(() => {
    const map = new Map<Source, number>();
    for (const e of entries) map.set(e.source, (map.get(e.source) ?? 0) + 1);
    map.set("editor", unity.items.length);
    return map;
  }, [entries, unity.items]);
  const levelCounts = useMemo(() => {
    let warn = 0;
    let err = 0;
    for (const r of rows) {
      if (r.level === "warn") warn += r.count;
      else if (r.level === "error") err += r.count;
    }
    return { warn, err };
  }, [rows]);

  // -------------------------------------------------------------------------
  // 自動追尾
  // -------------------------------------------------------------------------
  const onScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    // 数px の余裕を持たせる（端数で「下にいない」と判定されるのを防ぐ）
    followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  }, []);
  useEffect(() => {
    // ★送るのは一覧の中だけ。scrollIntoView は外の箱も送るので、低いパネルでは上の絞り込みの帯が
    //   画面の外へ押し出され、無くなったように見えた
    const el = listRef.current;
    if (followRef.current && el) el.scrollTop = el.scrollHeight;
  }, [rows]);

  // ピルの並び: 選んだものを左端に寄せる（並びが変わったら、前の位置から滑らせる。FLIP）
  const pillOrder = useMemo(
    () => [...UNIBRIDGE_SOURCES.filter((x) => picked.has(x)), ...UNIBRIDGE_SOURCES.filter((x) => !picked.has(x))],
    [picked],
  );
  const pillsRef = useRef<HTMLDivElement>(null);
  const pillRects = useRef(new Map<string, DOMRect>());
  const togglePick = (source: LogSource) => {
    const box = pillsRef.current;
    if (box) {
      pillRects.current = new Map([...box.querySelectorAll<HTMLElement>("[data-pill]")].map((el) => [el.dataset.pill!, el.getBoundingClientRect()]));
    }
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(source)) next.delete(source);
      else next.add(source);
      return next;
    });
    // 選んだピルが見えるように、列を左端へ戻す
    box?.scrollTo({ left: 0, behavior: "smooth" });
  };
  // 横に送れる続きがある側を data-more に出す（CSS が端を薄くする）
  const markMore = useCallback(() => {
    const el = pillsRef.current;
    if (!el) return;
    const start = el.scrollLeft > 2;
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    const v = start && end ? "both" : start ? "start" : end ? "end" : "";
    if (el.dataset.more !== v) {
      if (v) el.dataset.more = v;
      else delete el.dataset.more;
    }
  }, []);
  useEffect(() => {
    const el = pillsRef.current;
    if (!el) return;
    markMore();
    const ro = new ResizeObserver(markMore);
    ro.observe(el);
    el.addEventListener("scroll", markMore, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", markMore);
    };
  }, [markMore, view]);

  useLayoutEffect(() => {
    const box = pillsRef.current;
    const before = pillRects.current;
    if (!box || before.size === 0 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    pillRects.current = new Map();
    for (const el of box.querySelectorAll<HTMLElement>("[data-pill]")) {
      const a = before.get(el.dataset.pill!);
      if (!a) continue;
      const b = el.getBoundingClientRect();
      const dx = a.left - b.left;
      if (Math.abs(dx) < 1) continue;
      el.animate([{ transform: `translateX(${dx}px)` }, { transform: "none" }], { duration: 180, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
    }
  }, [pillOrder]);

  /** 出しているものを消す。unibridge のログは backend のバッファごと（**この端末だけの話ではない**） */
  const clear = async () => {
    setError(null);
    try {
      if (view !== "unity") {
        await clearLogs();
        setEntries([]);
        setGaps(0);
        setHello((h) => (h ? { ...h, dropped: 0 } : h));
      }
      if (view !== "unibridge") await unity.clear();
    } catch (e) {
      setError(e);
    }
  };

  /** エラーの中身を入れた頼みを、Claude パネルの入力欄に下書きして開く */
  const fixWithAi = (r: Row) => {
    const stack = (r.stack ?? "")
      .split("\n")
      .filter((l) => l.trim())
      .slice(0, 15)
      .join("\n");
    const body = [r.text, stack].filter(Boolean).join("\n");
    requestAssistantDraft(
      t("log.fix_prompt", { source: sourceLabel(r.source, t), time: formatTime(r.time), body: body.slice(0, 4000) }),
    );
    panelHost?.showPanel("assistant");
  };

  return (
    <div className={styles.logPanel} ref={rootRef}>
      {error ? <ErrorNotice error={error} onDismiss={() => setError(null)} /> : null}
      {unity.error ? <ErrorNotice error={unity.error} /> : null}

      <div className={styles.logToolbar}>
        <span className={styles.segTabs} role="tablist" aria-label={t("log.view")}>
          {(["all", "unibridge", "unity"] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              className={view === v ? styles.segTabOn : styles.segTab}
              onClick={() => setView(v)}
            >
              {v === "all" ? t("log.view_all") : v === "unity" ? t("unity_console.tab") : t("unity_console.tab_unibridge")}
            </button>
          ))}
        </span>
        <input
          type="search"
          data-search
          className={styles.logSearch}
          placeholder={t("log.search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          className={styles.logSince}
          aria-label={t("log.since_op")}
          title={t("log.since_op")}
          value={opId}
          onFocus={loadOps}
          onPointerDown={loadOps}
          onChange={(e) => setOpId(e.target.value)}
        >
          <option value="">{t("log.since_op_all")}</option>
          {ops.map((o) => (
            <option key={o.id} value={o.id}>
              {formatTime(Date.parse(o.at))} {o.label ?? o.job}
            </option>
          ))}
        </select>
        <label className={styles.settingsChoice}>
          <input type="checkbox" checked={collapse} onChange={(e) => setCollapse(e.target.checked)} />
          {t("unity_console.collapse")}
        </label>
        <label className={styles.settingsChoice}>
          <input type="checkbox" checked={errorsOnly} onChange={(e) => setErrorsOnly(e.target.checked)} />
          {t("log.errors_only")}
        </label>
        <span className={styles.muted}>{t("log.level_counts", { warn: levelCounts.warn, err: levelCounts.err })}</span>
        <button type="button" className={styles.fileDownloadLink} onClick={() => void clear()}>
          {t("log.clear")}
        </button>
      </div>

      {view !== "unity" && (
        <div className={styles.logFilters} ref={pillsRef} role="group" aria-label={t("log.sources")}>
          {pillOrder.map((src) => {
            const on = picked.has(src);
            return (
              <button
                key={src}
                type="button"
                data-pill={src}
                className={`${styles.logFilterChip} ${on ? styles.logFilterChipOn : ""}`}
                onClick={() => togglePick(src)}
                aria-pressed={on}
              >
                {sourceLabel(src, t)}
                <span className={styles.logFilterCount}>{counts.get(src) ?? 0}</span>
              </button>
            );
          })}
        </div>
      )}

      {/*
        **捨てたことも、切れていることも黙らない。**
        ログパネルが「全部ここにある」と言いながら黙って落とすのが一番困る
      */}
      {hello && hello.dropped > 0 && (
        <p className={styles.settingsWarn}>{t("log.dropped", { dropped: hello.dropped, capacity: hello.capacity })}</p>
      )}
      {gaps > 0 && <p className={styles.settingsWarn}>{t("log.gaps")}</p>}
      {!connected && <p className={styles.settingsWarn}>{t("log.disconnected")}</p>}
      {!hidden.has("editor") && !unity.running && <p className={styles.muted}>{t("unity_console.not_running")}</p>}
      {!hidden.has("editor") && unity.skipped && <p className={styles.settingsWarn}>{t("unity_console.skipped")}</p>}

      {/*
        **空の案内は箱の中に置く。** 外に出すと、空の黒い箱が全高を占めたまま
        その下に文字が押し出されて読みにくくなる（403px幅で実際にそうなった）
      */}
      <div className={styles.logList} ref={listRef} onScroll={onScroll}>
        {entries.length === 0 && unity.items.length === 0 && connected && <p className={styles.logEmpty}>{t("log.empty")}</p>}
        {(entries.length > 0 || unity.items.length > 0) && rows.length === 0 && (
          <p className={styles.logEmpty}>{t("log.no_match", { total: entries.length + unity.items.length })}</p>
        )}
        {rows.map((r) => {
          const opened = open === r.key;
          const first = r.text.split("\n")[0];
          const more = r.text.includes("\n") || !!r.stack || first.length > 80;
          return (
            <div
              key={r.key}
              className={`${styles.unityConsoleRow} ${
                r.level === "error" ? styles.logRowError : r.level === "warn" ? styles.logRowWarn : ""
              }`}
            >
              <div className={styles.logRowHead}>
                <button
                  type="button"
                  className={styles.unityConsoleHead}
                  aria-expanded={more ? opened : undefined}
                  onClick={() => setOpen(opened ? null : r.key)}
                >
                  <span className={styles.logTime}>{formatTime(r.time)}</span>
                  <span className={styles.logSource}>{sourceLabel(r.source, t)}</span>
                  <span className={styles.logLine}>{first}</span>
                  {r.count > 1 && <span className={styles.unityConsoleCount}>{r.count}</span>}
                </button>
                {r.level === "error" && (
                  <button type="button" className={styles.logFixButton} onClick={() => fixWithAi(r)}>
                    {t("log.fix_with_ai")}
                  </button>
                )}
              </div>
              {opened && (
                <div className={styles.unityConsoleDetail}>
                  <pre className={styles.unityConsoleMessage}>{r.text}</pre>
                  {r.stack && (
                    <div className={styles.unityConsoleStack}>
                      {r.stack
                        .split("\n")
                        .filter((l) => l.trim())
                        .map((l, i) => (
                          <StackLine key={i} line={l} />
                        ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
