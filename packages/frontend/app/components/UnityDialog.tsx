"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { answerUnityDialog } from "@/lib/api";
import { useT } from "../context/LocaleContext";
import { EditorWindowsPanel } from "./EditorWindowsPanel";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Unity が出すダイアログを、画面のダイアログ（取り込みの画面と同じ形）で出す。
// - 確認のダイアログ（DisplayDialog）は題・文・ボタンをそのまま出し、押したボタンを Unity に渡す
// - ツールが自分の窓をダイアログとして開いたもの（ShowModal）は、その窓の絵をこの中に出して押す
// Unity は答えるまで次の作業に進まない（Unity のダイアログと同じく、ほかの操作は待たされる）
// ---------------------------------------------------------------------------

export function UnityConfirmDialog({
  dialog,
  onAnswered,
}: {
  dialog: { title: string; message: string; buttons: string[] };
  onAnswered: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const answer = async (i: number) => {
    setBusy(true);
    setError(null);
    try {
      await answerUnityDialog(i);
      onAnswered();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return createPortal(
    <div className={styles.modalOverlay}>
      <div className={styles.modal} role="alertdialog" aria-modal="true" aria-labelledby="unity-dialog-title">
        <div className={styles.unityDialogFrom}>{t("modal.from_unity")}</div>
        <h2 className={styles.modalTitle} id="unity-dialog-title">
          {dialog.title || t("modal.untitled")}
        </h2>
        <p className={styles.unityDialogMessage}>{dialog.message}</p>
        {error !== null && <ErrorNotice error={error} />}
        <div className={styles.modalActions}>
          {/* Unity と同じく、最初のボタン（OK・はい）をいちばん右の主ボタンにする */}
          {dialog.buttons
            .map((b, i) => ({ b, i }))
            .reverse()
            .map(({ b, i }) => (
              <button
                key={i}
                type="button"
                className={i === 0 ? styles.modalPrimary : styles.button}
                disabled={busy}
                onClick={() => void answer(i)}
              >
                {b}
              </button>
            ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function UnityWindowDialog({
  windowId,
  title,
  onCancel,
  onHide,
  onGone,
}: {
  windowId: number;
  title: string;
  /** Unity の窓を閉じる（キャンセル） */
  onCancel: () => void;
  /** このダイアログだけ隠す（帯から出し直せる） */
  onHide: () => void;
  /** Unity の窓が閉じた（答えた）。続けて別のダイアログが開いていれば、それを出す */
  onGone: () => void;
}) {
  const t = useT();
  return createPortal(
    <div className={styles.modalOverlay}>
      <div className={`${styles.modal} ${styles.unityWindowDialog}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className={styles.unityDialogFrom}>{t("modal.from_unity")}</div>
        <h2 className={styles.modalTitle}>{title}</h2>
        <div className={styles.unityWindowDialogBody} data-fit-height="">
          <EditorWindowsPanel key={windowId} fixedWindowId={windowId} windowActions={false} dialogOnly onWindowGone={onGone} />
        </div>
        <div className={styles.modalActions}>
          <button type="button" className={styles.button} onClick={onHide}>
            {t("modal.hide")}
          </button>
          <button type="button" className={styles.button} onClick={onCancel}>
            {t("modal.close")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
