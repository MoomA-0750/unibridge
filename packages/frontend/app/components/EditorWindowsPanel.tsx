"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  EditorWindowCatalog,
  EditorWindowEntry,
  EditorWindowShot,
  EditorWindowTypeCatalog,
  EditorWindowTypeEntry,
} from "@unibridge/shared";
import {
  captureEditorWindow,
  closeEditorWindow,
  fetchEditorWindows,
  fetchEditorWindowTypes,
  openEditorWindow,
} from "@/lib/api";
import { normalizeForSearch, stopEnterPropagation } from "@/lib/inspector";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Unityの窓をブラウザに出すパネル（L3-b）
//
// L1/L2のパネルと決定的に違うのは、**中身の意味をこちらが一切知らないこと**。
// Hierarchyは木、Inspectorはプロパティの表として読めるが、ここに出るのは
// ツールが自分で描いた絵で、こちらから見ればただのピクセルでしかない。
// だから画面の作りも「一覧から選んで開く／撮る／閉じる」だけに絞ってある。
//
// **押す（クリック）はまだ無い**（L3-c）。撮れることと押せることは別で、
// 押すのは書き込む操作なので履歴に載せる必要がある。
//
// ★ここが守っていること（どれも実測で踏んだもの。findings F29-6）:
//   - `position` を持ち回らない。**毎回のキャプチャが返す値だけを見る**
//   - タイトルを同一性の判定に使わない（窓が自分で書き換える）。指すのは常に `id`
//   - `capturable` が false の窓には撮影ボタンを出さない
//     （ドックに載った窓を撮るとエディタごとSIGSEGVで落ちる）
//   - 撮った直後の1枚が真っ白なことがある。`blank` が立っていたらその旨を出す
// ---------------------------------------------------------------------------

/** 窓を1枚指す。**型名ではなくid**（同じ型が何枚も開きうる） */
type Selected = { id: number; generation: string } | null;

