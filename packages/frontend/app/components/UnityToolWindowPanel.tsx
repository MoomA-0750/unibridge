"use client";

import { useEffect, useState } from "react";
import { fetchEditorWindows, openEditorWindow } from "@/lib/api";
import { onUnityContentChanged } from "@/lib/events";
import { useT } from "../context/LocaleContext";
import { EditorWindowsPanel } from "./EditorWindowsPanel";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Unity の決まった窓（Lighting・Audio Mixer・Profiler など）を1枚のパネルとして出す。
// 開いている同じ型の窓があれば使い回し、無ければ開く（「＋」から何度開いても窓を増やさない）。
// 中身は Unity の窓を映す既存の仕組み（EditorWindowsPanel）で描く
// ---------------------------------------------------------------------------

/**
 * ★同じ型を同時に開きに行くと、どちらも「まだ無い」を見て2枚できた（開発時の effect の2回実行・
 *   同じ並びの復元）。開いている最中の要求は共有する
 */
const opening = new Map<string, ReturnType<typeof openEditorWindow>>();
function ensureWindow(type: string, width: number, height: number) {
  const pending = opening.get(type);
  if (pending) return pending;
  const next = (async () => {
    const list = await fetchEditorWindows();
    return list.items.find((i) => i.type === type && i.capturable) ?? (await openEditorWindow({ type, width, height }));
  })().finally(() => opening.delete(type));
  opening.set(type, next);
  return next;
}

export function UnityToolWindowPanel({ windowType, width = 900, height = 640 }: { windowType: string; width?: number; height?: number }) {
  const t = useT();
  const [windowId, setWindowId] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const w = await ensureWindow(windowType, width, height);
        if (!alive) return;
        setError(null);
        setWindowId(w.id);
      } catch (e) {
        if (alive) setError(e);
      }
    })();
    return () => {
      alive = false;
    };
  }, [windowType, width, height, attempt]);

  // 失敗していたら、Unity が戻ってきたときに自分で開き直す
  useEffect(() => {
    if (!error) return;
    return onUnityContentChanged(() => setAttempt((a) => a + 1));
  }, [error]);

  if (error) {
    return (
      <div className={styles.dockPanelBody}>
        <ErrorNotice error={error} onRetry={() => setAttempt((a) => a + 1)} />
      </div>
    );
  }
  if (windowId === null) {
    return (
      <div className={styles.dockPanelBody}>
        <p className={`${styles.muted} ${styles.panelPlaceholder}`}>{t("common.loading")}</p>
      </div>
    );
  }
  return (
    <EditorWindowsPanel
      key={windowId}
      fixedWindowId={windowId}
      reopenWhenGone
      onWindowGone={() => {
        setWindowId(null);
        setAttempt((a) => a + 1);
      }}
    />
  );
}
