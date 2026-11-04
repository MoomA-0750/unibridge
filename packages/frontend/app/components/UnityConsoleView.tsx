"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { clearUnityConsole, fetchUnityConsole, type UnityConsoleItem } from "@/lib/api";
import { notifyUnityPing } from "@/lib/events";
import { ErrorNotice } from "./ErrorNotice";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Unity の Console（ツールの Debug.Log・警告・エラー・例外。スタックトレースつき）。
//
// 常駐の中の控え（UnibridgeConsole.cs）を、見えている間だけ 2 秒おきに読む。常駐が動いていなければ
// 読まない（起こさない）。Unity の Console と同じく、同じ行をまとめる（Collapse）・エラーと警告だけ・
// 消す（Clear）。行を押すと全文とスタックトレースを開く。トレースの「Assets/…:行」を押すと、
// ファイルパネルでそのスクリプトを光らせる（コードを書く場所は無いので、場所を示すまで）
// ---------------------------------------------------------------------------

const POLL_MS = 2000;
const KEEP = 2000;

function formatTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const isError = (type: UnityConsoleItem["type"]) => type === "Error" || type === "Exception" || type === "Assert";

/** スタックトレースの1行。「(at Assets/…cs:12)」は押せるようにする */
function StackLine({ line }: { line: string }) {
  const m = /\(at ((?:Assets|Packages)\/[^:)]+):(\d+)\)/.exec(line);
  if (!m) return <div>{line}</div>;
  const [all, file, row] = m;
  const i = line.indexOf(all);
  return (
    <div>
      {line.slice(0, i)}(at{" "}
      <button type="button" className={styles.unityConsoleLink} onClick={() => notifyUnityPing({ assetPath: file })}>
        {file}:{row}
      </button>
      ){line.slice(i + all.length)}
    </div>
  );
}

/** switcher: Console パネルの「unibridge・Unity」の切り替え（検索欄と同じ行の左端に置く） */
export function UnityConsoleView({ switcher }: { switcher?: React.ReactNode }) {
  const t = useT();
  const [items, setItems] = useState<UnityConsoleItem[]>([]);
  const [running, setRunning] = useState(true);
  const [skipped, setSkipped] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [collapse, setCollapse] = useState(false);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const lastRef = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);

  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const controller = new AbortController();
    const tick = async () => {
      if (!alive) return;
      if (!document.hidden) {
        try {
          const res = await fetchUnityConsole(lastRef.current, controller.signal);
          if (!alive) return;
          setRunning(res.running);
          setError(null);
          if (res.running) {
            if (res.skipped) setSkipped(true);
            // 常駐が起き直すと番号が 1 から始まり直す。前より小さければ読み直す
            if (res.last < lastRef.current) {
              lastRef.current = 0;
              setItems([]);
            } else {
              const fresh = res.items;
              lastRef.current = Math.max(lastRef.current, res.last);
              setItems((prev) => {
                const kept = res.cleared > 0 ? prev.filter((x) => x.seq > res.cleared) : prev;
                const next = fresh.length ? [...kept, ...fresh.filter((x) => !kept.some((k) => k.seq === x.seq))] : kept;
                return next.length > KEEP ? next.slice(next.length - KEEP) : next;
              });
            }
          }
        } catch (e) {
          if (alive && !(e instanceof DOMException && e.name === "AbortError")) setError(e);
        }
      }
      timer = window.setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => {
      alive = false;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = items.filter((x) => {
      if (errorsOnly && x.type === "Log") return false;
      if (q && !x.message.toLowerCase().includes(q)) return false;
      return true;
    });
    if (!collapse) return list.map((x) => ({ item: x, count: 1, key: String(x.seq) }));
    // 同じ種類・文・トレースをまとめる（Unity の Collapse と同じ。最初に出た位置に、数を添える）
    const groups = new Map<string, { item: UnityConsoleItem; count: number; key: string }>();
    for (const x of list) {
      const k = `${x.type}\u0000${x.message}\u0000${x.stack}`;
      const g = groups.get(k);
      if (g) g.count += 1;
      else groups.set(k, { item: x, count: 1, key: `c${x.seq}` });
    }
    return [...groups.values()];
  }, [items, errorsOnly, query, collapse]);

  const counts = useMemo(() => {
    let log = 0;
    let warn = 0;
    let err = 0;
    for (const x of items) {
      if (x.type === "Warning") warn++;
      else if (isError(x.type)) err++;
      else log++;
    }
    return { log, warn, err };
  }, [items]);

  useEffect(() => {
    if (followRef.current) listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [shown]);

  const clear = async () => {
    setError(null);
    try {
      await clearUnityConsole();
      setItems([]);
      setSkipped(false);
    } catch (e) {
      setError(e);
    }
  };

  return (
    <>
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
          <input type="checkbox" checked={collapse} onChange={(e) => setCollapse(e.target.checked)} />
          {t("unity_console.collapse")}
        </label>
        <label className={styles.settingsChoice}>
          <input type="checkbox" checked={errorsOnly} onChange={(e) => setErrorsOnly(e.target.checked)} />
          {t("unity_console.errors_only")}
        </label>
        <span className={styles.muted}>
          {t("unity_console.counts", { log: counts.log, warn: counts.warn, err: counts.err })}
        </span>
        <button type="button" className={styles.fileDownloadLink} onClick={() => void clear()}>
          {t("log.clear")}
        </button>
      </div>
      {!running && <p className={styles.muted}>{t("unity_console.not_running")}</p>}
      {skipped && <p className={styles.settingsWarn}>{t("unity_console.skipped")}</p>}
      <div
        className={styles.logList}
        ref={listRef}
        onScroll={() => {
          const el = listRef.current;
          if (el) followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {running && items.length === 0 && <p className={styles.logEmpty}>{t("unity_console.empty")}</p>}
        {shown.map(({ item, count, key }) => {
          const opened = open === key;
          const first = item.message.split("\n")[0];
          return (
            <div
              key={key}
              className={`${styles.unityConsoleRow} ${
                isError(item.type) ? styles.logRowError : item.type === "Warning" ? styles.logRowWarn : ""
              }`}
            >
              <button
                type="button"
                className={styles.unityConsoleHead}
                aria-expanded={opened}
                onClick={() => setOpen(opened ? null : key)}
              >
                <span className={styles.logTime}>{formatTime(item.time)}</span>
                <span className={styles.logLine}>{first}</span>
                {count > 1 && <span className={styles.unityConsoleCount}>{count}</span>}
              </button>
              {opened && (
                <div className={styles.unityConsoleDetail}>
                  <pre className={styles.unityConsoleMessage}>{item.message}</pre>
                  {item.stack && (
                    <div className={styles.unityConsoleStack}>
                      {item.stack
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
    </>
  );
}
