"use client";

import { useEffect, useState } from "react";
import { detachInspectorPreview, fetchEditorWindows } from "@/lib/api";
import { notifyUnityWindowChanged, onUnityContentChanged } from "@/lib/events";
import { useHierarchyPick } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import { EditorWindowsPanel } from "./EditorWindowsPanel";
import { ErrorNotice } from "./ErrorNotice";
import { ObjectPreviewPanel } from "./ObjectPreviewPanel";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Preview のタブ（2026-11-18、本人が案1に決めた。SPEC の未決事項5）。
//
// 本家のプレビューの窓（Unity の PreviewWindow。Inspector の下のプレビューを切り離したもの）を出す。
// RGB・アルファの切り替え、再生、光の向きなど本家の操作がそのまま使える。
// 本家が絵を出せない物だけ、同じタブの中で unibridge が描いた絵（ObjectPreviewPanel）に替える:
//   - シーンの物（ブレンドシェイプを変えた今の姿）: Unity 自身が描かないので本家は空
//   - FBX・Prefab などの形: 画面なしの Unity では本家が空だった
// 本家の絵は長い辺 512px までなので、大きく見たいときは「大きい絵」で unibridge の絵（画面の画素密度込みで 2048px まで）にする。
// ★以前は「プレビュー」ボタンで unibridge の絵のタブ、帯の右クリックの「別のタブに出す」で本家の窓のタブ、と
//   入口が2つでタブも別だった。どちらもこのタブを開く
// ---------------------------------------------------------------------------

const MODE_KEY = "unibridge.preview.mode-large";

/** 本家のプレビューの窓が絵を出せない物か */
function nativeCannotDraw(kind: "node" | "asset" | null, assetPath: string | null): boolean {
  if (kind === "node") return true;
  return !!assetPath && /\.(prefab|fbx|obj|blend|dae|3ds|max|ma|mb)$/i.test(assetPath);
}

function readLarge(): boolean {
  try {
    return localStorage.getItem(MODE_KEY) === "1";
  } catch {
    return false;
  }
}

export function PreviewTabPanel() {
  const t = useT();
  const { selectedAssetPath, selectionKind } = useHierarchyPick("selectedAssetPath", "selectionKind");
  const [large, setLarge] = useState(readLarge);
  const toggleLarge = (v: boolean) => {
    setLarge(v);
    try {
      localStorage.setItem(MODE_KEY, v ? "1" : "0");
    } catch {
      // 覚えられなくても、この画面の間は効く
    }
  };

  // 本家のプレビューの窓を用意する（あれば使い、無ければ Inspector から切り離す）
  const [windowId, setWindowId] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const list = await fetchEditorWindows();
        let w = list.items.find((i) => i.type === "UnityEditor.PreviewWindow");
        if (!w) {
          const inspector = list.items.find((i) => i.type === "UnityEditor.InspectorWindow" && i.capturable);
          if (!inspector) throw new Error(t("preview_tab.no_inspector"));
          w = await detachInspectorPreview(inspector.id);
          // Inspector はプレビューを自分では描かなくなる（Unity と同じ）。撮り直して帯を消す
          notifyUnityWindowChanged(inspector.id);
        }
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
  }, [attempt, t]);
  // Unity が入れ替わったら用意し直す
  useEffect(() => {
    if (!error) return;
    return onUnityContentChanged(() => setAttempt((a) => a + 1));
  }, [error]);

  const own = large || nativeCannotDraw(selectionKind, selectedAssetPath);

  return (
    <div className={styles.previewTab}>
      <div className={styles.previewTabBar} role="group" aria-label={t("preview_tab.mode")}>
        <span className={styles.seg}>
          <button type="button" className={`${styles.segItem} ${!large ? styles.segItemOn : ""}`} aria-pressed={!large} onClick={() => toggleLarge(false)}>
            {t("preview_tab.native")}
          </button>
          <button type="button" className={`${styles.segItem} ${large ? styles.segItemOn : ""}`} aria-pressed={large} onClick={() => toggleLarge(true)}>
            {t("preview_tab.large")}
          </button>
        </span>
        {own && !large && <span className={styles.previewTabNote}>{t("preview_tab.own_note")}</span>}
      </div>
      <div className={styles.previewTabBody}>
        {own ? (
          <ObjectPreviewPanel />
        ) : error ? (
          <div className={styles.dockPanelBody}>
            <ErrorNotice error={error} onRetry={() => setAttempt((a) => a + 1)} />
          </div>
        ) : windowId === null ? (
          <div className={styles.dockPanelBody}>
            <p className={`${styles.muted} ${styles.panelPlaceholder}`}>{t("common.loading")}</p>
          </div>
        ) : (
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
        )}
      </div>
    </div>
  );
}
