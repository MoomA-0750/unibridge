"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, clearUnityConsole, fetchUnityConsole, type UnityConsoleItem } from "@/lib/api";
import { notifyUnityPing } from "@/lib/events";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Unity の Console（ツールの Debug.Log・警告・エラー・例外。スタックトレースつき）を読む。
//
// 常駐の中の控え（UnibridgeConsole.cs）を、見えている間だけ 2 秒おきに読む。常駐が動いていなければ
// 読まない（起こさない）。並べるのは Console パネル（LogPanel.tsx。unibridge のログと同じ一覧に並べる）。
// トレースの「Assets/…:行」を押すと、ファイルパネルでそのスクリプトを光らせる
// ---------------------------------------------------------------------------

const POLL_MS = 2000;
const KEEP = 2000;

export const isUnityError = (type: UnityConsoleItem["type"]) => type === "Error" || type === "Exception" || type === "Assert";

/** スタックトレースの1行。「(at Assets/…cs:12)」は押せるようにする */
export function StackLine({ line }: { line: string }) {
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

/** Unity の Console の控えを読み続ける。enabled が false の間は読まない */
export function useUnityConsole(enabled = true) {
  const [items, setItems] = useState<UnityConsoleItem[]>([]);
  const [running, setRunning] = useState(true);
  const [skipped, setSkipped] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const lastRef = useRef(0);

  useEffect(() => {
    if (!enabled) return;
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
          // ダイアログの間は読めないだけ（帯が出ている）。次の回で読む
          const modal = e instanceof ApiError && e.code === "unity_in_modal";
          if (alive && !modal && !(e instanceof DOMException && e.name === "AbortError")) setError(e);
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
  }, [enabled]);

  const clear = useCallback(async () => {
    await clearUnityConsole();
    setItems([]);
    setSkipped(false);
  }, []);

  return { items, running, skipped, error, clear };
}
