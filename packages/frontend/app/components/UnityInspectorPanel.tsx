"use client";

import { useEffect, useState } from "react";
import { fetchEditorWindows, openEditorWindow, setEditorWindowTarget } from "@/lib/api";
import { notifyUnityWindowChanged, onUnityContentChanged } from "@/lib/events";
import { useHierarchy } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import { EditorWindowsPanel } from "./EditorWindowsPanel";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Inspector（Unity の本物）。Unity と同じく、Hierarchy で選んだ物を出し続ける。
//
// 中身は Unity の Inspector の窓そのもの（仮の窓）なので、ツールが独自に描く画面
// （「Launch FaceEmo」など）もそのまま押せる。開いている Inspector の窓を使い回し、
// Unity が入れ替わって窓が無くなったら、新しく開き直す。
// ---------------------------------------------------------------------------

export function UnityInspectorPanel() {
  const t = useT();
  const { selectedNode } = useHierarchy();
  const targetId = selectedNode?.id ?? "";
  const [windowId, setWindowId] = useState<number | null>(null);
  /** 窓を開き直した回数（窓が無くなったら増やして開き直す） */
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<unknown>(null);

  // Inspector の窓を用意する（あれば使い回す）
  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const list = await fetchEditorWindows();
          let w = list.items.find((i) => i.type === "UnityEditor.InspectorWindow" && i.capturable);
          if (!w) {
            w = await openEditorWindow({ type: "UnityEditor.InspectorWindow", width: 460, height: 900 });
          }
          if (!alive) return;
          setError(null);
          setWindowId(w.id);
        } catch (e) {
          if (alive) setError(e);
        }
      })();
    }, 0);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [attempt]);

  // 選んだ物に合わせる（何も選んでいなければ空の Inspector）
  useEffect(() => {
    if (windowId === null) return;
    let alive = true;
    void (async () => {
      try {
        await setEditorWindowTarget(windowId, targetId || undefined);
        if (!alive) return;
        // ★前の失敗の表示を消す。Play を抜けた直後は、Hierarchy が新しい id を取り直す前に
        //   Play 中の id で差して「見つかりません」になり、取り直したあと差し直して通っても
        //   エラーが出たままだった
        setError(null);
        notifyUnityWindowChanged(windowId);
      } catch (e) {
        if (alive) setError(e);
      }
    })();
    return () => {
      alive = false;
    };
  }, [windowId, targetId]);

  // ★Play に入る・抜けるときの読み込み直しの最中に窓を取りに行くと、通信が切れて失敗する
  //   （socket hang up）。入りきった・抜けきったときの「中身が変わった」でやり直す
  useEffect(() => {
    if (!error) return;
    return onUnityContentChanged(() => setAttempt((a) => a + 1));
  }, [error]);

  // シーンの中身が変わった（Scene のギズモ・Claude・窓での操作など）ら撮り直す
  useEffect(() => {
    if (windowId === null) return;
    let timer: number | undefined;
    const off = onUnityContentChanged(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => notifyUnityWindowChanged(windowId), 300);
    });
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, [windowId]);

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
        <p className={styles.muted}>{t("common.loading")}</p>
      </div>
    );
  }
  return (
    <EditorWindowsPanel
      key={windowId}
      fixedWindowId={windowId}
      windowActions={false}
      reopenWhenGone
      onWindowGone={() => {
        setWindowId(null);
        setAttempt((a) => a + 1);
      }}
    />
  );
}
