"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clearLogs } from "@/lib/api";
import type { LogEntry, LogSource, LogStreamHello } from "@/lib/types";
import { ErrorNotice } from "./ErrorNotice";
import { useT } from "../context/LocaleContext";
import { useSearchShortcut } from "./useSearchShortcut";
import { UnityConsoleView } from "./UnityConsoleView";
import type { MessageKey } from "@/lib/i18n";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// ログ集約パネル
//
// 各所のログ（Unity・パッケージ・Git・アップロード・プロジェクト・履歴・サーバー）が
// backendの1本のバスに集まっている（`logs/bus.ts`）。ここはそれを出すだけ。
//
// **各パネルのその場のログ表示はこちらに寄せた**（2026-08-12にユーザーが決定）。
// ただし「実行中であること」「失敗したことと理由」は各パネルに残してある。
// 全部消すと、このパネルを開いていない人にはボタンを押した反応が無くなる。
// ---------------------------------------------------------------------------

/**
 * ログの出どころの名前。
 *
 * `Unity` と `Git` は製品名なので訳さない（辞書にも入れない）。
 * 残りは辞書から引く
 */
function sourceLabel(source: LogSource, t: (key: MessageKey) => string): string {
  if (source === "unity") return "Unity";
  if (source === "git") return "Git";
  return t(`log.source.${source}` as MessageKey);
}

const SOURCE_ORDER: LogSource[] = [
  "unity",
  "vpm",
  "git",
  "upload",
  "project",
  "history",
  "system",
];

/** `14:03:22` */
function formatTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function LogPanel() {
  const t = useT();
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [connected, setConnected] = useState(false);
  const [hello, setHello] = useState<LogStreamHello | null>(null);
  /** since の続きが捨てられていた回数（画面に「途切れている」と出すため） */
  const [gaps, setGaps] = useState(0);
  const [error, setError] = useState<unknown>(null);

  const [hidden, setHidden] = useState<Set<LogSource>>(() => new Set());
  const [query, setQuery] = useState("");
  const [errorsOnly, setErrorsOnly] = useState(false);
  /** 出すもの: unibridge のログ（各所の操作）か、Unity の Console（ツールのログ・エラー。スタックトレースつき） */
  const [view, setView] = useState<"unibridge" | "unity">("unibridge");

  const rootRef = useRef<HTMLDivElement>(null);
  useSearchShortcut(rootRef);
  const listRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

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

    // EventSourceは自分で再接続するので、ここで閉じない。
    // 「今つながっていない」ことだけ画面に出す
    es.addEventListener("error", () => setConnected(false));

    return () => es.close();
  }, []);

  // -------------------------------------------------------------------------
  // 自動追尾
  // -------------------------------------------------------------------------
  const onScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    // 数px の余裕を持たせる（端数で「下にいない」と判定されるのを防ぐ）
    followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (hidden.has(e.source)) return false;
      if (errorsOnly && e.level === "info") return false;
      if (q && !e.line.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [entries, hidden, errorsOnly, query]);

  useEffect(() => {
    if (followRef.current) bottomRef.current?.scrollIntoView({ block: "nearest" });
  }, [filtered]);

  const toggleSource = (source: LogSource) => {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(source)) next.delete(source);
      else next.add(source);
      return next;
    });
  };

  /** backendのバッファごと消す。**この端末だけの話ではない**ので文言で断る */
  const clear = async () => {
    setError(null);
    try {
      await clearLogs();
      setEntries([]);
      setGaps(0);
      setHello((h) => (h ? { ...h, dropped: 0 } : h));
    } catch (e) {
      setError(e);
    }
  };

  /** 出どころごとの件数（絞り込みの前の数）。0件の種類も出す */
  const counts = useMemo(() => {
    const map = new Map<LogSource, number>();
    for (const e of entries) map.set(e.source, (map.get(e.source) ?? 0) + 1);
    return map;
  }, [entries]);

  const switcher = (
    <div className={styles.logViewSwitch} role="tablist">
      {(["unibridge", "unity"] as const).map((v) => (
        <button
          key={v}
          type="button"
          role="tab"
          aria-selected={view === v}
          className={view === v ? styles.gizmoToolOn : styles.gizmoTool}
          onClick={() => setView(v)}
        >
          {v === "unity" ? t("unity_console.tab") : t("unity_console.tab_unibridge")}
        </button>
      ))}
    </div>
  );

  if (view === "unity")
    return (
      <div className={styles.logPanel} ref={rootRef}>
        <UnityConsoleView switcher={switcher} />
      </div>
    );

  return (
    <div className={styles.logPanel} ref={rootRef}>
      {error ? <ErrorNotice error={error} /> : null}

      <div className={styles.logToolbar}>
        {switcher}
        <input
          type="search"
          data-search
          className={styles.logSearch}
          placeholder={t("log.search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className={styles.settingsChoice}>
          <input
            type="checkbox"
            checked={errorsOnly}
            onChange={(e) => setErrorsOnly(e.target.checked)}
          />
          {t("log.errors_only")}
        </label>
        <button type="button" className={styles.fileDownloadLink} onClick={() => void clear()}>
          {t("log.clear")}
        </button>
      </div>

      <div className={styles.logFilters}>
        {SOURCE_ORDER.map((s) => (
          <button
            key={s}
            type="button"
            className={`${styles.logFilterChip} ${
              hidden.has(s) ? styles.logFilterChipOff : ""
            }`}
            onClick={() => toggleSource(s)}
            aria-pressed={!hidden.has(s)}
          >
            {sourceLabel(s, t)}
            <span className={styles.logFilterCount}>{counts.get(s) ?? 0}</span>
          </button>
        ))}
      </div>

      {/*
        **捨てたことも、切れていることも黙らない。**
        ログパネルが「全部ここにある」と言いながら黙って落とすのが一番困る
      */}
      {hello && hello.dropped > 0 && (
        <p className={styles.settingsWarn}>
          {t("log.dropped", { dropped: hello.dropped, capacity: hello.capacity })}
        </p>
      )}
      {gaps > 0 && (
        <p className={styles.settingsWarn}>{t("log.gaps")}</p>
      )}
      {!connected && (
        <p className={styles.settingsWarn}>{t("log.disconnected")}</p>
      )}

      {/*
        **空の案内は箱の中に置く。** 外に出すと、空の黒い箱が全高を占めたまま
        その下に文字が押し出されて読みにくくなる（403px幅で実際にそうなった）
      */}
      <div className={styles.logList} ref={listRef} onScroll={onScroll}>
        {entries.length === 0 && connected && (
          <p className={styles.logEmpty}>{t("log.empty")}</p>
        )}
        {entries.length > 0 && filtered.length === 0 && (
          <p className={styles.logEmpty}>
            {t("log.no_match", { total: entries.length })}
          </p>
        )}
        {filtered.map((e) => (
          <div
            key={e.seq}
            className={`${styles.logRow} ${
              e.level === "error"
                ? styles.logRowError
                : e.level === "warn"
                  ? styles.logRowWarn
                  : ""
            }`}
          >
            <span className={styles.logTime}>{formatTime(e.time)}</span>
            <span className={styles.logSource}>{sourceLabel(e.source, t)}</span>
            <span className={styles.logLine}>{e.line}</span>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}
