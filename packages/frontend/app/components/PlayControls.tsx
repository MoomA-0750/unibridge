"use client";

import { onShortcut, type ShortcutId } from "@/lib/shortcuts";
import { useCallback, useEffect, useRef, useState } from "react";
import { escapeUnityModal, fetchEditorWindows, postPlayControl } from "@/lib/api";
import { refreshUnityStatus, useUnityParked, useUnityStatusFeed } from "@/lib/unity-status-feed";
import type { UnityStatusResponse } from "@/lib/types";
import { UnityConfirmDialog, UnityWindowDialog } from "./UnityDialog";
import { unityWindowTitle } from "@/lib/unity-windows";
import { notifyUnityContentChanged } from "@/lib/events";
import { useAutoPreview } from "../context/AutoPreviewContext";
import { useHierarchyPick } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Unity の上部の Play・Pause・Step と同じボタン。Play 中は押されたままの見た目になり、
// メニューバーの下に「抜けると消える」の注意を常に出す（Unity が画面の色を変えるのに当たる）。
//
// Play 中の編集は止めない（手早く試す・Play 中にしかできない確かめのため）。
// 入る・抜けるで中の物が入れ替わるので、そのたびに Hierarchy と Scene を取り直す。
// ---------------------------------------------------------------------------

type PlayState = "edit" | "entering" | "playing" | "exiting" | "unknown";

/** 押してから切り替わりを待つ上限（Play に入る読み込み直しは十数秒、初回は1分近い） */
const PENDING_LIMIT_MS = 90_000;
/** ダイアログの窓を自動で探す回数の上限（状態の問い合わせ 0.7 秒おきに1回） */
const DIALOG_SEARCH_TRIES = 8;