export function EditorWindowsPanel() {
  const t = useT();

  const [types, setTypes] = useState<EditorWindowTypeCatalog | null>(null);
  const [windows, setWindows] = useState<EditorWindowCatalog | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<Selected>(null);
  const [shot, setShot] = useState<EditorWindowShot | null>(null);

  // objectURLは明示的に捨てないと、撮るたびにBlobが溜まる
  const shotRef = useRef<EditorWindowShot | null>(null);
  useEffect(() => {
    shotRef.current = shot;
  }, [shot]);
  useEffect(() => {
    return () => {
      if (shotRef.current) URL.revokeObjectURL(shotRef.current.url);
    };
  }, []);

  const replaceShot = useCallback((next: EditorWindowShot | null) => {
    setShot((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return next;
    });
  }, []);

  /** どの操作もUnityを起こすので、走っている間は他を押させない */
  const run = useCallback(
    async (what: string, fn: () => Promise<void>) => {
      setBusy(what);
      setError(null);
      try {
        await fn();
      } catch (e) {
        setError(e);
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  const loadWindows = useCallback(
    () =>
      run("windows", async () => {
        setWindows(await fetchEditorWindows());
      }),
    [run],
  );

  const loadTypes = useCallback(
    () =>
      run("types", async () => {
        setTypes(await fetchEditorWindowTypes());
      }),
    [run],
  );

  const open = useCallback(
    (type: EditorWindowTypeEntry) =>
      run("open", async () => {
        const entry = await openEditorWindow({ type: type.type, width: 460, height: 780 });
        setSelected({ id: entry.id, generation: entry.generation });
        replaceShot(null);
        setWindows(await fetchEditorWindows());
      }),
    [run, replaceShot],
  );

  const capture = useCallback(
    (w: EditorWindowEntry) =>
      run("capture", async () => {
        const next = await captureEditorWindow(w.id);
        setSelected({ id: w.id, generation: next.meta?.generation ?? w.generation });
        replaceShot(next);
      }),
    [run, replaceShot],
  );

  const close = useCallback(
    (w: EditorWindowEntry) =>
      run("close", async () => {
        await closeEditorWindow(w.id);
        if (selected?.id === w.id) {
          setSelected(null);
          replaceShot(null);
        }
        setWindows(await fetchEditorWindows());
      }),
    [run, replaceShot, selected],
  );

  // 最初の1回だけ「今開いている窓」を見に行く。
  // **型の一覧は自動で取りに行かない**（何百件もあり、Unityを起こす）
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadWindows();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const needle = normalizeForSearch(filter);
  const shownTypes = (types?.items ?? []).filter((item) => {
    if (!needle) return !item.builtin;
    return (
      normalizeForSearch(item.type).includes(needle) ||
      normalizeForSearch(item.assembly).includes(needle)
    );
  });

  return (
    <div className={styles.dockPanelBody}>
      <div className={styles.menuHead}>
        <span className={styles.muted}>
          {windows
            ? t("editor_windows.count", { count: windows.items.length })
            : t("common.loading")}
        </span>
        <button
          type="button"
          className={styles.inspectorMinorButton}
          onClick={loadWindows}
          disabled={busy !== null}
        >
          {t("editor_windows.refresh")}
        </button>
      </div>

      {error !== null && <ErrorNotice error={error} onRetry={loadWindows} />}

      {/* ------------------------------------------------------------------
          開いている窓
      ------------------------------------------------------------------- */}
      <ul className={styles.menuList}>
        {(windows?.items ?? []).map((w) => (
          <li key={w.id} className={styles.menuItem}>
            <div className={styles.menuItemMain}>
              <span className={styles.menuItemLabel}>{w.title || w.type}</span>
              <span className={styles.menuMeta}>
                {w.type} / {w.assembly}
              </span>
              <span className={styles.menuItemBadges}>
                {/* **撮れるかどうかは親で決まる。** 出さないと理由が分からない */}
                <span className={w.capturable ? styles.menuBadge : styles.menuBadgeWarn}>
                  {w.parentKind}
                </span>
                <span className={styles.menuBadge}>id {w.id}</span>
              </span>
            </div>
            <div className={styles.menuItemBadges}>
              <button
                type="button"
                className={styles.inspectorMinorButton}
                onClick={() => capture(w)}
                // ドックに載った窓は撮らせない（撮るとエディタごと落ちる）
                disabled={busy !== null || !w.capturable}
                title={w.capturable ? undefined : t("editor_windows.not_capturable")}
              >
                {t("editor_windows.capture")}
              </button>
              <button
                type="button"
                className={styles.inspectorMinorButton}
                onClick={() => close(w)}
                disabled={busy !== null}
              >
                {t("common.close")}
              </button>
            </div>
          </li>
        ))}
      </ul>

      {/* ------------------------------------------------------------------
          撮れた絵
      ------------------------------------------------------------------- */}
      {shot && (
        <div className={styles.editorWindowShot}>
          {/* backendが返すPNGをそのまま出すだけなのでnext/imageの最適化は不要 */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            className={styles.previewImage}
            src={shot.url}
            alt={t("editor_windows.shot_alt")}
            // 実寸で出す。`pixelsPerPoint` は毎回返ってくるので焼き込まない
            style={{
              width: shot.meta ? `${shot.meta.widthPx / shot.meta.pixelsPerPoint}px` : undefined,
              maxWidth: "100%",
            }}
          />
          {shot.meta && (
            <p className={styles.previewHint}>
              {t("editor_windows.shot_meta", {
                w: Math.round(shot.meta.widthPx),
                h: Math.round(shot.meta.heightPx),
                ppp: shot.meta.pixelsPerPoint,
                hash: shot.meta.hash,
                generation: shot.meta.generation,
              })}
            </p>
          )}
          {/* 窓は在るが中身が描かれていない。黙って真っ白を見せない */}
          {shot.meta?.blank && (
            <p className={styles.previewHint}>{t("editor_windows.blank")}</p>
          )}
          {/* ヘッダを読めなかった＝世代も座標も分からない。押す時に効いてくる */}
          {!shot.meta && <p className={styles.previewHint}>{t("editor_windows.no_meta")}</p>}
        </div>
      )}

      {/* ------------------------------------------------------------------
          開ける型
          **一覧は自動では取りに行かない**（Unityを起こすうえ、何百件もある）
      ------------------------------------------------------------------- */}
      <div className={styles.menuHead}>
        <span className={styles.muted}>
          {types
            ? t("editor_windows.type_count", {
                shown: shownTypes.length,
                total: types.items.length,
              })
            : t("editor_windows.types_not_listed")}
        </span>
        <button
          type="button"
          className={styles.inspectorMinorButton}
          onClick={loadTypes}
          disabled={busy !== null}
        >
          {types ? t("editor_windows.refresh") : t("editor_windows.list_types")}
        </button>
      </div>

      {types && (
        <>
          <input
            className={styles.logSearch}
            value={filter}
            placeholder={t("editor_windows.filter_placeholder")}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={stopEnterPropagation}
          />
          <ul className={styles.menuList}>
            {shownTypes.slice(0, 200).map((item) => (
              <li key={item.type} className={styles.menuItem}>
                <div className={styles.menuItemMain}>
                  <span className={styles.menuItemLabel}>{item.label}</span>
                  <span className={styles.menuMeta}>{item.assembly}</span>
                </div>
                <button
                  type="button"
                  className={styles.inspectorMinorButton}
                  onClick={() => open(item)}
                  disabled={busy !== null}
                >
                  {t("editor_windows.open")}
                </button>
              </li>
            ))}
          </ul>
          {/* **同じ型を2回開けば窓が2枚できる**（重複排除が無い）ことを言っておく */}
          <p className={styles.previewHint}>{t("editor_windows.open_note")}</p>
        </>
      )}
    </div>
  );
}
