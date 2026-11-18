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

export function UnityToolWindowPanel({ windowType, width = 900, height = 640 }: { windowType: string; width?: number; height?: number }) {
  const t = useT();
  const [windowId, setWindowId] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const list = await fetchEditorWindows();
        let w = list.items.find((i) => i.type === windowType && i.capturable);
        if (!w) w = await openEditorWindow({ type: windowType, width, height });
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