export function PlayControls() {
  const t = useT();
  const { requestRecapture } = useAutoPreview();
  const { dumpedScenePath } = useHierarchyPick("dumpedScenePath");
  const [state, setState] = useState<PlayState>("edit");
  const [paused, setPaused] = useState(false);
  /** 押した直後で、まだ Unity の状態がそれに追いついていない（入る・抜けるを押した） */
  const [pending, setPending] = useState<"play" | "stop" | null>(null);
  /** Unity が起動中・終了中か */
  const [unityBusyStarting, setUnityBusyStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingSince = useRef(0);
  /**
   * Unity がダイアログ（モーダル）の中で止まっているか。★メニューから実行したツールがエラーの窓を
   * ダイアログで開いても画面に出ず、ほかの操作が後ろで待たされて「動かない」ように見えていた
   * （Setup Outfit で実測）。常に帯で知らせ、開く・閉じるを付ける
   */
  const [inModal, setInModal] = useState(false);
  const wasModal = useRef(false);
  /**
   * ダイアログが出たら、言われなくてもタブで出す（Unity でも前に出てくるため）。
   * 出た瞬間はまだ窓の一覧に載っていないことがあるので、見つかるまで次の問い合わせでも試す
   * （回数の上限つき）。一度出したら、本人がタブを閉じても出し直さない（帯の「ダイアログを出す」で出せる）
   */
  const autoOpenPending = useRef(0);
  const lastSettled = useRef<"edit" | "playing">("edit");

  /**
   * Unity が開いたダイアログ。確認（DisplayDialog）は題・文・ボタン、ツールの窓のダイアログは窓の id。
   * 画面のダイアログで出す（前は浮いたタブで出していた）
   */
  const [dialog, setDialog] = useState<{ title: string; message: string; buttons: string[] } | null>(null);
  const [modalWindow, setModalWindow] = useState<{ id: number; title: string } | null>(null);
  /** 「あとで答える」で隠した（帯の「ダイアログを出す」で出し直す） */
  const [hidden, setHidden] = useState(false);

  /** ツールの窓のダイアログを探している最中か（状態が届くたびに重ねて探さない） */
  const findingDialog = useRef(false);
  /**
   * いちばん手前のツールの窓のダイアログを探す。見つかったか返す。`frontOnly` は前面の窓だけ
   * （ダイアログは前面になる。開く前の一覧には、ほかのツールの窓しか無いことがある）
   */
  const findDialogWindow = useCallback(async (frontOnly = false): Promise<boolean> => {
    const list = await fetchEditorWindows();
    const dialogs = list.items.filter(
      (w) =>
        w.capturable &&
        w.type !== "UnityEditor.InspectorWindow" &&
        w.type !== "UnibridgeMenuWindow" &&
        w.type !== "UnibridgeDialogWindow",
    );
    const w = dialogs.find((d) => d.focused) ?? (frontOnly ? undefined : dialogs[dialogs.length - 1]);
    if (!w) return false;
    setModalWindow((prev) => (prev?.id === w.id ? prev : { id: w.id, title: unityWindowTitle(w) }));
    return true;
  }, []);

  const apply = useCallback(async (s: UnityStatusResponse) => {
    try {
      setUnityBusyStarting(s.state === "starting" || s.state === "stopping");
      const modal = s.state === "running" && s.inModal === true;
      setInModal(modal);
      const confirm = modal ? (s.dialog ?? null) : null;
      setDialog((prev) => (JSON.stringify(prev) === JSON.stringify(confirm) ? prev : confirm));
      // ダイアログが閉じたら、待たされていたもの（Inspector など）を取り直させる
      if (wasModal.current && !modal) notifyUnityContentChanged();
      if (!wasModal.current && modal) {
        autoOpenPending.current = DIALOG_SEARCH_TRIES;
        setHidden(false);
      }
      if (!modal) {
        autoOpenPending.current = 0;
        setModalWindow(null);
      }
      wasModal.current = modal;
      // 確認のダイアログでなければ、ツールの窓のダイアログを探して出す
      // ★見つからないまま探し続けると、ダイアログの間 0.7 秒おきに窓の一覧を読み、問い合わせも重なっていた。
      //   探している間は重ねない（2026-11-15）。1回で諦めると、ダイアログが開く前に出した一覧の問い合わせに
      //   相乗りして（`request` が同じ GET をまとめる）窓が見つからず、小窓が出ないままになった（2026-12-09）
      if (modal && !confirm && autoOpenPending.current > 0 && !findingDialog.current) {
        autoOpenPending.current -= 1;
        findingDialog.current = true;
        try {
          // 最後の回だけは、前面の印が無くても手前の窓を出す
          if (await findDialogWindow(autoOpenPending.current > 0)) autoOpenPending.current = 0;
        } finally {
          findingDialog.current = false;
        }
      }
      const next = (s.state === "running" ? (s.playState ?? "edit") : "edit") as PlayState;
      if (next === "unknown") return; // 読み込み直しの最中。前の表示のまま
      setState(next);
      setPaused(s.paused === true);
      // 押した結果に追いついたら pending を下ろす。追いつく前の "edit"（読み込み直しの直後）は待つ
      setPending((p) => {
        if (p === "play" && next === "playing") return null;
        if (p === "stop" && next === "edit") return null;
        if (p && Date.now() - pendingSince.current > PENDING_LIMIT_MS) return null;
        return p;
      });
      // 入った・抜けたで中の物が入れ替わる。Hierarchy・Inspector・Scene を取り直す
      if ((next === "playing" || next === "edit") && next !== lastSettled.current) {
        lastSettled.current = next;
        notifyUnityContentChanged();
        requestRecapture(dumpedScenePath || undefined);
      }
    } catch {
      // 状態が取れないだけなら黙る（右上の Unity の状態表示が受け持つ）
    }
  }, [requestRecapture, dumpedScenePath, findDialogWindow]);
  /** 押した直後などに今すぐ取り直す（結果は下の購読で apply に届く） */
  const poll = useCallback(() => refreshUnityStatus().catch(() => {}), []);

  const transitioning = pending !== null || state === "entering" || state === "exiting";

  const openDialog = async () => {
    setHidden(false);
    try {
      if (!dialog) await findDialogWindow();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const closeDialog = async () => {
    try {
      await escapeUnityModal();
      void poll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // 問い合わせは画面全体で1本（`unity-status-feed.ts`）。切り替え中・ダイアログが開いている間は急がせる
  useUnityStatusFeed((s) => {
    if (s) void apply(s);
  }, { fast: transitioning || inModal });

  const playing = state === "playing";
  // 上限で Unity を閉じている間は、どれも押せない（「もう一度開く」まで Unity を起こさない）。
  // Unity が起きている途中・止まる途中も押せない（押しても起きるまで待たされるだけ。2026-11-18 の点検）
  const unusable = useUnityParked() || unityBusyStarting;

  const send = async (action: "play" | "stop" | "pause" | "resume" | "step") => {
    setError(null);
    if (action === "play" || action === "stop") {
      pendingSince.current = Date.now();
      setPending(action);
    }
    try {
      await postPlayControl(action);
      if (action === "pause" || action === "resume" || action === "step") void poll();
    } catch (e) {
      setPending(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // ▶ は Play と Stop を兼ねる（Unity と同じ）。入る途中は押されたまま、抜ける途中は戻した見た目
  const playOn = pending === "play" || (pending !== "stop" && (playing || state === "entering"));

  // Ctrl+P・Ctrl+Shift+P・Ctrl+Alt+P（Unity と同じ）。ボタンを押すのと同じ
  const shortcutRef = useRef<(id: ShortcutId) => boolean>(() => false);
  useEffect(() => {
    shortcutRef.current = (id) => {
      // ボタンが押せない間は何もしない（ボタンと同じ条件）
      if (unusable) return false;
      if (id === "play") {
        if (!transitioning) void send(playOn ? "stop" : "play");
      } else if (id === "pause") {
        if (pending === null) void send(paused ? "resume" : "pause");
      } else if (id === "step") {
        if (playing && pending === null) void send("step");
      } else return false;
      return true;
    };
  });
  useEffect(() => onShortcut((id) => shortcutRef.current(id)), []);

  return (
    <>
      <div className={styles.playControls} role="group" aria-label={t("play.group")}>
        <button
          type="button"
          className={playOn ? styles.playButtonOn : styles.playButton}
          aria-pressed={playOn}
          title={playOn ? t("play.stop") : t("play.play")}
          disabled={unusable || transitioning}
          onClick={() => void send(playOn ? "stop" : "play")}
        >
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M4 2.5v11l9-5.5z" fill="currentColor" />
          </svg>
        </button>
        <button
          type="button"
          className={paused ? styles.playButtonOn : styles.playButton}
          aria-pressed={paused}
          title={t("play.pause")}
          disabled={unusable || pending !== null}
          onClick={() => void send(paused ? "resume" : "pause")}
        >
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M4 3h3v10H4zM9 3h3v10H9z" fill="currentColor" />
          </svg>
        </button>
        <button
          type="button"
          className={styles.playButton}
          title={t("play.step")}
          disabled={unusable || !playing || pending !== null}
          onClick={() => void send("step")}
        >
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M3 3v10l7-5zM11 3h2v10h-2z" fill="currentColor" />
          </svg>
        </button>
        {transitioning && (
          <span className={styles.playStateText}>
            {pending === "stop" || state === "exiting" ? t("play.exiting") : t("play.entering")}
          </span>
        )}
      </div>
      {inModal && !hidden && dialog && <UnityConfirmDialog dialog={dialog} onAnswered={() => void poll()} />}
      {inModal && !hidden && !dialog && modalWindow && (
        <UnityWindowDialog
          windowId={modalWindow.id}
          title={modalWindow.title}
          onCancel={() => void closeDialog()}
          onHide={() => setHidden(true)}
          onGone={() => {
            setModalWindow(null);
            autoOpenPending.current = DIALOG_SEARCH_TRIES;
          }}
        />
      )}
      {inModal && (
        <div className={styles.playBannerError} role="alert">
          {t("modal.banner")}{" "}
          <button type="button" className={styles.bannerButton} onClick={() => void openDialog()}>
            {t("modal.open")}
          </button>{" "}
          <button type="button" className={styles.bannerButton} onClick={() => void closeDialog()}>
            {t("modal.close")}
          </button>
        </div>
      )}
      {(playing || error) && (
        <div className={error ? styles.playBannerError : styles.playBanner} role="status">
          {error ? t("play.failed", { error }) : paused ? t("play.banner_paused") : t("play.banner")}
        </div>
      )}
    </>
  );
}
